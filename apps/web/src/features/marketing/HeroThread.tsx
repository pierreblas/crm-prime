"use client";

import { useState } from "react";
import { MARK_STAR } from "@/components/BrandMark";
import { Check } from "./chrome";

/**
 * La escena del hero de la portada: lo que llega de noche y lo que contesta el agente. Son tres casos que
 * se turnan (cotizar, agendar, responder con tus reglas) y cada uno termina con lo que resolvió, en una
 * línea: la solución, sin explicarla.
 *
 * El turno lo marca el final de la animación de la escena, no un reloj: sin animaciones (antes de
 * hidratar, o con «reducir movimiento») queda quieto el primer caso, completo. Lo que se mueve va oculto
 * para los lectores de pantalla, que reciben los tres casos en una lista.
 */
const SCENES = [
  {
    when: "11:52 p. m.",
    ask: "Hola, ¿precio?",
    say: "¡Hola! Te paso la lista de precios. ¿Para cuántas personas sería?",
    done: "Cotiza con tu catálogo",
  },
  {
    when: "11:56 p. m.",
    ask: "¿Hay cupo para mañana?",
    say: "Sí, queda uno a las 10 a. m. ¿Te lo reservo?",
    done: "Agenda en tu calendario",
  },
  {
    when: "11:58 p. m.",
    ask: "¿Hacen envíos?",
    say: "Sí, a todo el país, en 48 horas. ¿A qué ciudad sería?",
    done: "Responde con tus reglas",
  },
] as const;

/** La estrella de la IA del logo, chica: quien responde es el agente. */
function Spark() {
  return (
    <svg viewBox="127.5 372.9 46.5 46.5" width="20" height="20" aria-hidden="true">
      <path d={MARK_STAR} fill="currentColor" />
    </svg>
  );
}

export function HeroThread() {
  const [turn, setTurn] = useState(0);
  const scene = SCENES[turn % SCENES.length]!;

  return (
    <div className="lp-hh__thread">
      <ul className="lp-hh__read">
        {SCENES.map((s) => (
          <li key={s.ask}>
            {s.when}. El cliente escribe: «{s.ask}». El agente responde: «{s.say}». {s.done}.
          </li>
        ))}
      </ul>
      <div
        key={turn}
        className="lp-hh__scene"
        aria-hidden="true"
        onAnimationEnd={(e) => {
          // Las animaciones de los globos también suben hasta aquí: solo cuenta la de la escena.
          if (e.target === e.currentTarget) setTurn((n) => n + 1);
        }}
      >
        <p className="lp-hh__bub lp-hh__bub--ask">
          <time>{scene.when}</time>
          {scene.ask}
        </p>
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
            <span>{scene.say}</span>
          </p>
        </div>
        <p className="lp-hh__done">
          <Check /> {scene.done}
        </p>
      </div>
      <div className="lp-hh__pips" aria-hidden="true">
        {SCENES.map((s, n) => (
          <i key={s.ask} className={n === turn % SCENES.length ? "is-on" : undefined} />
        ))}
      </div>
    </div>
  );
}
