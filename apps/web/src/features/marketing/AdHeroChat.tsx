"use client";

import { useState } from "react";
import { MARK_STAR } from "@/components/BrandMark";

/**
 * El chat del hero de /empieza, encima de la foto: llega un lead de empresa, el agente «escribe…» y
 * responde. Son tres casos que se turnan (de noche, un sábado temprano, un domingo): ningún lead se
 * queda esperando.
 *
 * Como el celular de la portada, el turno lo marca el final de la animación de la escena, no un
 * reloj: sin animaciones (antes de hidratar, o con «reducir movimiento») queda quieto el primer
 * caso, completo; fuera de pantalla la escena se pausa y el turno espera. Lo que se mueve va oculto
 * para los lectores de pantalla, que reciben los tres casos en una lista.
 */
const CASES = [
  {
    when: "11:42 p. m.",
    ask: "Hola, vi su anuncio. Somos 40 personas, ¿tienen plan para empresas?",
    say: "¡Sí! Te paso las opciones. ¿Te agendo una llamada con Carla mañana a las 10?",
  },
  {
    when: "Sábado, 7:15 a. m.",
    ask: "Buenos días. ¿Me cotizan 200 unidades, con factura?",
    say: "¡Claro! Te envío la cotización ahora. ¿A nombre de qué empresa la emito?",
  },
  {
    when: "Domingo, 4:30 p. m.",
    ask: "¿Todavía tienen fecha para instalar esta semana?",
    say: "Sí, queda el jueves a las 9 a. m. Te la reservo y le aviso a Diego, tu asesor.",
  },
] as const;

/** La estrella de la IA del logo, chica, para el globo con el que responde el agente. */
function Spark() {
  return (
    <svg viewBox="127.5 372.9 46.5 46.5" width="18" height="18" aria-hidden="true">
      <path d={MARK_STAR} fill="currentColor" />
    </svg>
  );
}

export function AdHeroChat() {
  const [turn, setTurn] = useState(0);
  const c = CASES[turn % CASES.length]!;

  return (
    <>
      <ul className="lp-hh__read">
        {CASES.map((s) => (
          <li key={s.when}>
            {s.when}. Un cliente escribe: «{s.ask}». El agente responde: «{s.say}».
          </li>
        ))}
      </ul>
      <div
        key={turn}
        className="lp-ad-chat"
        aria-hidden="true"
        onAnimationEnd={(e) => {
          // Las animaciones de los globos también suben hasta aquí: solo cuenta la de la escena.
          if (e.target === e.currentTarget) setTurn((n) => n + 1);
        }}
      >
        <p className="lp-ad-bubble lp-ad-bubble--ask">
          <time>{c.when}</time>
          {c.ask}
        </p>
        <p className="lp-ad-bubble lp-ad-bubble--typing">
          <Spark />
          <span className="lp-ad-dots">
            <i />
            <i />
            <i />
          </span>
        </p>
        <p className="lp-ad-bubble lp-ad-bubble--say">
          <Spark />
          <span>{c.say}</span>
        </p>
      </div>
    </>
  );
}
