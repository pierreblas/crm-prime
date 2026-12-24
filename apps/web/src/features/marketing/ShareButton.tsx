"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Compartir la página de enlaces: en el celular abre la hoja de compartir del sistema; donde no la
 * hay, copia la dirección y lo dice. El aviso se lee también con lector de pantalla.
 */
export function ShareButton({ title, text }: { title: string; text: string }) {
  const [note, setNote] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const say = (message: string) => {
    setNote(message);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setNote(null), 2600);
  };

  async function share() {
    const url = window.location.origin + window.location.pathname;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, text, url });
      } catch {
        // Cerró la hoja sin elegir: no es un error.
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      say("Enlace copiado");
    } catch {
      say("No se pudo copiar el enlace");
    }
  }

  return (
    <span className="lk-share">
      <button type="button" className="lk-share__btn" onClick={share} aria-label="Compartir esta página" data-share>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 15V3.5" />
          <path d="m7.5 7.5 4.5-4.5 4.5 4.5" />
          <path d="M5 12v6.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V12" />
        </svg>
      </button>
      <span className="lk-share__note" role="status" aria-live="polite" data-on={note ? "" : undefined}>
        {note}
      </span>
    </span>
  );
}
