"use client";

import { useState } from "react";
import Link from "next/link";
import { Wordmark } from "../../components/BrandMark";
import {
  AI_PACKS,
  AI_PACK_MONTHS,
  BILLING_PERIODS,
  CUSTOM_PLAN,
  FEATURE_LABELS,
  formatAiIncluded,
  formatPeriodOffer,
  formatPlanLimit,
  formatRetention,
  PLAN_FEATURES,
  PLAN_KEYS,
  PLANS,
  retentionLabel,
  SELF_HOSTED_PLAN,
  TRIAL_AI_TOKENS,
  TRIAL_DAYS,
  TRIAL_PLAN,
  type BillingPeriodKey,
  type PlanDef,
  type PlanLimit,
  AI_TOKENS_PER_CONVERSATION,
  formatTokens,
} from "@crm/shared";
import "./landing.css";
import { PeriodPrice, PeriodToggle } from "./BillingPeriod";
import { Arrow, Check, CONTACT, GITHUB, IconGit, MarketingFooter, MarketingHeader, Minus } from "./chrome";

/** Lo que llevan todos los planes de la nube, también el gratis. */
const INCLUDED = [
  "Bandeja en tiempo real, multi-número",
  "Agente de IA incluido, o con tu propia clave sin límite de tokens",
  "Embudos con automatizaciones por etapa",
  "Flujos y respuestas por palabra clave",
  "Catálogo con precios en varias monedas",
  "Conversiones de anuncios a Meta",
  "Campos personalizados y etiquetas",
  "Base de conocimiento del agente",
  "Llamadas registradas en el chat",
  "Soporte por correo",
];

const n = (v: number | null) => (v ?? 0).toLocaleString("es");
/** "2,5 M en Gratis, 12 M en Inicial, 50 M en Pro y 150 M en Empresa", del catálogo. */
const AI_BY_PLAN = (() => {
  const parts = PLAN_KEYS.map((k) => `${formatTokens(PLANS[k].aiTokens ?? 0)} en ${PLANS[k].name}`);
  return `${parts.slice(0, -1).join(", ")} y ${parts.at(-1)}`;
})();
const PACKS_TEXT = AI_PACKS.map((p) => `${formatTokens(p.tokens)} por USD ${p.priceUsd}`).join(" o ");
const RETENTION_BY_PLAN = (() => {
  const parts = PLAN_KEYS.map((k) => `${retentionLabel(PLANS[k].mediaRetentionDays)} en ${PLANS[k].name}`);
  return `${parts.slice(0, -1).join(", ")} y ${parts.at(-1)}`;
})();

/** "un 10 % menos si pagas 6 meses y un 20 % menos si pagas el año", del catálogo. */
const OFF_TEXT = BILLING_PERIODS.filter((p) => p.discountPct > 0)
  .map((p) => `un ${p.discountPct} % menos si pagas ${p.months === 12 ? "el año" : `${p.months} meses`}`)
  .join(" y ");

const FAQ = [
  {
    q: "¿Necesito tarjeta para empezar?",
    a: `No. Al crear tu cuenta tienes ${TRIAL_DAYS} días de Pro gratis, sin tarjeta, con ${formatTokens(TRIAL_AI_TOKENS)} de tokens de IA para probar el agente. Al terminar sigues en el plan Gratis, que no caduca, y pasas a Inicial, Pro o Empresa cuando lo necesites.`,
  },
  {
    q: "¿Qué pasa cuando termina la prueba?",
    a: "No se corta ni se borra nada: tu cuenta pasa al plan Gratis con tus chats, contactos, embudos y agentes. Si durante la prueba conectaste más números o invitaste a más personas de las que admite Gratis, se quedan; lo que se frena es añadir más. La coexistencia vuelve desde Inicial; las difusiones y la API, con Pro. En el panel ves cada día cuánto te queda de prueba.",
  },
  {
    q: "¿Se cobra por usuario?",
    a: `No. El precio es por empresa, no por persona: Pro incluye hasta ${n(PLANS.pro.limits.users)} personas por USD ${PLANS.pro.priceUsd} al mes, y Empresa, hasta ${n(PLANS.business.limits.users)}. Invitar a alguien más no te sube la factura.`,
  },
  {
    q: "¿Cómo se paga un plan?",
    a: "Lo eliges y lo pagas en Ajustes › Plan, en línea con Flow: con tarjeta, y se renueva solo, o con pago único con tarjeta en la página de Flow, y te avisamos antes de que venza. Se paga por adelantado cada mes, cada 6 meses o cada año. Subir de plan cobra solo la diferencia; bajar o cancelar se aplica al siguiente periodo. Si prefieres transferencia directa con factura, escríbenos.",
  },
  {
    q: "¿Hay descuento si pago más tiempo por adelantado?",
    a: `Sí: ${OFF_TEXT}. Inicial queda en ${formatPeriodOffer(PLANS.starter)}; Pro, en ${formatPeriodOffer(PLANS.pro)}; Empresa, en ${formatPeriodOffer(PLANS.business)}. No es obligatorio: puedes pagar mes a mes. Si cancelas antes, tu plan sigue hasta el final de lo que pagaste y esa parte no se devuelve.`,
  },
  {
    q: "¿Qué pasa cuando llego a un límite?",
    a: "Los límites cuentan al añadir: al conectar otro número, invitar a otra persona, o crear a mano un contacto o una oportunidad. Lo que ya tienes no se toca nunca, tampoco si bajas de plan. Y quien te escribe por WhatsApp entra siempre, aunque estés al tope de contactos u oportunidades: lo que se frena es crear o importar a mano. En Ajustes › Plan ves el uso y el plan que lo amplía.",
  },
  {
    q: "¿Y si necesito más que el plan Empresa?",
    a: `Para más de ${n(PLANS.business.limits.numbers)} números, más de ${n(PLANS.business.limits.users)} personas o un volumen muy alto de conversaciones hay plan a medida. Nos cuentas cuántos números, cuánta gente y cuántos chats al día manejas, y te pasamos un precio para tu caso. Mientras lo vemos no se corta nada: lo que ya tienes en tu cuenta se queda.`,
  },
  {
    q: "¿Hay límite de mensajes o de almacenamiento?",
    a: `No vendemos gigas ni cobramos por mensaje: escribe y recibe lo que haga falta, y que te escriban más no cambia la cifra. Si tu negocio crece mucho de forma sostenida, te propondremos el plan que te corresponde; nunca una sorpresa en la factura. Lo único que caduca son los adjuntos (fotos, audios, documentos): se guardan ${RETENTION_BY_PLAN}; el texto de la conversación se conserva siempre.`,
  },
  {
    q: "¿La inteligencia artificial está incluida en el precio?",
    a: `Sí. Cada plan trae un cupo de tokens de IA al mes (${AI_BY_PLAN}), sin claves ni configuración. Son los mismos tokens que Driony paga al proveedor, sin créditos inventados: todo lo que hace la IA (el agente, el Copiloto que ayuda a tu equipo a vender, los asistentes, los audios y las imágenes) sale del mismo medidor. Una conversación atendida gasta unos ${formatTokens(AI_TOKENS_PER_CONVERSATION)}. Si un mes se te queda corto, sumas tokens extra (${PACKS_TEXT}, una sola vez) que valen ${AI_PACK_MONTHS} meses. Al gastarlos, el agente termina las conversaciones que ya atendía y los chats nuevos pasan a tu equipo hasta el mes siguiente. Y si conectas tu propia clave de OpenAI, Anthropic o cualquier API compatible, no hay cupo, eliges el modelo de cada agente y pagas a tu proveedor a su precio, sin margen nuestro.`,
  },
  {
    q: "¿Y las conversaciones de WhatsApp?",
    a: "Las cobra Meta directamente a tu cuenta de WhatsApp Business, según su tarifa por país y tipo de mensaje, con un cupo mensual gratis por número. Driony no añade nada por mensaje ni te pide saldo: esa cuenta es entre tú y Meta.",
  },
  {
    q: "¿Puedo instalarlo en mi servidor en lugar de usar la nube?",
    a: "Sí. Driony es código abierto (AGPL-3.0) y se instala con Docker Compose, sin planes ni límites. Tus datos se quedan en tu base y usas tu propia app de Meta. Si luego quieres la nube, o al revés, se migra: es el mismo esquema de datos.",
  },
];

/** Página de precios: los planes salen del catálogo compartido, así que cambian aquí cuando cambian en el código. */
export function Pricing() {
  const [period, setPeriod] = useState<BillingPeriodKey>("month");
  return (
    <div className="lp" id="lp-root" lang="es" suppressHydrationWarning>
      <a href="#contenido" className="lp-skip">
        Saltar al contenido
      </a>
      <MarketingHeader active="precios" />

      <main id="contenido">
        {/* El título, en grande: un globo niebla cortado por la cabecera y el borde izquierdo. */}
        <section className="lp-phero lp-petrol">
          <div className="lp-bub lp-bub--out lp-phero__giant">
            <h1>Precios claros, sin sorpresas.</h1>
            <p className="lp-lede">
              Pruébalo {TRIAL_DAYS} días con todo Pro, sin tarjeta. Después sigues gratis o eliges tu plan:
              se paga por empresa, no por usuario. La IA ya viene incluida, y los mensajes de WhatsApp los cobra Meta a tu
              cuenta, sin recargo nuestro.
            </p>
          </div>
        </section>

        <section className="lp-section lp-section--first">
          <div className="lp-wrap">
            <PeriodToggle value={period} onChange={setPeriod} />
            <div className="lp-plans lp-plans--4">
              {PLAN_KEYS.map((k) => (
                <PlanCard key={k} plan={PLANS[k]} period={period} highlight={k === "pro"} />
              ))}
            </div>
            <CustomPlan />

            <AiWays />

            <div className="lp-included">
              <h2>Incluido en todos los planes</h2>
              <ul className="lp-included__list">
                {INCLUDED.map((t) => (
                  <li key={t}>
                    <Check /> {t}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section className="lp-section lp-band" id="servidor">
          <div className="lp-wrap">
            <article className="lp-plan lp-plan--self">
              <div className="lp-plan__self-grid">
                <div>
                  <div className="lp-plan__tag">Código abierto · AGPL-3.0</div>
                  <h3>{SELF_HOSTED_PLAN.name}</h3>
                  <p className="lp-price">
                    Gratis <small>para siempre</small>
                  </p>
                  <p>
                    El CRM completo para una empresa, con tus datos en tu base y tus propias claves. Lo
                    levantas con Docker en tu servidor y no dependes de nadie. {SELF_HOSTED_PLAN.tagline}
                  </p>
                  <div className="lp-plan__cta">
                    <a href={GITHUB} target="_blank" rel="noopener noreferrer" className="lp-btn lp-btn--ghost">
                      <IconGit /> Ver en GitHub
                    </a>
                    <Link href="/docs/autoalojado" className="lp-btn lp-btn--ghost">
                      Guía de instalación
                    </Link>
                  </div>
                </div>
                <div className="lp-plan__rows">
                  {[
                    "Una empresa; usuarios, números, contactos y oportunidades sin límite",
                    "Adjuntos sin plazo: el disco es tuyo",
                    "Se instala con Docker Compose en tu servidor",
                    "Tu app de Meta y tus claves de IA",
                    "Coexistencia, difusiones, API y webhooks incluidos",
                    "Actualizas tú, cuando quieras, desde GitHub",
                  ].map((t) => (
                    <div className="lp-row" key={t}>
                      <span className="lp-row__ic">
                        <Check />
                      </span>
                      {t}
                    </div>
                  ))}
                </div>
              </div>
            </article>
          </div>
        </section>

        <section className="lp-section">
          <div className="lp-wrap">
            <div className="lp-faq">
              <h3>Preguntas sobre precios</h3>
              {FAQ.map((f) => (
                <details key={f.q}>
                  <summary>{f.q}</summary>
                  <p>{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="lp-end lp-petrol">
          <div className="lp-bub lp-bub--out lp-end__giant lp-lime">
            <h2>Empieza hoy, paga cuando crezcas.</h2>
            <p>Tu espacio en tu-empresa.driony.com en dos minutos. {TRIAL_DAYS} días de Pro gratis, sin tarjeta.</p>
            <div className="lp-cta__row">
              <Link href="/register" className="lp-btn lp-btn--primary lp-btn--lg">
                Probar {TRIAL_DAYS} días gratis <Arrow />
              </Link>
              <a href={`mailto:${CONTACT}?subject=Planes%20de%20Driony`} className="lp-btn lp-btn--ghost lp-btn--lg">
                Hablar con nosotros
              </a>
            </div>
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

/**
 * Las tres maneras de pagar la IA, una al lado de otra: incluida, con
 * tokens extra o con tu clave. Es lo que nos diferencia, así que va
 * justo debajo de los planes y antes de la lista de lo incluido.
 */
function AiWays() {
  const min = Math.min(...PLAN_KEYS.map((k) => PLANS[k].aiTokens ?? 0));
  const max = Math.max(...PLAN_KEYS.map((k) => PLANS[k].aiTokens ?? 0));
  return (
    <section className="lp-ai" aria-labelledby="lp-ai-title">
      <div className="lp-ai__head">
        <h2 id="lp-ai-title">La IA, como prefieras</h2>
        <p>
          Contamos tokens, los mismos que pagamos al proveedor: sin créditos inventados ni cobro por conversación. Todo lo
          que hace la IA sale del mismo medidor, y lo ves en tiempo real.
        </p>
      </div>
      <div className="lp-ai__ways">
        <div className="lp-ai__way">
          <span className="lp-ai__fig">
            {formatTokens(min)}–{formatTokens(max)}
          </span>
          <h3>Incluida en tu plan</h3>
          <p>Tokens al mes según el plan, sin claves ni configuración. El agente funciona desde el primer día.</p>
        </div>
        <div className="lp-ai__way">
          <span className="lp-ai__fig">+{formatTokens(AI_PACKS[0].tokens)}</span>
          <h3>Tokens extra</h3>
          <p>
            Para el mes que se queda corto: {PACKS_TEXT}, una sola vez. Valen {AI_PACK_MONTHS} meses y se gastan solo
            después de tu cupo.
          </p>
        </div>
        <div className="lp-ai__way">
          <span className="lp-ai__fig">Sin cupo</span>
          <h3>Con tu propia clave</h3>
          <p>
            Conecta OpenAI, Anthropic o cualquier API compatible, elige el modelo de cada agente y paga a tu proveedor a
            su precio. Sin margen nuestro.
          </p>
        </div>
      </div>
    </section>
  );
}

/** Crear la cuenta con este plan elegido: al terminar el alta se abre su pago en Ajustes › Plan. */
function buyHref(plan: PlanDef, period: BillingPeriodKey): string {
  return `/signup?plan=${plan.key}&periodo=${period}`;
}

/** Etiqueta corta de cada plan, encima del nombre. */
const TAG: Record<string, string> = { free: "Para probar", starter: "Para empezar", pro: "Más elegido", business: "Equipos grandes" };

/**
 * Por encima de Empresa: sin precio público, se acuerda con cada empresa. Va
 * debajo de los cuatro planes, a lo ancho, porque no se compra con un botón.
 */
function CustomPlan() {
  const top = PLANS.business.limits;
  return (
    <article className="lp-plan lp-plan--custom" id="a-medida" data-plan={CUSTOM_PLAN.key}>
      <div className="lp-plan__custom-grid">
        <div>
          <div className="lp-plan__tag">Más que {PLANS.business.name}</div>
          <h3>{CUSTOM_PLAN.name}</h3>
          <p className="lp-price">A consultar</p>
          <p>
            Para más de {n(top.numbers)} números, más de {n(top.users)} personas o un volumen muy alto de conversaciones.
            Nos cuentas cómo trabajas y te pasamos un precio para tu caso.
          </p>
        </div>
        <div className="lp-plan__rows">
          {[
            "Números, personas, contactos y oportunidades según lo que necesites",
            "IA con el cupo que acordemos, o con tu propia clave sin cupo",
            `Todo lo de ${PLANS.business.name}: coexistencia, difusiones, API y soporte prioritario`,
          ].map((t) => (
            <div className="lp-row" key={t}>
              <span className="lp-row__ic">
                <Check />
              </span>
              {t}
            </div>
          ))}
        </div>
        <div className="lp-plan__cta">
          <a href={`mailto:${CONTACT}?subject=${encodeURIComponent("Plan a medida de Driony")}`} className="lp-btn lp-btn--ghost">
            Hablar con nosotros <Arrow />
          </a>
        </div>
      </div>
    </article>
  );
}

function PlanCard({ plan, period, highlight }: { plan: PlanDef; period: BillingPeriodKey; highlight: boolean }) {
  const free = plan.priceUsd === 0;
  // El plan de la prueba se empieza igual que el gratis: creando la cuenta.
  const trial = plan.key === TRIAL_PLAN;
  // «Contactos activos al mes» ya no se enseña: es un umbral interno de uso
  // razonable (lo ve la consola), no algo que el cliente compra ni que se corta.
  const LIMITS: PlanLimit[] = ["numbers", "users", "contacts", "deals"];
  return (
    <article className={`lp-plan${highlight ? " lp-plan--cloud lp-petrol" : ""}`} data-plan={plan.key}>
      <div className="lp-plan__tag">{TAG[plan.key] ?? plan.name}</div>
      <h3>{plan.name}</h3>
      <PeriodPrice plan={plan} period={period} />
      <p>{plan.tagline}</p>
      <div className="lp-plan__rows">
        {LIMITS.map((k) => (
          <div className="lp-row" key={k}>
            <span className="lp-row__ic">
              <Check />
            </span>
            {formatPlanLimit(k, plan.limits[k])}
          </div>
        ))}
        {plan.aiTokens !== null && (
          <div className="lp-row" title="Con tu propia clave de IA no hay cupo.">
            <span className="lp-row__ic">
              <Check />
            </span>
            {formatAiIncluded(plan.aiTokens)}
          </div>
        )}
        <div className="lp-row">
          <span className="lp-row__ic">
            <Check />
          </span>
          {formatRetention(plan.mediaRetentionDays)}
        </div>
        {PLAN_FEATURES.map((f) => (
          <div className={`lp-row${plan.features[f] ? "" : " lp-row--off"}`} key={f}>
            <span className="lp-row__ic">{plan.features[f] ? <Check /> : <Minus />}</span>
            {FEATURE_LABELS[f]}
          </div>
        ))}
      </div>
      <div className="lp-plan__cta">
        {free || trial ? (
          <Link href="/register" className={`lp-btn ${highlight ? "lp-btn--primary" : "lp-btn--ghost"}`}>
            {trial ? `Probar ${TRIAL_DAYS} días gratis` : "Empezar gratis"} <Arrow />
          </Link>
        ) : (
          // Pagar de frente: se crea la cuenta y se llega al pago de este plan ya abierto.
          <Link href={buyHref(plan, period)} className={`lp-btn ${highlight ? "lp-btn--primary" : "lp-btn--ghost"}`}>
            Elegir {plan.name} <Arrow />
          </Link>
        )}
        {trial && (
          <Link href={buyHref(plan, period)} className="lp-plan__buy">
            o págalo ya
          </Link>
        )}
        <p className="lp-plan__note">
          {free
            ? `Sin tarjeta. No caduca. Empiezas con ${TRIAL_DAYS} días de ${PLANS[TRIAL_PLAN].name}.`
            : trial
              ? `${TRIAL_DAYS} días gratis al crear tu cuenta. Después lo pagas en línea desde Ajustes › Plan, sin permanencia.`
              : `Creas tu cuenta y lo pagas al momento con Flow, sin permanencia. El periodo pagado empieza cuando terminan tus ${TRIAL_DAYS} días de prueba.`}
        </p>
      </div>
    </article>
  );
}
