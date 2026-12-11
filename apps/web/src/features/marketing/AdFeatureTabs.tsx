"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { NavIcon } from "@/components/NavIcons";
import { Pause, Play } from "./chrome";

/**
 * Lo que hace Driony, en pestañas que avanzan solas (la idea de NetHunt), pero con Driony de verdad: cada
 * pestaña es una grabación corta y muda del panel real con una empresa de demostración (una inmobiliaria
 * inventada con tres vendedores). Nada está dibujado: el agente que responde es la IA real, el embudo se
 * mueve de verdad y el flujo se prueba con el simulador del producto.
 *
 * En el celular se ve la grabación hecha en pantalla de teléfono (el panel es el mismo, adaptado); «Flujos»
 * usa la de computadora, recortada sobre el lienzo y el simulador, porque los flujos se arman en computadora.
 * Las grabaciones van a densidad alta (1920×1200 y 1170×1740) para que el texto del panel se lea nítido
 * también en pantallas retina; si se regraban, que no salgan a 1x: agrandadas se ven pixeladas.
 *
 * El video se descarga cuando la sección entra en pantalla; antes solo va su primer cuadro. Corre mientras
 * se ve, se detiene al pasar el ratón por encima o con el botón, y al terminar pasa a la pestaña siguiente.
 * Con «reducir movimiento» no arranca solo: queda el último cuadro y el botón de reproducir.
 */

export type FeatureTab = {
  /** Nombre de la grabación en `BASE` (cada una tiene su versión de computadora y de teléfono). */
  key: "bandeja" | "agente" | "embudo" | "flujos" | "panel" | "copiloto";
  label: string;
  icon: "inbox" | "bot" | "pipeline" | "flow" | "chart" | "sparkles";
  caption: string;
};

const BASE = "/landing/empieza/funciones/";

/** Lo que se ve en cada grabación, para quien no la ve. */
const ALT: Record<FeatureTab["key"], string> = {
  bandeja: "La bandeja de Driony: se abre un chat sin asignar, se enciende el Autopilot y se asigna a una vendedora",
  agente: "El probador de agentes de Driony: se le pregunta el precio de un departamento y el agente de IA responde con el precio y ofrece agendar una visita",
  embudo: "El embudo de ventas de Driony: una oportunidad pasa de la etapa Contactado a Calificado",
  flujos: "El editor de flujos de Driony: un seguimiento de propuestas con espera, botones y acciones, probado en el simulador",
  panel: "El panel de Driony: ventas ganadas, ventas por anuncio, respuestas de la IA y de dónde vienen los leads",
  copiloto:
    "El Copiloto de Driony: se le pregunta a quién hay que escribirle hoy y responde con cinco clientes, cuánto llevan esperando, lo que vale cada oportunidad y el enlace a su chat",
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
 * `tabs` cambia el orden y los textos (la portada las nombra por lo que resuelven); las grabaciones son las
 * mismas. Con una sola no hay pestañas: queda la grabación, que se repite, con su texto y su botón de pausa.
 */
export function AdFeatureTabs({ tabs: list = TABS, label = "Lo que hace Driony" }: { tabs?: FeatureTab[]; label?: string }) {
  const uid = useId();
  const single = list.length === 1;
  const [active, setActive] = useState(0);
  const [live, setLive] = useState(false); // la sección está a la vista
  const [seen, setSeen] = useState(false); // ya estuvo a la vista: se puede pedir el video
  const [held, setHeld] = useState(false); // en pausa a mano
  const [touched, setTouched] = useState(false); // la persona ya usó el botón
  const [hover, setHover] = useState(false);
  const small = useMedia("(max-width: 720px)");
  const calm = useMedia("(prefers-reduced-motion: reduce)");
  const box = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const video = useRef<HTMLVideoElement>(null);
  const bar = useRef<HTMLSpanElement>(null);

  const tab = list[active]!;
  // Cada pestaña tiene dos grabaciones: la de computadora y la de pantalla de teléfono («-movil»).
  const file = BASE + tab.key + (small ? "-movil" : "");
  // Con «reducir movimiento» nada arranca solo: hasta que la persona pulse reproducir, queda el último cuadro.
  const waiting = calm && !touched;
  const paused = waiting || held;
  const playing = live && !paused && !hover;

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setLive(true);
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver(
      ([e]) => {
        setLive(e!.isIntersecting);
        if (e!.isIntersecting) setSeen(true);
      },
      { threshold: 0.3 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Reproducir o detener según se vea, y llevar la barra de la pestaña con el tiempo del video.
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (!playing) {
      v.pause();
      return;
    }
    v.play().catch(() => {});
    let raf = 0;
    const tick = () => {
      if (bar.current && v.duration) bar.current.style.transform = `scaleX(${Math.min(1, v.currentTime / v.duration)})`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, file, seen, waiting]);

  // En el celular las pestañas se deslizan: la activa queda a la vista sin mover la página.
  useEffect(() => {
    const s = strip.current;
    const t = tabs.current[active];
    if (s && t && s.scrollWidth > s.clientWidth) s.scrollTo({ left: t.offsetLeft - (s.clientWidth - t.clientWidth) / 2, behavior: "smooth" });
  }, [active]);

  const go = (i: number) => setActive(i);
  const keys = (e: KeyboardEvent) => {
    const n = list.length;
    const to = e.key === "ArrowRight" ? (active + 1) % n : e.key === "ArrowLeft" ? (active - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : null;
    if (to === null) return;
    e.preventDefault();
    go(to);
    tabs.current[to]?.focus();
  };
  const toggle = () => {
    setTouched(true);
    setHeld(waiting ? false : !held);
  };

  return (
    <div className="ft" ref={box}>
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
            {i === active && <span key={file} ref={bar} className="ft-tab__bar" aria-hidden="true" />}
          </button>
        ))}
      </div>
      )}
      <div className="ft-panel" id={`${uid}-panel`} {...(single ? { role: "group", "aria-label": label } : { role: "tabpanel", "aria-labelledby": `${uid}-tab-${tab.key}` })}>
        <div className={`ft-screen${small ? " is-phone" : ""}`}>
          <div
            className={`ft-video${small ? " is-phone" : ""}`}
            onPointerEnter={(e) => e.pointerType === "mouse" && setHover(true)}
            onPointerLeave={() => setHover(false)}
          >
            {/* El primer cuadro (o el último, si nada arranca solo) mientras llega el video. */}
            <img key={`still-${file}${waiting ? "-fin" : ""}`} src={`${file}${waiting ? "-fin" : ""}.webp`} alt={ALT[tab.key]} loading="lazy" decoding="async" />
            {seen && !waiting && (
              <video key={`clip-${file}`} ref={video} src={`${file}.mp4`} muted playsInline preload="auto" aria-hidden="true" tabIndex={-1} loop={single} onEnded={() => go((active + 1) % list.length)} />
            )}
          </div>
        </div>
        <div className="ft-foot">
          <button type="button" className="ft-hold" onClick={toggle} aria-label={paused ? "Reproducir la grabación" : "Pausar la grabación"}>
            {paused ? <Play /> : <Pause />}
          </button>
          <p className="ft-caption">{tab.caption}</p>
        </div>
        <p className="ft-note">Grabado en Driony, con datos de demostración.</p>
      </div>
    </div>
  );
}
