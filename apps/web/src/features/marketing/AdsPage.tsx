"use client";

import Link from "next/link";
import { TRIAL_DAYS } from "@crm/shared";
import { MARK_STAR, Wordmark } from "../../components/BrandMark";
import { NavIcon, type IconName } from "../../components/NavIcons";
import "./landing.css";
import { Arrow, Check, MarketingFooter, MarketingHeader } from "./chrome";
import { AdFeatureTabs, type FeatureTab } from "./AdFeatureTabs";
import { AdReveal } from "./AdReveal";
import { AdHeroPhone } from "./AdHeroPhone";
import { Art3d, type Art3dName } from "./Art3d";

// La página de anuncios (/anuncios): qué anuncio de Meta trae ventas, no solo mensajes. Sale de la
// página «Vambe Ads» que mandó el dueño el 23-12-2026, con el orden de sus ideas y la promesa de
// Driony: solo lo que el producto hace hoy. No promete Google ni TikTok, ni crear campañas o
// creativas, ni gasto o retorno (Driony no lee el gasto de Meta), ni cifras de clientes.
//
// Es de la familia de la portada (por eso lleva lp-home): el mismo hero, las mismas escenas dibujadas
// del panel y los mismos fondos. La acción principal es la demo, que es lo que pide una empresa con
// equipo de ventas; probar gratis queda al lado.

const DEMO = "/empieza#demo";

const SCENES: FeatureTab[] = [
  {
    key: "anuncios",
    label: "Qué anuncio vende",
    icon: "megaphone",
    caption: "En tu Panel, anuncio por anuncio: cuántos escribieron, cuántos son potenciales, cuántos compraron y cuánto vendiste. El que más chats trae no siempre es el que más vende.",
  },
  {
    key: "anunciochat",
    label: "Cada chat con su anuncio",
    icon: "inbox",
    caption: "El anuncio llega encima del primer mensaje. Tu agente lo lee antes de responder: un «info» a secas ya tiene contexto.",
  },
];

/** Icono (Art3d), titular y lo que hay detrás. */
const ANSWERS: readonly (readonly [Art3dName, string, string])[] = [
  [
    "megafono",
    "Sabes qué anuncio vende.",
    "Cada chat que llega de un anuncio queda marcado con ese anuncio. Ves cuántos escribieron, cuántos compraron y cuánto vendiste con cada uno. Al lado, los que llegaron sin anuncio, para comparar.",
  ],
  [
    "diana",
    "Meta aprende quién te compra.",
    "Cuando un cliente pasa a potencial o compra, Driony se lo avisa a Meta con el valor de la venta. Así tus campañas pueden buscar gente que compra, no solo gente que escribe.",
  ],
  [
    "globo",
    "Nadie espera después del clic.",
    "Tu agente responde en segundos, a cualquier hora, y ya sabe por qué anuncio llegó el cliente. Si escribe solo «info» o «¿cuánto cuesta?», le habla de lo que vio en el anuncio.",
  ],
];

const STEPS: { icon: Art3dName; when: string; title: string; text: string }[] = [
  {
    icon: "enchufe",
    when: "Una sola vez",
    title: "Conectas tu WhatsApp y tu página",
    text: "Tus anuncios siguen como están. Los que abren WhatsApp, Instagram o Messenger no necesitan configuración.",
  },
  {
    icon: "celular",
    when: "En cada chat",
    title: "El chat llega con su anuncio",
    text: "En la bandeja ves el anuncio encima del primer mensaje: titular, texto y enlace. Tu agente lo lee antes de responder.",
  },
  {
    icon: "embudo",
    when: "En tu embudo",
    title: "Queda registrado qué pasó",
    text: "Potencial, ganada o perdida: lo marca tu equipo o tu agente. Al ganar una venta, Driony pregunta cuánto fue.",
  },
  {
    icon: "grafico",
    when: "Sin que hagas nada",
    title: "Meta se entera y tú lo ves",
    text: "La venta sale hacia Meta una sola vez, con su valor, y aparece en tu Panel junto al anuncio que la trajo.",
  },
];

/** Los dos anuncios de la foto de la frase: los mismos números de la escena «Ventas por anuncio». */
const VERSUS = [
  { img: "surco", name: "Residencial Surco", chats: 19, sales: "1 venta", best: false },
  { img: "miraflores", name: "Torre Miraflores", chats: 12, sales: "2 ventas", best: true },
];

type Item = { icon: IconName; name: string; text: string };
const MEASURE: Item[] = [
  { icon: "chart", name: "Ventas por anuncio", text: "En el Panel: chats, potenciales, ventas, monto vendido y qué porcentaje compra, por anuncio y por periodo." },
  {
    icon: "megaphone",
    name: "Aviso de ventas a Meta",
    text: "Lead interesado, lead calificado y compra con su valor. Tú eliges qué etapa del embudo avisa qué. Sin Zapier ni hojas de cálculo.",
  },
  { icon: "plug", name: "Tus datos, también fuera", text: "El origen y los UTM de cada contacto salen por la API, para tu propio reporte. Desde el plan Pro." },
];
const ATTEND: Item[] = [
  {
    icon: "template",
    name: "Formularios de Facebook e Instagram",
    text: "Cada lead entra solo a la etapa que elijas, con sus respuestas. Si después te escribe por WhatsApp, Driony une el formulario con el chat.",
  },
  { icon: "bot", name: "Un agente que sabe de dónde viene cada cliente", text: "Anuncio, formulario, campaña y UTM: responde sobre lo que el cliente vio." },
  { icon: "flow", name: "Flujos según el anuncio", text: "Un flujo arranca cuando alguien llega desde un anuncio y sigue un camino distinto según cuál fue." },
  { icon: "user", name: "Te ayudamos a dejarlo andando", text: "Si prefieres no configurarlo tú, lo implementamos con tu equipo. Se cotiza según tu operación." },
];

const QUESTIONS = [
  {
    q: "¿Tengo que cambiar mis campañas?",
    a: "No. Driony lee el anuncio que Meta adjunta al primer mensaje del cliente. Tus anuncios de clic a WhatsApp, Instagram y Messenger siguen igual.",
  },
  { q: "¿Funciona con Google o TikTok?", a: "Hoy, solo con anuncios de Meta (Facebook e Instagram)." },
  {
    q: "¿Driony crea o publica mis anuncios?",
    a: "No. Tus campañas las sigues manejando tú o tu agencia en Meta. Driony te dice cuáles venden y le devuelve esas ventas a Meta.",
  },
  {
    q: "¿Veo cuánto gasté en cada anuncio?",
    a: "No: el gasto está en Meta. Driony te da, por anuncio, los chats, las ventas y el monto vendido, que es el dato que a Meta le falta.",
  },
  {
    q: "¿Qué pasa si un cliente vuelve meses después?",
    a: "Si vuelve por su cuenta, esa venta no se le cuenta al anuncio viejo. Si vuelve tocando otro anuncio, cuenta para ese.",
  },
  { q: "¿Se paga aparte?", a: "No. Viene en todos los planes." },
];

export function AdsPage() {
  return (
    <div className="lp lp-home lp-ads" id="lp-root" lang="es">
      <AdReveal />
      <a href="#contenido" className="lp-skip">
        Saltar al contenido
      </a>
      <MarketingHeader active="anuncios" />

      <main id="contenido">
        {/* ── Portada: la pregunta que el costo por mensaje no responde y, al lado, el anuncio y el chat que trajo ── */}
        <section className="lp-hh lp-petrol">
          <div className="lp-hh__copy">
            <p className="lp-hero__kicker lp-anim" style={{ animationDelay: "0.02s" }}>
              <span className="lp-ads__kicker">
                <NavIcon name="megaphone" size={15} /> Driony para anuncios de Meta
              </span>
            </p>
            <h1 className="lp-anim" style={{ animationDelay: "0.08s" }}>
              <span className="lp-hero__line">Tus anuncios traen chats.</span> <span className="lp-hero__line">¿Cuáles traen ventas?</span>
            </h1>
            <p className="lp-hh__sub lp-anim" style={{ animationDelay: "0.16s" }}>
              Driony une cada venta que cierras por WhatsApp, Instagram o Messenger con el anuncio que la trajo. Y le avisa a Meta quién compró, para que tus
              campañas busquen más clientes así.
            </p>
            <div className="lp-hero__cta lp-anim" style={{ animationDelay: "0.24s" }}>
              <Link href={DEMO} className="lp-btn lp-btn--primary lp-btn--lg" data-cta="demo">
                Agenda una demo <Arrow />
              </Link>
              <Link href="/register" className="lp-btn lp-btn--ghost lp-btn--lg">
                Probar {TRIAL_DAYS} días gratis
              </Link>
            </div>
            <ul className="lp-hero__proofs lp-anim" style={{ animationDelay: "0.3s" }} aria-label="Para empezar">
              <li>
                <Check /> Con los anuncios que ya tienes
              </li>
              <li>
                <Check /> Viene en todos los planes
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
            <AdHeroPhone />
          </div>
        </section>

        {/* ── Lo que cambia: el panel real y las tres respuestas ── */}
        <section className="lp-section lp-band" id="ventas">
          <div className="lp-wrap">
            <div className="lp-head lp-ad-head lp-reveal">
              <h2>Meta te dice cuántos escribieron. Driony, cuántos compraron.</h2>
            </div>
            <div className="lp-reveal">
              <AdFeatureTabs tabs={SCENES} label="Los anuncios en Driony" />
            </div>
            <ol className="lp-path lp-ads__answers">
              {ANSWERS.map(([icon, title, text]) => (
                <li className="lp-path__step lp-reveal" key={title}>
                  <Art3d name={icon} />
                  <h3>{title}</h3>
                  <p>{text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ── Cómo funciona: del clic a la venta, en cuatro pasos ── */}
        <section className="lp-section" id="como">
          <div className="lp-wrap">
            <div className="lp-head lp-reveal">
              <h2>Del clic a la venta, sin perder el hilo.</h2>
            </div>
            <ol className="lp-steps">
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

        {/* ── Qué incluye: lo que mide y lo que atiende, sin módulo aparte ── */}
        <section className="lp-section lp-band" id="incluye">
          <div className="lp-wrap">
            <div className="lp-head lp-reveal">
              <h2>No es un módulo aparte. Viene en tu plan.</h2>
            </div>
            <div className="lp-links lp-reveal">
              {(
                [
                  ["Para saber qué vende", MEASURE],
                  ["Para atender lo que llega", ATTEND],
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
                        </dt>
                        <dd>{h.text}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
            </div>
            <p className="lp-plans__note lp-reveal">
              Conectarlo tiene su guía paso a paso.{" "}
              <Link href="/docs/meta-ads" className="lp-plans__link">
                Ver la guía de anuncios de Meta <Arrow />
              </Link>
            </p>
            <p className="lp-plans__note lp-plans__note--more lp-reveal">
              ¿Cuánto cuesta cada plan?{" "}
              <Link href="/precios" className="lp-plans__link">
                Ver precios y límites <Arrow />
              </Link>
            </p>
          </div>
        </section>

        {/* ── La frase: por qué importa ── */}
        <section className="lp-section lp-petrol lp-ads__claim">
          <div className="lp-wrap lp-ads__claim-grid lp-reveal">
            <div>
              <h2>Un mensaje barato no es una venta.</h2>
              <p>Si hoy decides tu presupuesto por costo por mensaje, mañana lo decides por ventas.</p>
              <Link href={DEMO} className="lp-btn lp-btn--primary lp-btn--lg" data-cta="demo">
                Agenda una demo <Arrow />
              </Link>
            </div>
            <figure className="lp-ads__team">
              <img
                src="/landing/anuncios/equipo-marketing.webp"
                alt="Una gerente de marketing le muestra a un director comercial, en una laptop, qué anuncios terminaron en ventas"
                width={1400}
                height={1050}
                loading="lazy"
                decoding="async"
              />
              {/* Lo que están viendo: dos anuncios del Panel de la demostración. El que trae más chats no es el que más vende. */}
              <figcaption className="lp-ads__versus">
                {VERSUS.map((v) => (
                  <span key={v.name} className={v.best ? "is-best" : undefined}>
                    <img src={`/landing/anuncios/anuncio-${v.img}-mini.webp`} alt="" width={160} height={160} loading="lazy" decoding="async" />
                    <span>
                      <b>{v.name}</b>
                      <small>
                        {v.chats} chats · {v.sales}
                      </small>
                    </span>
                    {v.best && <Check />}
                  </span>
                ))}
              </figcaption>
            </figure>
          </div>
        </section>

        {/* ── Preguntas, también las incómodas ── */}
        <section className="lp-section" id="preguntas">
          <div className="lp-wrap">
            <div className="lp-faq lp-reveal">
              <h2>Lo que preguntan antes de conectarlo</h2>
              {QUESTIONS.map((f) => (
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
            <h2>Tu anuncio ya está corriendo. ¿Sabes si vende?</h2>
            <p>Conecta tu WhatsApp y mira, anuncio por anuncio, cuáles te traen clientes que compran.</p>
            <div className="lp-cta__row">
              <Link href={DEMO} className="lp-btn lp-btn--primary lp-btn--lg" data-cta="demo">
                Agenda una demo <Arrow />
              </Link>
              <Link href="/register" className="lp-btn lp-btn--ghost lp-btn--lg">
                Probar {TRIAL_DAYS} días gratis
              </Link>
            </div>
            <ul className="lp-end__proof" aria-label="Sin riesgo">
              <li>
                <Check /> Sin tarjeta
              </li>
              <li>
                <Check /> Sin cambiar tus campañas
              </li>
              <li>
                <Check /> Sin permanencia
              </li>
            </ul>
          </div>
          <div className="lp-end__sign" aria-hidden="true">
            <Wordmark size={46} />
          </div>
        </section>
      </main>

      <MarketingFooter />
    </div>
  );
}
