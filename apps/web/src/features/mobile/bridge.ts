"use client";

/**
 * Driony dentro de la app del celular.
 *
 * La app es esta misma web abierta dentro de una app de tienda (Capacitor,
 * carpeta `mobile/`). Lo único que cambia es que ahí la página puede hablar
 * con el teléfono: pedir los avisos, saber qué aviso se tocó, guardar en qué
 * empresa se entró. En un navegador ese canal no existe y nada de esto corre.
 *
 * ── Por qué un puente propio ──
 * Capacitor solo entrega su librería a UNA dirección, y Driony vive en una
 * por empresa (`acme.driony.com`). Lo que sí abre en todas las direcciones
 * permitidas es el canal de mensajes (`window.androidBridge`). Aquí se habla
 * por ese canal con el mismo formato que usa Capacitor: un mensaje con qué
 * complemento y qué método, y una respuesta con el mismo número.
 */

import { backAction } from "./back";

export type NativePlatform = "ANDROID" | "IOS";
export type PushPermission = "granted" | "denied" | "prompt";

/** Canal de avisos en Android. El servidor envía a este mismo nombre. */
const CHANNEL = "chats";
const ANSWER_MS = 15_000;

interface Channel {
  postMessage(message: string): void;
  onmessage: ((event: { data: string }) => void) | null;
}

interface Reply {
  callbackId?: string;
  success?: boolean;
  data?: Record<string, unknown> | null;
  error?: { message?: string } | null;
}

type Waiting = { resolve: (data: Record<string, unknown>) => void; reject: (e: Error) => void } | { listener: (data: Record<string, unknown>) => void };

const waiting = new Map<string, Waiting>();
// Al azar: tras recargar la página no se confunde con una respuesta vieja.
let lastId = Math.floor(Math.random() * 1_000_000_000);
let wired: Channel | null = null;

function channel(): Channel | null {
  if (typeof window === "undefined") return null;
  const found = (window as unknown as { androidBridge?: Channel }).androidBridge;
  return found && typeof found.postMessage === "function" ? found : null;
}

function open(): Channel {
  const found = channel();
  if (!found) throw new Error("Esto solo funciona dentro de la app");
  if (wired !== found) {
    found.onmessage = (event) => {
      let reply: Reply;
      try {
        reply = JSON.parse(event.data) as Reply;
      } catch {
        return;
      }
      const id = String(reply.callbackId ?? "");
      const who = waiting.get(id);
      if (!who) return;
      if ("listener" in who) {
        if (reply.success !== false) who.listener(reply.data ?? {});
        return;
      }
      waiting.delete(id);
      if (reply.success === false || reply.error) who.reject(new Error(reply.error?.message ?? "El teléfono no pudo hacerlo"));
      else who.resolve(reply.data ?? {});
    };
    wired = found;
  }
  return found;
}

/** Pide algo al teléfono y espera su respuesta. */
function call(plugin: string, method: string, options: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let bridge: Channel;
    try {
      bridge = open();
    } catch (e) {
      return reject(e as Error);
    }
    const id = String(++lastId);
    waiting.set(id, { resolve, reject });
    setTimeout(() => {
      if (waiting.delete(id)) reject(new Error("El teléfono no respondió"));
    }, ANSWER_MS);
    bridge.postMessage(JSON.stringify({ callbackId: id, pluginId: plugin, methodName: method, options }));
  });
}

/** Escucha algo que el teléfono cuenta cuando pasa. Devuelve cómo dejar de escuchar. */
function listen(plugin: string, eventName: string, listener: (data: Record<string, unknown>) => void): () => void {
  const bridge = open();
  const id = String(++lastId);
  waiting.set(id, { listener });
  bridge.postMessage(JSON.stringify({ callbackId: id, pluginId: plugin, methodName: "addListener", options: { eventName } }));
  return () => {
    waiting.delete(id);
    try {
      bridge.postMessage(JSON.stringify({ callbackId: "-1", pluginId: plugin, methodName: "removeListener", options: { eventName, callbackId: id } }));
    } catch {
      /* la página se está yendo */
    }
  };
}

/** En qué teléfono corre la app; null en un navegador. */
export function nativePlatform(): NativePlatform | null {
  return channel() ? "ANDROID" : null;
}

/**
 * ¿Esta app puede recibir avisos? Depende de cómo se compiló (con o sin el
 * archivo de Firebase). Hay que preguntarlo antes de pedir nada: sin Firebase,
 * pedir la dirección del celular cierra la app.
 */
export async function pushAvailable(): Promise<boolean> {
  try {
    return (await call("Driony", "info")).push === true;
  } catch {
    return false;
  }
}

const asPermission = (receive: unknown): PushPermission => (receive === "granted" ? "granted" : receive === "denied" ? "denied" : "prompt");

export async function pushPermission(): Promise<PushPermission> {
  return asPermission((await call("PushNotifications", "checkPermissions")).receive);
}

/** Enseña la pregunta del teléfono («¿Permitir que Driony te envíe notificaciones?»). */
export async function askPushPermission(): Promise<PushPermission> {
  return asPermission((await call("PushNotifications", "requestPermissions")).receive);
}

/**
 * Solo direcciones de dentro de Driony: lo que llega en un aviso no puede
 * llevar la app a otro sitio.
 */
export function safePath(path: unknown): string {
  return typeof path === "string" && /^\/(?!\/)/.test(path) && !path.includes("\\") ? path : "/";
}

/**
 * Escucha lo que dice el teléfono: la dirección de este celular (para
 * apuntarlo a los avisos) y el toque en un aviso (para abrir ese chat).
 * Devuelve cómo dejar de escuchar.
 */
export function listenPush(handlers: { onToken: (token: string) => void; onOpen: (path: string) => void }): () => void {
  const stops = [
    listen("PushNotifications", "registration", (data) => {
      if (typeof data.value === "string" && data.value) handlers.onToken(data.value);
    }),
    listen("PushNotifications", "pushNotificationActionPerformed", (data) => {
      const notification = data.notification as { data?: { path?: unknown } } | undefined;
      handlers.onOpen(safePath(notification?.data?.path));
    }),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

/** Con el permiso dado: pide al teléfono su dirección. Llega por `onToken`. */
export async function registerForPush(channelName: string): Promise<void> {
  // Importancia alta: suena y asoma en pantalla, como un mensaje. La vibración hay que pedirla
  // (sin ella, un celular en modo vibrar no avisa) y Android solo la toma al crear el canal.
  await call("PushNotifications", "createChannel", { id: CHANNEL, name: channelName, importance: 4, vibration: true, lights: true }).catch(() => undefined);
  await call("PushNotifications", "register");
}

/**
 * Apunta en el teléfono en qué empresa se entró. La próxima vez la app abre
 * directo ahí (cada empresa vive en su dirección, y la sesión con ella).
 */
export async function rememberOrigin(): Promise<void> {
  await call("Preferences", "set", { key: "driony.origin", value: window.location.origin });
}

let inside = false;

/** El panel avisa de que está en pantalla (sesión iniciada) y de cuando deja de estarlo. */
export function setInsideApp(value: boolean): void {
  inside = value;
}

/**
 * La página anterior dentro de esta misma dirección: su ruta, `null` si no hay
 * ninguna, `undefined` si el navegador no lo sabe decir.
 */
function previousPath(): string | null | undefined {
  const nav = (window as unknown as { navigation?: { currentEntry?: { index: number } | null; entries(): { url: string | null }[] } }).navigation;
  const index = nav?.currentEntry?.index;
  if (!nav || typeof index !== "number" || index < 0) return undefined;
  if (index === 0) return null;
  try {
    const url = nav.entries()[index - 1]?.url;
    return url ? new URL(url).pathname : undefined;
  } catch {
    return undefined;
  }
}

/**
 * El botón «atrás» de Android: vuelve a la pantalla anterior y, cuando ya no
 * hay a dónde volver, deja la app en segundo plano (no la cierra). Una vez
 * dentro no vuelve a la pantalla de acceso: lo decide `back.ts`.
 */
export function listenBackButton(): () => void {
  return listen("App", "backButton", (data) => {
    const action = backAction({ canGoBack: data.canGoBack === true, inside, previous: previousPath() });
    if (action === "back") window.history.back();
    else void call("App", "minimizeApp").catch(() => undefined);
  });
}
