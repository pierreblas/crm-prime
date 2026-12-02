"use client";

import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { fetchRealtimeToken } from "@/lib/bff";
import { nextRetry, shouldResync } from "./realtimeRetry";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

/**
 * Conecta al gateway de Socket.io con un token de realtime de corta vida y
 * registra los handlers indicados. El JWT principal nunca sale del servidor.
 *
 * El token dura 2 minutos y se pide uno nuevo en **cada** intento de
 * conexión. Antes se pedía una vez: tras un corte (pestaña en segundo plano,
 * equipo dormido, red) socket.io volvía a entrar con el token ya vencido, el
 * servidor lo rechazaba y la bandeja se quedaba sin conexión hasta recargar.
 *
 * `onResync` avisa de que pudo perderse algún evento (se volvió a conectar,
 * o se vuelve a la pestaña tras un rato fuera) para pedir los datos de nuevo.
 */
export function useRealtime(
  handlers: Record<string, (payload: unknown) => void>,
  onResync?: () => void,
): { connected: boolean } {
  const socketRef = useRef<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  // Mantener los handlers en un ref para no reconectar en cada render.
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const resyncRef = useRef(onResync);
  resyncRef.current = onResync;

  useEffect(() => {
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let connectedAt = 0;
    let everConnected = false;
    let hiddenAt: number | null = document.hidden ? Date.now() : null;

    const socket = io(API_URL, {
      autoConnect: false,
      transports: ["websocket"],
      auth: (cb) => {
        fetchRealtimeToken().then(
          (token) => cb({ token }),
          () => {
            // Sin token (sesión renovándose, API caída) no se entra: el
            // servidor lo rechazaría. Se cierra y se reintenta con espera.
            if (!active) return;
            socket.disconnect();
            retryAfterRejection(0);
          },
        );
      },
    });
    socketRef.current = socket;

    const connectNow = () => {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      if (active && !socket.connected) socket.connect();
    };
    // El servidor cerró, o no hubo token: socket.io no reintenta solo.
    function retryAfterRejection(lastedMs: number) {
      const retry = nextRetry({ reason: "io server disconnect", lastedMs, attempt });
      if (!retry || !active) return;
      attempt = retry.attempt;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(connectNow, retry.delayMs);
    }

    socket.on("connect", () => {
      connectedAt = Date.now();
      setConnected(true);
      // Mientras no hubo conexión no llegó ningún aviso.
      if (everConnected) resyncRef.current?.();
      everConnected = true;
    });
    socket.on("disconnect", (reason) => {
      setConnected(false);
      if (reason === "io server disconnect") retryAfterRejection(Date.now() - connectedAt);
    });
    socket.onAny((event: string, payload: unknown) => {
      handlersRef.current[event]?.(payload);
    });
    socket.connect();

    // Al volver a la pestaña (o a tener red): si la conexión se perdió, se
    // reconecta ya, sin esperar al siguiente reintento; y tras un rato fuera
    // se piden los datos de nuevo, por si algún aviso no llegó.
    function onBack() {
      if (document.hidden) {
        hiddenAt ??= Date.now();
        return;
      }
      const hiddenFor = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      if (!socket.connected) {
        attempt = 0;
        connectNow();
      } else if (shouldResync(hiddenFor)) {
        resyncRef.current?.();
      }
    }
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("online", onBack);

    return () => {
      active = false;
      if (retryTimer) clearTimeout(retryTimer);
      document.removeEventListener("visibilitychange", onBack);
      window.removeEventListener("online", onBack);
      socket.disconnect();
      socketRef.current = null;
    };
  }, []);

  return { connected };
}
