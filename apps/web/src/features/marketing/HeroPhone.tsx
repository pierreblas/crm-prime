"use client";

import { useEffect, useState, type ReactNode } from "react";
import { MARK_STAR } from "@/components/BrandMark";
import { NavIcon } from "@/components/NavIcons";
import { Check } from "./chrome";

/**
 * El celular del hero (portada y página de anuncios): un chat de la bandeja de Driony que se escribe
 * solo. Llega lo que escribe el cliente, el agente «escribe…», responde, y debajo queda lo que
 * resolvió, en una línea. Son varios casos que se turnan.
 *
 * El turno lo marca el final de la animación de la escena, no un reloj: sin animaciones (antes de
 * hidratar, o con «reducir movimiento») queda quieto el primer caso, completo; y si la sección sale
 * de la vista y sus animaciones se pausan, el turno también espera. Lo que se mueve va oculto para
 * los lectores de pantalla, que reciben los casos en una lista.
 *
 * `side` pinta lo que acompaña al teléfono (el anuncio publicado, los canales que flotan); recibe el
 * caso y el turno, y decide qué se vuelve a montar con cada turno poniéndole `key`.
 */
export type PhoneCase = {
  id: string;
  /** Iniciales y nombre del cliente, en la barra del chat. */
  ini: string;
  who: string;
  /** El rótulo del día, centrado sobre el chat («WhatsApp · 11:52 p. m.»). */
  when: string;
  ask: string;
  say: string;
  done: string;
  /** La tarjeta del anuncio, encima de lo que escribió el cliente (como en la bandeja). */
  ad?: { thumb: string; name: string; line: string };
};

/** La estrella de la IA del logo, chica: quien responde es el agente. */
function Spark() {
  return (
    <svg viewBox="127.5 372.9 46.5 46.5" width="15" height="15" aria-hidden="true">
      <path d={MARK_STAR} fill="currentColor" />
    </svg>
  );
}

export function HeroPhone<C extends PhoneCase>({
  cases,
  read,
  side,
  preload,
  className,
}: {
  cases: readonly C[];
  /** Cada caso en una frase, para quien no ve la animación. */
  read: (c: C) => string;
  side?: (c: C, turn: number) => ReactNode;
  /** Imágenes de los casos siguientes: se piden al montar, para que el cambio de turno no parpadee. */
  preload?: readonly string[];
  className?: string;
}) {
  const [turn, setTurn] = useState(0);
  const c = cases[turn % cases.length]!;

  useEffect(() => {
    for (const src of preload ?? []) new Image().src = src;
  }, [preload]);

  return (
    <div className={className ? `lp-adp ${className}` : "lp-adp"} data-live="">
      <ul className="lp-hh__read">
        {cases.map((s) => (
          <li key={s.id}>{read(s)}</li>
        ))}
      </ul>
      <div className="lp-adp__stage" aria-hidden="true">
        {side?.(c, turn)}
        <div className="lp-adp__phone">
          <div className="lp-adp__screen">
            <header className="lp-adp__bar">
              <NavIcon name="arrow-left" size={15} />
              <i key={`av-${turn}`}>{c.ini}</i>
              <b key={`who-${turn}`}>{c.who}</b>
              <span>
                <Spark /> Autopilot
              </span>
            </header>
            <div
              key={turn}
              className="lp-hh__scene lp-adp__chat"
              onAnimationEnd={(e) => {
                // Las animaciones de los globos también suben hasta aquí: solo cuenta la de la escena.
                if (e.target === e.currentTarget) setTurn((n) => n + 1);
              }}
            >
              <span className="lp-adp__day">{c.when}</span>
              <div className="lp-hh__bub lp-hh__bub--ask">
                {c.ad && (
                  <span className="lp-adp__ref">
                    <img src={c.ad.thumb} alt="" width={160} height={160} decoding="async" />
                    <span>
                      <em>Desde un anuncio de Meta</em>
                      <b>{c.ad.name}</b>
                      <small>{c.ad.line}</small>
                    </span>
                  </span>
                )}
                {c.ask}
              </div>
              <div className="lp-hh__reply">
                <p className="lp-hh__bub lp-hh__bub--typing">
                  <Spark />
                  <span className="lp-ad-dots">
                    <i />
                    <i />
                    <i />
                  </span>
                </p>
                <p className="lp-hh__bub lp-hh__bub--say">
                  <Spark />
                  <span>{c.say}</span>
                </p>
              </div>
            </div>
            <p className="lp-adp__compose">
              <span>Escribe un mensaje…</span>
              <NavIcon name="send" size={15} />
            </p>
          </div>
        </div>
      </div>
      <p key={`done-${turn}`} className="lp-hh__done" aria-hidden="true">
        <Check /> {c.done}
      </p>
      <div className="lp-hh__pips" aria-hidden="true">
        {cases.map((s, n) => (
          <i key={s.id} className={n === turn % cases.length ? "is-on" : undefined} />
        ))}
      </div>
    </div>
  );
}
