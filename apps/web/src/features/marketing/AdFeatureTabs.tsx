"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { NavIcon } from "@/components/NavIcons";
import { Arrow, Pause, Play } from "./chrome";
import { FeatureScene, type SceneName } from "./FeatureScenes";

/**
 * Lo que hace Driony, en pestañas que avanzan solas (la idea de NetHunt). Cada pestaña es una escena del
 * panel dibujada en la propia página (FeatureScenes): las pantallas, los nombres y los datos son los de la
 * empresa de demostración de Driony (una inmobiliaria inventada con tres vendedores), y un cursor hace en
 * cada una lo que haría una persona. No es video: se ve nítida a cualquier tamaño y no hay nada que
 * descargar.
 *
 * La escena corre mientras la sección se ve y solo se detiene con el botón. Su reloj (`.fs-clock`, una
 * animación de CSS que dura lo que la escena) llena la barra de la pestaña y, al terminar, pasa a la
 * siguiente; con una sola escena, la repite. Con «reducir movimiento» no hay animación: queda el final de
 * la escena, quieto, y se cambia de pestaña a mano.
 */

export type FeatureTab = {
  /** La escena que se dibuja (ver FeatureScenes). */
  key: SceneName;
  label: string;
  icon: "inbox" | "bot" | "pipeline" | "flow" | "chart" | "sparkles" | "megaphone";
  caption: string;
  /** Un enlace al final del texto, para quien quiera el detalle (la página de anuncios, por ejemplo). */
  more?: { href: string; label: string };
};

/** Lo que pasa en cada escena, para quien no la ve. */
const ALT: Record<SceneName, string> = {
  bandeja: "La bandeja de Driony: en un chat sin asignar se enciende el Autopilot, el agente de IA responde con los precios y el chat se asigna a una vendedora",
  agente: "El probador de agentes de Driony: se le pregunta el precio de un departamento y el agente de IA responde con el precio y ofrece agendar una visita",
  embudo: "El embudo de ventas de Driony: una oportunidad pasa de la etapa Contactado a Calificado y el total de la etapa sube",
  flujos: "El editor de flujos de Driony: un seguimiento de propuestas con espera, botones y acciones, probado en el simulador",
  panel: "El panel de Driony: conversaciones, ventas ganadas, respuestas de la IA y las ventas que trajo cada anuncio",
  copiloto: "El Copiloto de Driony: se le pregunta a quién hay que escribirle hoy y responde con cuatro clientes, cuánto llevan esperando, lo que vale cada oportunidad y el enlace a su chat",
  anuncios:
    "Ventas por anuncio en el panel de Driony: de 47 chats que llegaron de anuncios, 14 son potenciales y 4 compraron. El anuncio con más chats vendió una vez; otro, con menos chats, vendió dos y es el que mejor convierte. Abajo, los clientes que llegaron sin anuncio. Catorce clientes se avisaron a Meta como lead o venta",
  anunciochat:
    "La bandeja de Driony: un chat llega con la tarjeta del anuncio de Meta que lo trajo, el cliente escribe solo «Info por favor» y el agente de IA responde con los precios del proyecto de ese anuncio",
};

const TABS: FeatureTab[] = [
  {
    key: "bandeja",
    label: "Bandeja",
    icon: "inbox",
    caption: "Los chats de todo tu equipo en un solo lugar. Enciendes el Autopilot en el que quieras y lo asignas a un vendedor.",
  },
  {
    key: "agente",
    label: "Agentes IA",
    icon: "bot",
    caption: "Tu agente responde con tus precios y ofrece agendar la visita. Lo pruebas tú mismo antes de ponerlo a atender clientes.",
  },
  {
    key: "embudo",
    label: "Embudo",
    icon: "pipeline",
    caption: "Cada venta en su etapa, con su valor y su vendedor. La pasas a la siguiente en un segundo.",
  },
  {
    key: "flujos",
    label: "Flujos",
    icon: "flow",
    caption: "Seguimientos armados con bloques, sin programar. Los pruebas antes de activarlos, sin que le llegue nada a un cliente.",
  },
  {
    key: "panel",
    label: "Panel",
    icon: "chart",
    caption: "Cuánto vendiste, qué anuncio trae las ventas y cuántas respuestas dio la IA.",
  },
];

/** Si el navegador cumple una consulta de medios (falso en el servidor y hasta hidratar). */
function useMedia(query: string): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const m = window.matchMedia(query);
    const sync = () => setOn(m.matches);
    sync();
    m.addEventListener("change", sync);
    return () => m.removeEventListener("change", sync);
  }, [query]);
  return on;
}

/**
 * `tabs` cambia el orden y los textos (la portada las nombra por lo que resuelven); las escenas son las
 * mismas. Con una sola no hay pestañas: queda la escena, que se repite, con su texto y su botón de pausa.
 */
export function AdFeatureTabs({ tabs: list = TABS, label = "Lo que hace Driony" }: { tabs?: FeatureTab[]; label?: string }) {
  const uid = useId();
  const single = list.length === 1;
  const [active, setActive] = useState(0);
  const [run, setRun] = useState(0); // cada vuelta de la escena: al cambiar, la escena empieza de nuevo
  const [live, setLive] = useState(false); // la sección está a la vista
  const [held, setHeld] = useState(false); // en pausa a mano
  const calm = useMedia("(prefers-reduced-motion: reduce)");
  const box = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  const tab = list[active]!;
  const playing = live && !held && !calm;

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setLive(true);
      return;
    }
    const io = new IntersectionObserver(([e]) => setLive(e!.isIntersecting), { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // En el celular las pestañas se deslizan: la activa queda a la vista sin mover la página.
  useEffect(() => {
    const s = strip.current;
    const t = tabs.current[active];
    if (s && t && s.scrollWidth > s.clientWidth) s.scrollTo({ left: t.offsetLeft - (s.clientWidth - t.clientWidth) / 2, behavior: "smooth" });
  }, [active]);

  const go = (i: number) => {
    setActive(i);
    setRun((n) => n + 1);
  };
  const keys = (e: KeyboardEvent) => {
    const n = list.length;
    const to = e.key === "ArrowRight" ? (active + 1) % n : e.key === "ArrowLeft" ? (active - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : null;
    if (to === null) return;
    e.preventDefault();
    go(to);
    tabs.current[to]?.focus();
  };

  return (
    <div className={`ft${playing ? " is-live" : ""}`} ref={box}>
      {!single && (
        <div className="ft-tabs" role="tablist" aria-label={label} ref={strip}>
          {list.map((t, i) => (
            <button
              key={t.key}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${uid}-tab-${t.key}`}
              aria-selected={i === active}
              aria-controls={`${uid}-panel`}
              tabIndex={i === active ? 0 : -1}
              className={`ft-tab${i === active ? " is-on" : ""}`}
              onClick={() => go(i)}
              onKeyDown={keys}
            >
              <NavIcon name={t.icon} size={15} />
              <span>{t.label}</span>
              {i === active && <span key={run} className="ft-tab__bar" aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
      <div className="ft-panel" id={`${uid}-panel`} {...(single ? { role: "group", "aria-label": label } : { role: "tabpanel", "aria-labelledby": `${uid}-tab-${tab.key}` })}>
        <div className="ft-screen">
          <div className="ft-video" role="img" aria-label={ALT[tab.key]}>
            <div className="fs" key={`${tab.key}-${run}`} aria-hidden="true">
              <FeatureScene name={tab.key} />
              {/* El reloj de la escena: cuando termina, viene la siguiente (o la misma otra vez). */}
              <span className="fs-clock" onAnimationEnd={() => go(single ? active : (active + 1) % list.length)} />
            </div>
          </div>
        </div>
        <div className="ft-foot">
          {!calm && (
            <button type="button" className="ft-hold" onClick={() => setHeld(!held)} aria-label={held ? "Reanudar la animación" : "Pausar la animación"}>
              {held ? <Play /> : <Pause />}
            </button>
          )}
          <p className="ft-caption">
            {tab.caption}
            {tab.more && (
              <>
                {" "}
                <Link href={tab.more.href} className="ft-more">
                  {tab.more.label} <Arrow />
                </Link>
              </>
            )}
          </p>
        </div>
        <p className="ft-note">Animación del panel de Driony, con datos de demostración.</p>
      </div>
    </div>
  );
}
