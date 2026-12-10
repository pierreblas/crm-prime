import Link from "next/link";
import { CUSTOM_PLAN, PLANS, TRIAL_DAYS } from "@crm/shared";
import { MARK_BUBBLE, MARK_OUTER, MARK_STAR, Wordmark } from "@/components/BrandMark";
import "./landing.css";
import { AdRequestForm } from "./AdRequestForm";
import { AdReveal } from "./AdReveal";
import { Arrow, Check, MetaMark, Minus } from "./chrome";
import { FAQ } from "./faq";
import { MetaPixel } from "./MetaPixel";

// La página a la que llevan los anuncios: corta, sin menú y pensada primero
// para el celular. Le habla a empresas con equipo de ventas (B2B), no al
// emprendedor que vende solo. Dos caminos: la prueba gratis (al alta de siempre)
// o el formulario para agendar una demo o que la implementemos.


/** Lo que un equipo de ventas hace a mano y lo que Driony hace solo. */
const TASKS = [
  ["Cada vendedor responde desde su celular personal", "Todos tus números en una bandeja, con dueño claro y el tiempo que lleva esperando cada cliente"],
  ["Repartir los leads a mano por el grupo de WhatsApp", "Asigna cada lead nuevo al vendedor con menos carga, según de dónde llegó"],
  ["Responder «¿precio?» a las 11 de la noche", "El agente de IA responde con tu catálogo y tus precios en segundos, y le pasa el chat al vendedor para cerrar"],
  ["Anotar cada venta en un Excel que nadie actualiza", "Cada conversación entra sola al embudo y ves en qué etapa va cada venta"],
  ["Acordarse de escribir al que no respondió", "Si pasan días sin respuesta, el agente lo retoma solo"],
] as const;

/** Lo que hace Driony, de punta a punta (lo que ya existe; nada «pronto»). */
const STAGES = [
  {
    step: "Capta",
    title: "Cada lead, con su origen",
    text: "WhatsApp, Instagram y Messenger en una sola bandeja. Si llegó por un anuncio de Click to WhatsApp, Driony sabe de cuál.",
  },
  {
    step: "Atiende",
    title: "Agentes de IA con tus datos",
    text: "Responden con tu catálogo, tus precios y tus respuestas. Lo que no saben no lo inventan: le pasan el chat a una persona.",
  },
  {
    step: "Automatiza",
    title: "Asignación, flujos y seguimientos",
    text: "Reparte los leads entre tus vendedores, arma flujos arrastrando bloques y vuelve a escribir a tus clientes con plantillas aprobadas por Meta.",
  },
  {
    step: "Mide",
    title: "Tu embudo y tus anuncios",
    text: "Ves en qué etapa va cada venta y quién la lleva. Y Meta se entera de quién compró, para que tus campañas busquen gente que compra.",
  },
] as const;

/**
 * Preguntas a Claude conectado a Driony (el MCP: lee y redacta, nunca envía). Las respuestas son las que dio
 * Claude de verdad el 10-12-2026 sobre una inmobiliaria de prueba, resumidas.
 */
const ASK_CLAUDE = [
  ["¿Qué ventas llevan más de 2 semanas sin moverse?", "Siete, con USD 753,000 detenidos. La etapa más trabada es «Propuesta enviada»: tres ventas por USD 425,000."],
  ["¿Quién tiene más chats esperando respuesta?", "Diego y Carla, con 4 cada uno. Hugo Romero pidió ver el departamento hoy en la tarde: conviene atenderlo ya."],
  ["¿De dónde vienen los clientes que más compran?", "De referidos: 4 contactos, 3 ventas y USD 505,000. Facebook trae más leads, pero convierte menos."],
  ["Redáctame una respuesta para Jorge Salazar.", "Listo. Preguntó si aceptan crédito Mivivienda y tu catálogo no lo dice, así que el borrador no promete nada. Carla lo revisa y lo envía desde la bandeja."],
] as const;

/** Los planes para equipos; el Gratis y el Inicial siguen en el alta y en la portada. */
const TEAM_PLANS = [PLANS.pro, PLANS.business, CUSTOM_PLAN];

/** Lo que incluye la implementación (lo que el usuario aceptó ofrecer). */
const INCLUDES = [
  "Conectamos tu número, y sigues usando WhatsApp en tu celular",
  "Armamos tu agente con tu catálogo y tus preguntas frecuentes",
  "Dejamos listos los flujos de seguimiento",
  "Capacitamos a tu equipo de ventas",
];

const FAQ_HERE = [
  "¿Necesito un número nuevo de WhatsApp?",
  "¿Puedo traer mis contactos de otra herramienta?",
  "¿Cómo sé que la IA no va a decir una tontería a un cliente?",
  "¿Cuánto cuesta la inteligencia artificial?",
  "¿Me cobran por conversación, por mensaje o por contacto?",
  "¿Mis anuncios de Meta se enteran de las ventas?",
];

/** La estrella de la IA del logo, chica, para el globo con el que responde el agente. */
function Spark() {
  return (
    <svg viewBox="127.5 372.9 46.5 46.5" width="18" height="18" aria-hidden="true">
      <path d={MARK_STAR} fill="currentColor" />
    </svg>
  );
}

const priceOf = (usd: number | null) => (usd === null ? "A consultar" : `USD ${usd} al mes`);

export function AdLanding() {
  const faq = FAQ_HERE.map((q) => FAQ.find((f) => f.q === q)).filter((f): f is { q: string; a: string } => !!f);
  return (
    <div className="lp lp-ad" id="lp-root" lang="es">
      <AdReveal />
      <a href="#contenido" className="lp-skip">
        Saltar al contenido
      </a>
      <header className="lp-nav lp-ad-top">
        <div className="lp-wrap lp-nav__inner">
          <span className="lp-brand" aria-label="Driony">
            <Wordmark size={22} />
          </span>
          <Link href="/signup" className="lp-btn lp-btn--primary lp-ad-top__cta">
            Prueba gratis
          </Link>
        </div>
      </header>

      <main id="contenido">
        {/* ── Arriba: el logo en grande, con una ejecutiva de ventas dentro de su globo y la estrella de la IA ── */}
        <section className="lp-ad-hero lp-petrol">
          <div className="lp-ad-hero__copy">
            <h1 className="lp-anim" style={{ animationDelay: "0.05s" }}>
              Ningún lead se queda esperando.
            </h1>
            <p className="lp-ad-hero__sub lp-anim" style={{ animationDelay: "0.15s" }}>
              Driony responde cada WhatsApp en segundos con agentes de IA, se lo pasa al vendedor correcto y te muestra en qué etapa va
              cada venta. Para empresas que venden por WhatsApp.
            </p>
            <div className="lp-hero__cta lp-anim" style={{ animationDelay: "0.25s" }}>
              <Link href="/signup" className="lp-btn lp-btn--primary lp-btn--lg" data-cta="trial">
                Prueba gratis {TRIAL_DAYS} días <Arrow />
              </Link>
              <a href="#demo" className="lp-btn lp-btn--ghost lp-btn--lg" data-cta="demo">
                Agenda una demo
              </a>
            </div>
            <ul className="lp-hero__proofs lp-anim" style={{ animationDelay: "0.3s" }} aria-label="Sin riesgo">
              <li>
                <Check /> Sin tarjeta
              </li>
              <li>
                <Check /> API oficial de WhatsApp
              </li>
              <li>
                <Check /> Partner de Meta
              </li>
            </ul>
          </div>
          <div className="lp-ad-hero__art">
            <div className="lp-ad-hero__frame lp-anim" style={{ animationDelay: "0.12s" }}>
              <svg className="lp-ad-hero__mark" viewBox="88 333 127.6 126" role="img" aria-label="El logo de Driony en grande: dentro de su globo, una ejecutiva de ventas llega a la oficina y lee en su celular los leads que el agente ya atendió">
                <defs>
                  <clipPath id="lp-ad-window">
                    <path d={MARK_BUBBLE} />
                  </clipPath>
                </defs>
                <path d={`${MARK_OUTER} ${MARK_BUBBLE}`} fill="var(--accent)" fillRule="evenodd" />
                <image
                  href="/landing/empieza/ejecutiva.webp"
                  x="112"
                  y="358"
                  width="78"
                  height="78"
                  preserveAspectRatio="xMidYMid slice"
                  clipPath="url(#lp-ad-window)"
                />
                {/* La estrella de la IA, de vuelta en su globo: ahora sobre una persona de verdad. */}
                <path d={MARK_STAR} fill="var(--accent)" transform="translate(126 374) scale(.36) translate(-150.72 -396.16)" />
              </svg>
              <p className="lp-ad-bubble lp-ad-bubble--ask">
                <time>11:42 p. m.</time>Hola, vi su anuncio. Somos 40 personas, ¿tienen plan para empresas?
              </p>
              <p className="lp-ad-bubble lp-ad-bubble--say">
                <Spark />
                <span>¡Sí! Te paso las opciones. ¿Te agendo una llamada con Carla mañana a las 10?</span>
              </p>
            </div>
          </div>
        </section>

        {/* ── A mano frente a con Driony, en fotos y en tareas ── */}
        <section className="lp-section" id="agente">
          <div className="lp-wrap">
            <div className="lp-head lp-ad-head lp-reveal">
              <h2>Lo que tu equipo hace a mano, Driony lo hace solo.</h2>
            </div>
            <div className="lp-ad-duo lp-reveal">
              <figure className="lp-ad-photo lp-ad-photo--before">
                <img src="/landing/empieza/gerente.webp" alt="Una gerente de ventas se toma la frente mientras cada vendedor responde desde su propio celular" width={1400} height={1045} loading="lazy" decoding="async" />
                <figcaption>
                  <Minus /> A mano: cada vendedor en su celular y nadie sabe quién respondió
                </figcaption>
              </figure>
              <figure className="lp-ad-photo lp-ad-photo--after">
                <img src="/landing/empieza/directora.webp" alt="Una directora comercial sale de la oficina al anochecer y ve en su celular que los leads siguen atendidos" width={1400} height={1128} loading="lazy" decoding="async" />
                <figcaption>
                  <Check /> Con Driony: tu equipo se va a casa y los leads siguen atendidos
                </figcaption>
              </figure>
            </div>
            <div className="lp-vs lp-reveal" role="table" aria-label="Lo que hace tu equipo a mano y lo que hace Driony">
              <div className="lp-vs__row lp-vs__row--head" role="row">
                <span role="columnheader">Tu equipo, a mano</span>
                <span role="columnheader">Con Driony</span>
              </div>
              {TASKS.map(([bad, good]) => (
                <div className="lp-vs__row" role="row" key={bad}>
                  <span className="lp-bub lp-vs__bad" role="cell">
                    <Minus />
                    {bad}
                  </span>
                  <span className="lp-bub lp-bub--out lp-vs__good" role="cell">
                    <Check />
                    {good}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ── Lo que hace Driony de punta a punta: la bandeja y las cuatro etapas ── */}
        <section className="lp-section lp-band" id="funciones">
          <div className="lp-wrap">
            <div className="lp-head lp-ad-head lp-reveal">
              <h2>Todo tu proceso de ventas por WhatsApp, en un solo lugar.</h2>
            </div>
            <figure className="lp-stage lp-reveal lp-ad-shot">
              <div className="lp-shot">
                {(["dark", "light"] as const).map((theme) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    key={theme}
                    className={`lp-shot__img lp-shot__img--${theme}`}
                    src={theme === "dark" ? "/landing/bandeja.webp" : "/landing/bandeja-claro.webp"}
                    alt="La bandeja de Driony: los chats de WhatsApp de tus clientes, con el agente de IA respondiendo"
                    width={2160}
                    height={1350}
                    loading="lazy"
                    decoding="async"
                  />
                ))}
              </div>
              <figcaption className="lp-ad-shot__note">
                <MetaMark />
                La bandeja de tu equipo en Driony, con la API oficial de WhatsApp Business. Tú decides cuándo responde la IA y cuándo solo
                le sugiere la respuesta al vendedor.
              </figcaption>
            </figure>
            <ol className="lp-ad-stages lp-reveal">
              {STAGES.map((s) => (
                <li key={s.step}>
                  <span className="lp-ad-stages__step">{s.step}</span>
                  <h3>{s.title}</h3>
                  <p>{s.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ── Pregúntale a Claude: Claude conectado a tu Driony lee tus datos y redacta; no envía mensajes ── */}
        <section className="lp-section lp-petrol" id="claude">
          <div className="lp-wrap lp-ad-claude">
            <div className="lp-head lp-reveal">
              <h2>Pregúntale a Claude por tus ventas.</h2>
              <p className="lp-lede">
                Conecta Claude a tu Driony con una clave y pregúntale como a un analista. Lee tus ventas, tus chats y tu embudo, y te
                redacta respuestas. Los mensajes a tus clientes los envía siempre tu equipo.
              </p>
              <p className="lp-ad-small">Desde el plan Pro. Ejemplo real con una inmobiliaria de prueba.</p>
            </div>
            <ol className="lp-ad-qa lp-reveal" aria-label="Preguntas de ejemplo y lo que respondió Claude">
              {ASK_CLAUDE.map(([q, a]) => (
                <li key={q}>
                  <p className="lp-ad-qa__q">{q}</p>
                  <p className="lp-ad-qa__a">
                    <b>Claude</b>
                    {a}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ── Cuánto cuesta, del catálogo de planes ── */}
        <section className="lp-section" id="precios">
          <div className="lp-wrap">
            <div className="lp-head lp-reveal">
              <h2>Precio por empresa. Nunca por conversación.</h2>
              <p className="lp-lede">
                Prueba {TRIAL_DAYS} días de Pro gratis, sin tarjeta y sin permanencia. Si tu operación es más grande, la armamos a medida.
              </p>
            </div>
            <dl className="lp-ad-plans lp-reveal">
              {TEAM_PLANS.map((p) => (
                <div key={p.key} className={p.key === "pro" ? "is-pick" : undefined} data-plan={p.key}>
                  <dt>
                    {p.name}
                    {p.key === "pro" && <span className="lp-ad-plans__tag">Más elegido</span>}
                  </dt>
                  <dd className="lp-ad-plans__price">{priceOf(p.priceUsd)}</dd>
                  <dd className="lp-ad-plans__what">{p.tagline}</dd>
                </div>
              ))}
            </dl>
            <p className="lp-ad-small lp-reveal">Lo que cobra Meta por los mensajes de WhatsApp va aparte: lo paga tu cuenta directamente, sin recargo de Driony.</p>
          </div>
        </section>

        {/* ── Te lo dejamos funcionando: lo que incluye y el formulario ── */}
        <section className="lp-section lp-band" id="implementacion">
          <div className="lp-wrap lp-ad-impl">
            <div className="lp-ad-impl__copy lp-reveal">
              <div className="lp-head">
                <h2>¿Prefieres que lo implementemos con tu equipo?</h2>
                <p className="lp-lede">Lo armamos contigo y te lo entregamos funcionando. Te cotizamos según tu operación.</p>
              </div>
              <ul className="lp-ad-includes">
                {INCLUDES.map((t) => (
                  <li key={t}>
                    <Check />
                    {t}
                  </li>
                ))}
              </ul>
              <figure className="lp-ad-photo lp-ad-photo--team">
                <img src="/landing/empieza/equipo-ventas.webp" alt="Una gerente comercial y su equipo de ventas conversan en una sala de reuniones con vista a la ciudad" width={1400} height={1045} loading="lazy" decoding="async" />
              </figure>
            </div>
            <div className="lp-ad-impl__form" id="demo">
              <AdRequestForm />
            </div>
          </div>
        </section>

        {/* ── Preguntas ── */}
        <section className="lp-section" id="preguntas">
          <div className="lp-wrap">
            <div className="lp-faq lp-reveal">
              <h3>Lo que preguntan antes de empezar</h3>
              {faq.map((f) => (
                <details key={f.q}>
                  <summary>{f.q}</summary>
                  <p>{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ── Cierre: el globo gigante ── */}
        <section className="lp-end lp-petrol">
          <div className="lp-bub lp-bub--out lp-end__giant lp-lime">
            <h2>Tu próximo lead escribe esta noche. ¿Quién le responde?</h2>
            <p>Pon a tus agentes a atender hoy mismo. O agenda una demo y lo implementamos con tu equipo.</p>
            <div className="lp-cta__row">
              <Link href="/signup" className="lp-btn lp-btn--primary lp-btn--lg">
                Prueba gratis {TRIAL_DAYS} días <Arrow />
              </Link>
              <a href="#demo" className="lp-btn lp-btn--ghost lp-btn--lg">
                Agenda una demo
              </a>
            </div>
            <ul className="lp-end__proof" aria-label="Sin riesgo">
              <li>
                <Check /> Sin tarjeta
              </li>
              <li>
                <Check /> Sin permanencia
              </li>
              <li>
                <Check /> API oficial de WhatsApp
              </li>
            </ul>
          </div>
          <div className="lp-end__sign" aria-hidden="true">
            <Wordmark size={46} />
          </div>
        </section>
      </main>

      <footer className="lp-foot lp-ad-foot">
        <div className="lp-wrap">
          <span>© {new Date().getFullYear()} Driony</span>
          <Link href="/privacy">Privacidad</Link>
          <Link href="/terms">Términos</Link>
        </div>
        <MetaPixel />
      </footer>
    </div>
  );
}
