"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { MARK_STAR, Wordmark } from "../../components/BrandMark";
import { NavIcon } from "../../components/NavIcons";
import { formatAiIncluded, formatPlanLimit, PLAN_KEYS, PLANS, TRIAL_DAYS, type BillingPeriodKey } from "@crm/shared";
import "./landing.css";
import { Arrow, Check, MarketingFooter, MarketingHeader, NAV } from "./chrome";
import { AdFeatureTabs, type FeatureTab } from "./AdFeatureTabs";
import { Art3d, type Art3dName } from "./Art3d";
import { AskMarquee, ConnectFlow, HomeHeroPhone, JourneyMini } from "./HomeMotion";
import { watchLive } from "./live";
import { PeriodPrice, PeriodToggle } from "./BillingPeriod";
import { FAQ } from "./faq";
import { useSnow } from "./snow";

// La nieve de Navidad: solo se descarga en temporada y después de pintar la página.
const Snowfall = dynamic(() => import("./Snowfall"), { ssr: false });

// La página va al grano, en este orden: qué resuelve (el titular y, en un celular, la conversación de la noche),
// cómo se ve resuelto (una escena del panel, dibujada y animada, por problema), el recorrido completo en cuatro
// frases, el Copiloto respondiendo con los datos de la cuenta, con qué se conecta, cuánto tarda en
// arrancar, cuánto cuesta y las dudas de siempre. Qué es ARM queda en el rótulo del titular y en las
// preguntas; el detalle de precios y límites, en /precios.

// Las soluciones, nombradas por lo que resuelven. Cada una es una escena del panel (FeatureScenes).
const SOLUTIONS: FeatureTab[] = [
  {
    key: "bandeja",
    label: "Responde al instante",
    icon: "inbox",
    caption: "Enciendes el Autopilot y tu agente contesta en segundos, a cualquier hora. Todo tu equipo lo ve en una sola bandeja.",
  },
  {
    key: "agente",
    label: "Sabe tus precios",
    icon: "bot",
    caption: "Le das tu catálogo y tus reglas: cotiza y ofrece agendar. Lo pruebas tú mismo antes de ponerlo a atender clientes.",
  },
  {
    key: "embudo",
    label: "Cada venta a la vista",
    icon: "pipeline",
    caption: "Cada cliente en su etapa, con su valor y su vendedor. Sabes qué está por cerrarse y qué se enfría.",
  },
  {
    key: "flujos",
    label: "Seguimiento automático",
    icon: "flow",
    caption: "Si el cliente deja de responder, un flujo lo retoma. Lo armas con bloques, sin programar.",
  },
  {
    key: "panel",
    label: "Qué anuncio vende",
    icon: "chart",
    caption: "Cuánto vendiste y qué anuncio trajo esas ventas, no solo los clics.",
    more: { href: "/anuncios", label: "Ver cómo" },
  },
];

// El recorrido de un cliente, de punta a punta: cada frase es una pieza del sistema.
const JOURNEY = [
  ["Te escriben.", "Por WhatsApp, Instagram o Messenger. Todos tus números y todo tu equipo, en una sola bandeja."],
  ["Tu agente responde.", "En segundos y a cualquier hora: cotiza con tu catálogo, agenda citas y pasa el chat a una persona cuando hace falta."],
  ["Todo queda en tu embudo.", "Cada cliente con su historial, su etapa, su valor y su vendedor. Si se enfría, un flujo lo retoma."],
  ["El Copiloto te dice qué sigue.", "Le preguntas a quién escribirle hoy o cómo va el mes, y responde con nombres y cifras de tu cuenta."],
] as const;

// La escena del Copiloto (una sola, sin pestañas) y lo que el propio Copiloto propone preguntarle.
const COPILOT_CLIP: FeatureTab[] = [
  {
    key: "copiloto",
    label: "Copiloto",
    icon: "sparkles",
    caption: "Le preguntas a quién escribirle hoy y te ordena lo urgente: cuánto lleva esperando cada cliente, lo que vale su oportunidad y el enlace a su chat.",
  },
];
const COPILOT_ASKS = ["¿A quién hay que escribirle hoy?", "¿Cómo va el equipo este mes?", "¿Hubo algún problema esta semana?", "¿Qué le respondo a este cliente?"];

// Con qué se conecta: por dónde escriben los clientes y lo que el negocio ya usa. Solo lo que existe hoy.
type Hookup = { icon: "whatsapp" | "message" | "mail" | "phone" | "video" | "megaphone" | "tag" | "sparkles" | "plug"; name: string; text: string; soon?: boolean };
const CHANNELS: Hookup[] = [
  { icon: "whatsapp", name: "WhatsApp", text: "Con la API oficial de Meta. Puedes seguir usando la app del celular en el mismo número." },
  { icon: "message", name: "Instagram y Messenger", text: "Los mensajes directos entran a la misma bandeja, con el mismo agente." },
  { icon: "mail", name: "Correo", text: "Escribes desde tu propio buzón (Gmail, Microsoft 365 u otro), a mano o desde un flujo." },
  { icon: "phone", name: "Llamadas", text: "Llamas y recibes desde el navegador con tu número de Twilio. Cada llamada queda en el chat." },
  { icon: "video", name: "TikTok", text: "Los mensajes directos, en la misma bandeja.", soon: true },
];
const TOOLS: Hookup[] = [
  { icon: "megaphone", name: "Anuncios de Meta", text: "Sabes qué anuncio trajo a cada cliente, y Meta aprende de tus ventas reales." },
  { icon: "tag", name: "Tu catálogo", text: "Lo cargas a mano, desde Excel o conectando tu tienda. El agente cotiza con él." },
  { icon: "sparkles", name: "Claude", text: "Conectas tu asistente de IA con una clave y le preguntas por tus ventas. Lee y redacta; no envía mensajes. Desde el plan Pro." },
  { icon: "plug", name: "API y webhooks", text: "Tu sistema lee y escribe en Driony, y Driony le avisa cuando entra un mensaje o se mueve una venta. Desde el plan Pro." },
];

const STEPS: { icon: Art3dName; when: string; title: string; text: string }[] = [
  {
    icon: "enchufe",
    when: "Hoy, sin tarjeta",
    title: "Conecta tu número",
    text: "Creas tu espacio y enlazas tu WhatsApp Business con la ventana oficial de Meta. Sin código y sin cambiar de número.",
  },
  {
    icon: "robot",
    when: "En minutos",
    title: "Entrena a tu agente",
    text: "Le das tu catálogo, tu tono y tus reglas. Tú decides cuándo responde solo y cuándo pasa a una persona.",
  },
  {
    icon: "apreton",
    when: "Desde el primer chat",
    title: "Él atiende, tú cierras",
    text: "El agente responde, califica y agenda. Tu equipo entra cuando hay que cerrar.",
  },
];

/** Etiqueta corta de cada plan, encima del nombre. */
const PLAN_TAG: Record<string, string> = { free: "Para probar", starter: "Para empezar", pro: "Más elegido", business: "Equipos grandes" };


export function Landing() {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [period, setPeriod] = useState<BillingPeriodKey>("month");
  const snow = useSnow();

  // Reveals y sección activa. El contenido es visible por defecto (sin JS);
  // la clase lp-js solo añade la animación al hidratar. Donde el navegador
  // sabe de líneas de tiempo de scroll (animation-timeline: view(), Chrome,
  // Safari y Firefox desde 2026), los reveals van en CSS y aquí no se observa
  // nada; el observador queda para los navegadores viejos.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.classList.add("lp-js");

    const cssTimelines = typeof CSS !== "undefined" && CSS.supports("animation-timeline: view()");
    const reveal = cssTimelines
      ? null
      : new IntersectionObserver(
          (entries) => {
            for (const e of entries) {
              if (e.isIntersecting) {
                e.target.classList.add("is-in");
                reveal?.unobserve(e.target);
              }
            }
          },
          { rootMargin: "0px 0px -10% 0px", threshold: 0.12 },
        );
    if (reveal) root.querySelectorAll(".lp-reveal").forEach((el) => reveal.observe(el));

    const sections = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(e.target.id);
      },
      { rootMargin: "-40% 0px -55% 0px", threshold: 0 },
    );
    NAV.forEach(({ id }) => {
      const el = document.getElementById(id);
      if (el) sections.observe(el);
    });

    // Los bucles (el celular, la cinta, las mini escenas, el diagrama) solo corren a la vista.
    const unwatch = watchLive(root);

    return () => {
      reveal?.disconnect();
      sections.disconnect();
      unwatch();
    };
  }, []);

  return (
    <div className="lp lp-home" id="lp-root" ref={rootRef} lang="es">
      <a href="#contenido" className="lp-skip">
        Saltar al contenido
      </a>
      <MarketingHeader active={active} home />

      <main id="contenido">

        {/* ── Portada: la promesa a la izquierda y, a la derecha, un celular con la conversación de la noche
            y lo que resuelve cada respuesta; alrededor, los canales por donde escriben. Detrás, la
            estrella de la IA en grande, cortada por el borde. ── */}
        <section className="lp-hh lp-petrol" data-snow-drift="">
          <div className="lp-hh__copy">
            {/* El rótulo tacha CRM y sella ARM: la categoría en un vistazo. */}
            <p className="lp-hero__kicker lp-anim" style={{ animationDelay: "0.02s" }}>
              <span className="lp-arm" role="img" aria-label="De CRM a ARM">
                <s>CRM</s>
                <b>ARM</b>
              </span>
              <span>Agentic Relationship Management</span>
            </p>
            {/* El dolor en una escena (el lead que escribe de noche) y quién contesta: una idea por línea. */}
            <h1 className="lp-anim" style={{ animationDelay: "0.08s" }}>
              <span className="lp-hero__line">Tus clientes escriben a medianoche.</span>{" "}
              <span className="lp-hero__line">Tu agente responde.</span>
            </h1>
            <p className="lp-hh__sub lp-anim" style={{ animationDelay: "0.16s" }}>
              Agentes de IA en tu propio número de WhatsApp: cotizan, agendan y hacen el seguimiento. Tu equipo entra a cerrar.
            </p>
            <div className="lp-hero__cta lp-anim" style={{ animationDelay: "0.24s" }}>
              <Link href="/register" className="lp-btn lp-btn--primary lp-btn--lg" data-snow="">
                Probar {TRIAL_DAYS} días gratis <Arrow />
              </Link>
              <a href="#soluciones" className="lp-btn lp-btn--ghost lp-btn--lg" data-snow="">
                Ver qué resuelve
              </a>
            </div>
            <ul className="lp-hero__proofs lp-anim" style={{ animationDelay: "0.3s" }} aria-label="Sin riesgo">
              <li>
                <Check /> Sin tarjeta
              </li>
              <li>
                <Check /> Listo en 2 minutos
              </li>
              <li>
                <Check /> Proveedor de tecnología de Meta
              </li>
            </ul>
          </div>
          <div className="lp-hh__art">
            <svg className="lp-hh__star" viewBox="127.5 372.9 46.5 46.5" aria-hidden="true">
              <path d={MARK_STAR} fill="currentColor" />
            </svg>
            <HomeHeroPhone />
          </div>
        </section>

        {/* ── Lo que te escriben, sin parar: dos filas que pasan ── */}
        <AskMarquee />

        {/* ── Soluciones: una pestaña por problema, cada una con su escena del panel ── */}
        <section className="lp-section lp-band" id="soluciones">
          <div className="lp-wrap">
            <div className="lp-head lp-ad-head lp-reveal">
              <h2>Cada problema de vender por WhatsApp, resuelto.</h2>
            </div>
            <div className="lp-reveal">
              <AdFeatureTabs tabs={SOLUTIONS} label="Lo que resuelve Driony" />
            </div>
            <div className="lp-inline-cta lp-reveal">
              <Link href="/register" className="lp-btn lp-btn--primary lp-btn--lg">
                Probar {TRIAL_DAYS} días gratis <Arrow />
              </Link>
              <span>Sin tarjeta. Tu agente atiende el primer chat hoy.</span>
            </div>
          </div>
        </section>

        {/* ── El recorrido: del primer mensaje a la venta, en cuatro frases ── */}
        <section className="lp-section" id="recorrido">
          <div className="lp-wrap">
            <div className="lp-head lp-reveal">
              <h2>Del primer mensaje a la venta, en un solo lugar.</h2>
            </div>
            <ol className="lp-path lp-path--live">
              {JOURNEY.map(([title, text], i) => (
                <li className="lp-path__step lp-reveal" key={title}>
                  <JourneyMini n={i} />
                  <h3>{title}</h3>
                  <p>{text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ── El Copiloto: lo que se le pregunta y la escena del Copiloto respondiendo ── */}
        <section className="lp-section lp-petrol" id="copiloto">
          <div className="lp-wrap">
            <div className="lp-cop lp-reveal">
              <div className="lp-head">
                <h2>Pregúntale al Copiloto cómo van tus ventas.</h2>
                <p className="lp-lede">
                  Está en la cabecera del panel, para todo tu equipo. Responde mirando tu cuenta y, si le pides un mensaje, te lo deja escrito. Enviarlo lo decides tú.
                </p>
              </div>
              <ul className="lp-cop__asks" aria-label="Preguntas que puedes hacerle">
                {COPILOT_ASKS.map((q) => (
                  <li className="lp-bub lp-cop__ask" key={q}>
                    {q}
                  </li>
                ))}
              </ul>
            </div>
            <div className="lp-reveal">
              <AdFeatureTabs tabs={COPILOT_CLIP} label="El Copiloto respondiendo a quién escribirle hoy" />
            </div>
          </div>
        </section>

        {/* ── Se conecta: por dónde te escriben y lo que tu negocio ya usa ── */}
        <section className="lp-section lp-band" id="conecta">
          <div className="lp-wrap">
            <div className="lp-head lp-reveal">
              <h2>Se conecta con lo que ya usas.</h2>
            </div>
            <div className="lp-reveal">
              <ConnectFlow />
            </div>
            <div className="lp-links lp-reveal">
              {(
                [
                  ["Donde te escriben", CHANNELS],
                  ["Con tu negocio", TOOLS],
                ] as const
              ).map(([title, items]) => (
                <div key={title}>
                  <h3>{title}</h3>
                  <dl>
                    {items.map((h) => (
                      <div className="lp-links__item" key={h.name}>
                        <dt>
                          <NavIcon name={h.icon} size={18} />
                          {h.name}
                          {h.soon && <span className="lp-links__soon">Pronto</span>}
                        </dt>
                        <dd>{h.text}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
            </div>
            <p className="lp-plans__note lp-reveal">
              Cada conexión tiene su guía paso a paso.{" "}
              <Link href="/docs" className="lp-plans__link">
                Ver la documentación <Arrow />
              </Link>
            </p>
          </div>
        </section>

        {/* ── Cómo funciona: tres pasos, con lo que tardan ── */}
        <section className="lp-section" id="como">
          <div className="lp-wrap">
            <div className="lp-head lp-reveal">
              <h2>Empiezas hoy, no en tres semanas.</h2>
            </div>
            <ol className="lp-steps" style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {STEPS.map((s, i) => (
                <li className="lp-step lp-reveal" key={s.title}>
                  <div className="lp-step__top" data-live="">
                    <div className="lp-step__n" aria-hidden="true">
                      {i + 1}
                    </div>
                    <Art3d name={s.icon} />
                  </div>
                  <span className="lp-step__when">{s.when}</span>
                  <h3>{s.title}</h3>
                  <p>{s.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ── Planes: el precio a la vista, del catálogo compartido ── */}
        <section className="lp-section lp-band" id="planes">
          <div className="lp-wrap">
            <div className="lp-head lp-reveal">
              <h2>Precio por empresa. Nunca por conversación.</h2>
              <p className="lp-lede">
                {TRIAL_DAYS} días de Pro gratis, sin tarjeta. Invitar a tu equipo no sube la factura, y que te escriban más tampoco.
              </p>
            </div>
            <div className="lp-reveal">
              <PeriodToggle value={period} onChange={setPeriod} />
            </div>
            <div className="lp-plans lp-plans--snap lp-reveal">
              {PLAN_KEYS.map((k) => {
                const plan = PLANS[k];
                const pro = k === "pro";
                return (
                  <article className={`lp-plan lp-plan--snap${pro ? " lp-plan--cloud lp-petrol" : ""}`} key={k} data-plan={k}>
                    <div className="lp-plan__tag">{PLAN_TAG[k] ?? plan.name}</div>
                    <h3>{plan.name}</h3>
                    <PeriodPrice plan={plan} period={period} />
                    <p>{plan.tagline}</p>
                    <div className="lp-plan__rows">
                      {(["numbers", "users"] as const).map((lim) => (
                        <div className="lp-row" key={lim}>
                          <span className="lp-row__ic">
                            <Check />
                          </span>
                          {formatPlanLimit(lim, plan.limits[lim])}
                        </div>
                      ))}
                      <div className="lp-row">
                        <span className="lp-row__ic">
                          <Check />
                        </span>
                        {formatAiIncluded(plan.aiTokens)}
                      </div>
                    </div>
                    <div className="lp-plan__cta">
                      <Link href="/register" className={`lp-btn ${pro ? "lp-btn--primary" : "lp-btn--ghost"}`}>
                        {plan.priceUsd === 0 ? "Empezar gratis" : `Inicia tu prueba de ${TRIAL_DAYS} días`}
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>
            <p className="lp-plans__note lp-reveal">
              Sin permanencia: bajas o cancelas cuando quieras.{" "}
              <Link href="/precios" className="lp-plans__link">
                Ver precios y límites de cada plan <Arrow />
              </Link>
            </p>
            <p className="lp-plans__note lp-plans__note--more lp-reveal">
              ¿Más de {PLANS.business.limits.numbers} números o más de {PLANS.business.limits.users} personas?{" "}
              <Link href="/precios#a-medida" className="lp-plans__link">
                Hay plan a medida <Arrow />
              </Link>
            </p>
          </div>
        </section>

        {/* ── Preguntas ── */}
        <section className="lp-section" id="preguntas">
          <div className="lp-wrap">
            <div className="lp-faq lp-reveal">
              <h2>Lo que preguntan antes de empezar</h2>
              {FAQ.map((f) => (
                <details key={f.q}>
                  <summary>{f.q}</summary>
                  <p>{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ── Cierre: el globo gigante, cortado por el borde ── */}
        <section className="lp-end lp-petrol">
          <div className="lp-bub lp-bub--out lp-end__giant lp-lime">
            <h2>Tu próximo lead escribe esta noche. ¿Quién le responde?</h2>
            <p>Pon un agente en tu número, dale tu catálogo y tus reglas, y deja de perder ventas en WhatsApp. Hoy, en dos minutos.</p>
            <div className="lp-cta__row">
              <Link href="/register" className="lp-btn lp-btn--primary lp-btn--lg" data-snow="">
                Probar {TRIAL_DAYS} días gratis <Arrow />
              </Link>
              <Link href="/login" className="lp-btn lp-btn--ghost lp-btn--lg" data-snow="">
                Iniciar sesión
              </Link>
            </div>
            <ul className="lp-end__proof" aria-label="Sin riesgo">
              <li>
                <Check /> Sin tarjeta
              </li>
              <li>
                <Check /> Sin permanencia
              </li>
              <li>
                <Check /> Sigues en Gratis al terminar
              </li>
              <li>
                <Check /> Tus datos son tuyos
              </li>
            </ul>
          </div>
          <div className="lp-end__sign" aria-hidden="true">
            <Wordmark size={46} />
          </div>
        </section>
      </main>

      <MarketingFooter home />
      {/* Al final: así se pinta encima de los fondos de las secciones (ver «Nieve» en landing.css). */}
      {snow && <Snowfall />}
    </div>
  );
}
