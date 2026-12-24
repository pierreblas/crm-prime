"use client";

import { NavIcon } from "@/components/NavIcons";
import { HeroPhone, type PhoneCase } from "./HeroPhone";

/**
 * La escena del hero de la página de anuncios: a la izquierda, el anuncio tal como se publicó (su
 * foto, el negocio, el botón de escribir); delante, el celular con ese chat en la bandeja de Driony
 * (HeroPhone): la tarjeta del anuncio encima de lo que escribió el cliente y la respuesta del agente.
 *
 * Las fotos de los anuncios son de demostración, hechas en Magnific (proyecto «Driony · Landing»).
 */
type AdCase = PhoneCase & { img: string };

const photo = (name: string, mini = false) => `/landing/anuncios/anuncio-${name}${mini ? "-mini" : ""}.webp`;

const CASES: readonly AdCase[] = [
  {
    id: "surco",
    img: photo("surco"),
    ad: { thumb: photo("surco", true), name: "Residencial Surco", line: "Departamentos desde USD 85,000" },
    ini: "PC",
    who: "Pablo Chávez",
    when: "Hoy, 9:14 a. m.",
    ask: "Info por favor",
    say: "¡Hola, Pablo! Residencial Surco tiene departamentos desde USD 85,000. ¿Para cuántas personas lo buscas?",
    done: "Sabe qué anuncio vio",
  },
  {
    id: "miraflores",
    img: photo("miraflores"),
    ad: { thumb: photo("miraflores", true), name: "Torre Miraflores", line: "Estrena en 2027, frente al mar" },
    ini: "IF",
    who: "Iván Flores",
    when: "Domingo, 11:52 p. m.",
    ask: "¿Sigue disponible?",
    say: "Sí, Iván: quedan dos de 3 dormitorios. ¿Te agendo una visita este sábado?",
    done: "Responde en segundos, a cualquier hora",
  },
  {
    id: "barranco",
    img: photo("barranco"),
    ad: { thumb: photo("barranco", true), name: "Lofts Barranco", line: "Últimas unidades" },
    ini: "JS",
    who: "Jorge Salazar",
    when: "Diez días después",
    ask: "Listo, ya firmamos",
    say: "¡Felicitaciones, Jorge! Tu asesora Carla te envía hoy los siguientes pasos.",
    done: "La venta queda en su anuncio, y Meta se entera",
  },
];

const PRELOAD = CASES.slice(1).flatMap((c) => [c.img, c.ad!.thumb]);

export function AdHeroPhone() {
  return (
    <HeroPhone
      className="lp-adp--ad"
      cases={CASES}
      preload={PRELOAD}
      read={(c) => `${c.who} llega desde el anuncio «${c.ad!.name}» y escribe: «${c.ask}». El agente responde: «${c.say}». ${c.done}.`}
      side={(c, turn) => (
        // El anuncio, como se ve publicado: entra y se va con cada caso.
        <figure key={`ad-${turn}`} className="lp-adp__ad">
          <figcaption className="lp-adp__ad-top">
            <i>T</i>
            <span>
              <b>Tu inmobiliaria</b>
              <small>Publicidad</small>
            </span>
          </figcaption>
          <img src={c.img} alt="" width={720} height={900} decoding="async" fetchPriority={turn === 0 ? "high" : undefined} />
          <div className="lp-adp__ad-foot">
            <span>
              <b>{c.ad!.name}</b>
              <small>{c.ad!.line}</small>
            </span>
            <em>
              <NavIcon name="whatsapp" size={13} /> Enviar mensaje
            </em>
          </div>
        </figure>
      )}
    />
  );
}
