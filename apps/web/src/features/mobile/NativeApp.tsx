"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { registerPushDevice } from "@/lib/bff";
import { useT } from "@/i18n/I18nProvider";
import { askPushPermission, listenPush, nativePlatform, pushAvailable, pushPermission, registerForPush, rememberOrigin, setInsideApp, type NativePlatform } from "./bridge";

const LATER_KEY = "push.ask.later";

/**
 * Lo que pasa dentro de la app del celular con la sesión iniciada. En un
 * navegador no hace nada.
 *
 *  - Recuerda en qué empresa se entró, para abrir ahí la próxima vez.
 *  - Apunta este teléfono a los avisos y abre el chat cuando se toca uno. Si
 *    todavía no se ha dado el permiso, lo pide con una tarjeta propia antes de
 *    que salga la pregunta del teléfono (que solo se puede hacer una vez).
 */
export function NativeApp() {
  const router = useRouter();
  const t = useT();
  const platformRef = useRef<NativePlatform | null>(null);
  const [asking, setAsking] = useState(false);
  const channel = t("alerts.pushChannel");

  useEffect(() => {
    const platform = nativePlatform();
    if (!platform) return;
    platformRef.current = platform;
    let gone = false;
    // Con el panel en pantalla, «atrás» ya no vuelve a la pantalla de acceso.
    setInsideApp(true);
    void rememberOrigin().catch(() => undefined);
    const stops = [
      listenPush({
        // El teléfono dio su dirección: se guarda con esta sesión.
        onToken: (token) => void registerPushDevice({ token, platform, locale: navigator.language }).catch(() => undefined),
        onOpen: (path) => router.push(path),
      }),
    ];
    void (async () => {
      if (!(await pushAvailable())) return;
      const permission = await pushPermission();
      if (gone) return;
      if (permission === "granted") await registerForPush(channel);
      else if (permission === "prompt" && !askedLater()) setAsking(true);
    })().catch(() => undefined);
    return () => {
      gone = true;
      setInsideApp(false);
      for (const stop of stops) stop();
    };
  }, [router, channel]);

  const enable = useCallback(async () => {
    setAsking(false);
    const platform = platformRef.current;
    if (!platform) return;
    try {
      if ((await askPushPermission()) === "granted") await registerForPush(channel);
    } catch {
      /* sin permiso no hay avisos; se puede activar después desde Mi cuenta */
    }
  }, [channel]);

  const later = useCallback(() => {
    setAsking(false);
    try {
      localStorage.setItem(LATER_KEY, "1");
    } catch {
      /* sin almacenamiento: se volverá a preguntar */
    }
  }, []);

  if (!asking) return null;
  return (
    <div role="dialog" aria-label={t("alerts.pushAskTitle")} style={card}>
      <div style={{ fontWeight: 700, fontSize: 15 }}>{t("alerts.pushAskTitle")}</div>
      <div style={{ color: "var(--muted)", fontSize: 13.5, marginTop: 4 }}>{t("alerts.pushAskBody")}</div>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
        <button type="button" onClick={later} style={ghost}>
          {t("alerts.pushLater")}
        </button>
        <button type="button" onClick={() => void enable()} style={primary}>
          {t("alerts.pushEnable")}
        </button>
      </div>
    </div>
  );
}

function askedLater(): boolean {
  try {
    return localStorage.getItem(LATER_KEY) === "1";
  } catch {
    return false;
  }
}

const card: React.CSSProperties = {
  position: "fixed",
  left: 12,
  right: 12,
  bottom: "calc(12px + env(safe-area-inset-bottom, 0px))",
  maxWidth: 420,
  margin: "0 auto",
  zIndex: 60,
  padding: 16,
  borderRadius: "var(--r-md)",
  border: "1px solid var(--border)",
  // Opaco: flota encima de la bandeja.
  background: "var(--panel)",
  color: "var(--text)",
  boxShadow: "0 12px 32px rgba(0, 0, 0, 0.28)",
};

const primary: React.CSSProperties = {
  padding: "9px 18px",
  borderRadius: "var(--r-sm)",
  border: "none",
  background: "var(--accent)",
  color: "var(--accent-ink)",
  fontWeight: 600,
  cursor: "pointer",
};

const ghost: React.CSSProperties = {
  padding: "9px 14px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "transparent",
  color: "var(--text)",
  cursor: "pointer",
};
