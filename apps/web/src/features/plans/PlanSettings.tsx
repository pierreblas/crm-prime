"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AI_PACKS,
  AI_PACK_MONTHS,
  BILLING_PERIODS,
  FEATURE_LABELS,
  PLAN_FEATURES,
  TRIAL_AI_TOKENS,
  formatAiIncluded,
  formatPeriodPrice,
  formatPlanPrice,
  formatRetention,
  formatUsd,
  periodPrice,
  planWithFeature,
  type BillingPeriodKey,
  type BillingStateDto,
  type MyPlanDto,
  type PaidPlanKey,
  type PlanDef,
  formatTokens,
} from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { useMyPlan } from "./usePlan";
import { BillingStatus, PackBuy, PaymentWatch, PaymentsList, PlanCheckout } from "./BillingPanel";
import { useAiStatus } from "@/features/copilot/useAiStatus";

/**
 * Ajustes › Plan: qué plan tiene la empresa, cuánto lleva usado y qué
 * incluye cada uno. Con pasarela de pagos configurada, un administrador elige
 * y paga su plan y sus tokens extra aquí mismo (ver BillingPanel); sin ella,
 * cambiar de plan es escribir al operador, que lo hace desde la consola.
 *
 * Durante la prueba del alta el plan que se ve es el que se prueba (Pro), con
 * los días que quedan; al terminar, un aviso de que sigue en Gratis.
 *
 * Con IA incluida, debajo van los tokens extra (#extra, adonde lleva
 * el medidor de la cabecera): las que tiene y los paquetes que puede pedir.
 */
export function PlanSettings() {
  const { data, isPending, isError, refetch } = useMyPlan();
  // Con clave propia (o la del servidor) la IA no tiene cupo: se enseña lo gastado con ella y
  // la fila de la IA de Driony solo si también gastó algo de ella (audios, imágenes, conocimiento).
  const { data: ai } = useAiStatus();
  const ownKey = ai?.source === "own" || ai?.source === "platform";
  // Cada cuánto se paga: cambia los precios de abajo y va en el correo para que se sepa qué pide.
  const [period, setPeriod] = useState<BillingPeriodKey>("month");
  const pays = BILLING_PERIODS.find((p) => p.key === period)!;
  // Plan elegido para pagar, y el pago que se está esperando (al volver de la pasarela).
  const [choice, setChoice] = useState<PaidPlanKey | null>(null);
  const params = useSearchParams();
  const [watch, setWatch] = useState<{ paymentId: string | null; card: string | null } | null>(null);
  useEffect(() => {
    const pago = params.get("pago");
    const tarjeta = params.get("tarjeta");
    if (!pago && !tarjeta) return;
    setWatch({ paymentId: pago, card: tarjeta });
    const url = new URL(window.location.href);
    url.searchParams.delete("pago");
    url.searchParams.delete("tarjeta");
    window.history.replaceState(null, "", url.pathname + url.search);
  }, [params]);

  // El medidor de la cabecera enlaza a #extra, que no existe hasta que carga el plan.
  useEffect(() => {
    if (data && window.location.hash === "#extra") {
      document.getElementById("extra")?.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  }, [data]);

  if (isPending) {
    return (
      <div className="plan">
        <div className="skeleton" style={{ height: 160, borderRadius: "var(--r-lg)" }} />
        <div className="skeleton" style={{ height: 220, marginTop: 14 }} />
      </div>
    );
  }
  if (isError || !data) {
    return (
      <div className="plan">
        <p style={{ color: "var(--danger)" }}>No se pudo cargar tu plan.</p>
        <button type="button" className="btn btn-ghost" onClick={() => void refetch()}>
          Reintentar
        </button>
      </div>
    );
  }

  if (!data.saas) {
    return (
      <div className="plan">
        <header className="plan-head">
          <h3>Plan</h3>
          <p>
            Instalación propia: no hay planes ni límites. Todo lo que hay en Driony está
            disponible, con tus claves y en tu servidor.
          </p>
        </header>
        {/* Sin cupo, pero sí se ve cuánta IA se gastó este mes con la clave propia. */}
        <div className="plan-usage">
          <Usage label="Tokens de IA con tu clave este mes" used={data.usage.aiOwnTokens} limit={null} format={formatTokens} />
        </div>
        <p className="plan-fairuse">
          Los tokens los pagas a tu proveedor a precio de lista. El detalle, por función y modelo, está en{" "}
          <Link href="/settings?tab=aiUsage">Consumo de IA</Link>.
        </p>
      </div>
    );
  }

  const { plan, usage, plans, trial } = data;
  const trialing = !!trial?.active;
  const billing: BillingStateDto | null = data.billing?.enabled ? data.billing : null;
  const sub = billing?.subscription && billing.subscription.status !== "ended" ? billing.subscription : null;
  const choose = (key: PaidPlanKey, p: BillingPeriodKey = period) => {
    setPeriod(p);
    setChoice(key);
  };
  const subject = encodeURIComponent(
    `${trialing ? `Quiero quedarme con ${plan.name} (estoy en la prueba)` : `Cambio de plan (ahora: ${plan.name})`}${period === "month" ? "" : `, pagando ${pays.label.toLowerCase()} (−${pays.discountPct} %)`}`,
  );

  return (
    <div className="plan">
      <header className="plan-head">
        <h3>Tu plan</h3>
        <p>
          Los límites se aplican al añadir números o usuarios; lo que ya tienes no se
          toca.{" "}
          {billing
            ? "Elige tu plan y págalo aquí: se activa en cuanto se confirma el pago."
            : "Para cambiar de plan, escríbenos y lo activamos el mismo día."}
        </p>
      </header>

      {watch && <PaymentWatch paymentId={watch.paymentId} card={watch.card} onDone={() => setWatch(null)} />}
      {trial && <TrialNotice trial={trial} />}

      <section className="plan-current">
        <div className="plan-current__head">
          <div>
            <span className="plan-current__name">{plan.name}</span>
            <span className="plan-current__price">
              {trialing ? `Prueba gratis hasta el ${longDate(trial!.endsAt)}` : formatPlanPrice(plan)}
            </span>
            <p className="plan-current__tagline">{plan.tagline}</p>
          </div>
          {billing && trialing && !sub && (
            <button type="button" className="btn btn-primary" onClick={() => choose(plan.key as PaidPlanKey)}>
              Quedarme con {plan.name}
            </button>
          )}
          {!billing && data.contactEmail && (
            <a className="btn btn-primary" href={`mailto:${data.contactEmail}?subject=${subject}`}>
              {trialing ? `Quedarme con ${plan.name}` : "Cambiar de plan"}
            </a>
          )}
        </div>
        {billing && (
          <BillingStatus
            billing={billing}
            onPay={() => sub && choose((sub.pendingPlan ?? sub.plan) as PaidPlanKey, (sub.pendingPeriod ?? sub.period) as BillingPeriodKey)}
          />
        )}

        <div className="plan-usage">
          <Usage label="Números de WhatsApp" used={usage.numbers} limit={plan.limits.numbers} />
          <Usage label="Usuarios del equipo" used={usage.users} limit={plan.limits.users} />
          <Usage label="Contactos" used={usage.contacts} limit={plan.limits.contacts} />
          <Usage label="Oportunidades abiertas" used={usage.deals} limit={plan.limits.deals} />
          <Usage label="Contactos activos este mes" used={usage.activeContacts} limit={plan.limits.activeContacts} />
          {plan.aiTokens !== null && (!ownKey || usage.aiTokens > 0) && (
            <Usage label="Tokens de IA de Driony este mes" used={usage.aiTokens} limit={plan.aiTokens} format={formatTokens} />
          )}
          {(ownKey || plan.aiTokens === null) && (
            <Usage label="Tokens de IA con tu clave este mes" used={usage.aiOwnTokens} limit={null} format={formatTokens} />
          )}
        </div>
        <p className="plan-fairuse">
          Contactos, oportunidades y contactos activos son de <strong>uso razonable</strong>: quien te escribe por
          WhatsApp entra siempre; al tope se frena crear o importar a mano. Si superas los activos del mes de forma
          sostenida, te propondremos el plan que te corresponde. {formatRetention(plan.mediaRetentionDays)}.
          {plan.aiTokens !== null && !ownKey && (
            <>
              {" "}
              La IA incluida se mide en tokens, entrada y salida por igual, y de ahí sale todo lo que hace la IA:
              al gastarlos, el agente termina las conversaciones que ya atendía y los chats nuevos pasan a tu
              equipo hasta el día 1. Con tu propia clave de IA no hay cupo.
            </>
          )}
          {ownKey && (
            <>
              {" "}
              Usas tu propia clave de IA: los tokens los pagas a tu proveedor a precio de lista y no hay cupo. El
              detalle, por función y modelo, está en Ajustes › Consumo de IA.
            </>
          )}
        </p>

        <ul className="plan-features">
          {PLAN_FEATURES.map((f) => (
            <li key={f} className={plan.features[f] ? "is-on" : "is-off"}>
              <NavIcon name={plan.features[f] ? "check" : "lock"} size={14} />
              {FEATURE_LABELS[f]}
            </li>
          ))}
        </ul>
      </section>

      {plan.aiTokens !== null && !ownKey && (
        <AiExtra packs={data.aiPacks} contactEmail={data.contactEmail} billing={billing} onPending={(id) => setWatch({ paymentId: id, card: null })} />
      )}

      <section>
        <div className="plan-all__head">
          <h4 className="plan-all__title">Todos los planes</h4>
          <div className="seg seg-sm" role="group" aria-label="Cada cuánto pagar" data-plan-period={period}>
            {BILLING_PERIODS.map((p) => (
              <button key={p.key} type="button" aria-pressed={period === p.key} className={period === p.key ? "is-active" : ""} onClick={() => setPeriod(p.key)} data-period={p.key}>
                {p.label}
                {p.discountPct > 0 ? ` · −${p.discountPct} %` : ""}
              </button>
            ))}
          </div>
        </div>
        {period !== "month" && (
          <p className="plan-fairuse" style={{ marginBottom: 12 }}>
            {billing
              ? "Se paga por adelantado. Con tarjeta se renueva sola; con pago único te avisamos antes de vencer. Si cancelas, tu plan sigue hasta el final de lo pagado y esa parte no se devuelve."
              : <>Se paga por adelantado y no se renueva solo. Si cancelas antes, tu plan sigue hasta el final de lo pagado y esa parte no se devuelve. Para pedirlo, usa «{trialing ? `Quedarme con ${plan.name}` : "Cambiar de plan"}»: el correo ya dice que pagas {pays.label.toLowerCase()}.</>}
          </p>
        )}
        <div className="plan-grid">
          {plans.map((p) => {
            const isSub = !!sub && sub.plan === p.key && sub.period === period;
            const canChoose = !!billing && p.priceUsd !== null && p.priceUsd > 0 && !(isSub && sub!.status === "active" && !sub!.pendingPlan && !sub!.pendingPeriod);
            return (
              <PlanCard
                key={p.key}
                plan={p}
                period={period}
                current={p.key === plan.key}
                trialing={trialing}
                onChoose={canChoose ? () => choose(p.key as PaidPlanKey) : undefined}
                chosen={choice === p.key}
              />
            );
          })}
        </div>
        {billing && choice && (
          <PlanCheckout
            billing={billing}
            plan={choice}
            period={period}
            onClose={() => setChoice(null)}
            onPending={(id) => setWatch({ paymentId: id, card: null })}
          />
        )}
        {billing && data.contactEmail && (
          <p className="plan-fairuse plan-direct">
            ¿Prefieres pagar por transferencia directa o necesitas factura?{" "}
            <a href={`mailto:${data.contactEmail}?subject=${subject}`}>Escríbenos</a>.
          </p>
        )}
      </section>

      {billing && <PaymentsList payments={billing.payments} />}
    </div>
  );
}

/** "14 de noviembre". */
function longDate(iso: string): string {
  return new Date(iso).toLocaleDateString("es", { day: "numeric", month: "long" });
}

/** El aviso ya terminado se enseña dos semanas; después la prueba es historia. */
const ENDED_NOTICE_MS = 14 * 86_400_000;

function TrialNotice({ trial }: { trial: NonNullable<MyPlanDto["trial"]> }) {
  if (trial.active) {
    const left = trial.daysLeft === 1 ? "es tu último día" : `te quedan ${trial.daysLeft} días`;
    return (
      <section className={`plan-trial${trial.daysLeft <= 3 ? " is-ending" : ""}`} role="status">
        <span className="plan-trial__icon" aria-hidden="true">
          <NavIcon name="sparkles" size={18} />
        </span>
        <div className="plan-trial__text">
          <strong>
            Estás probando {trial.planName}: {left}
          </strong>
          <span>
            Tienes todo {trial.planName} hasta el {longDate(trial.endsAt)}, con{" "}
            {formatTokens(TRIAL_AI_TOKENS)} de tokens de IA para probar el agente. Al terminar
            sigues en Gratis sin perder nada: tus chats, contactos y agentes se quedan como están.
          </span>
        </div>
      </section>
    );
  }
  if (Date.now() - new Date(trial.endsAt).getTime() > ENDED_NOTICE_MS) return null;
  return (
    <section className="plan-trial is-ended" role="status">
      <span className="plan-trial__icon" aria-hidden="true">
        <NavIcon name="check" size={18} />
      </span>
      <div className="plan-trial__text">
        <strong>
          Tu prueba de {trial.planName} terminó el {longDate(trial.endsAt)}
        </strong>
        <span>
          Sigues en Gratis y no se borró nada. Lo que ya tenías por encima de los límites se queda; lo que se frena es
          añadir más. La coexistencia vuelve desde {planWithFeature("coexistence")?.name}; difusiones y API, con{" "}
          {planWithFeature("broadcasts")?.name}.
        </span>
      </div>
    </section>
  );
}

/**
 * Tokens extra: para el mes que se queda corto, sin cambiar de plan.
 * Sin cobro en línea todavía: se piden por correo y el operador las añade
 * desde la consola al recibir el pago.
 */
function AiExtra({
  packs,
  contactEmail,
  billing,
  onPending,
}: {
  packs: MyPlanDto["aiPacks"];
  contactEmail: string | null;
  billing: BillingStateDto | null;
  onPending: (paymentId: string) => void;
}) {
  const left = packs.reduce((n, p) => n + Math.max(0, p.tokens - p.used), 0);
  return (
    <section className="plan-extra" id="extra" data-ai-extra>
      <h4 className="plan-all__title">Tokens de IA extra</h4>
      <p className="plan-extra__lede">
        Para el mes que se te queda corto, sin cambiar de plan. Se pagan una vez, valen {AI_PACK_MONTHS} meses y se
        gastan solo cuando se acaba el cupo de tu plan, el que vence antes primero. Con{" "}
        <Link href="/settings?tab=ai">tu propia clave de IA</Link> no hay cupo.
      </p>

      {packs.length > 0 && (
        <ul className="plan-extra__mine" aria-label="Tus tokens extra">
          {packs.map((p) => {
            const rest = Math.max(0, p.tokens - p.used);
            return (
              <li key={p.id} className={rest === 0 ? "is-spent" : ""}>
                <NavIcon name="sparkles" size={13} />
                <span>
                  <strong>{formatTokens(rest)}</strong> de {formatTokens(p.tokens)} tokens
                </span>
                <span className="plan-extra__when">{rest === 0 ? "Gastado" : `Vence el ${longDate(p.expiresAt)}`}</span>
              </li>
            );
          })}
        </ul>
      )}
      {packs.length > 0 && left === 0 && (
        <p className="plan-fairuse">Gastaste todos tus tokens extra: los chats nuevos pasan a tu equipo al acabarse el cupo.</p>
      )}

      <div className="plan-extra__offers">
        {AI_PACKS.map((o) => {
          const subject = encodeURIComponent(`Tokens extra: ${formatTokens(o.tokens)} (USD ${o.priceUsd})`);
          return (
            <div className="plan-extra__offer" key={o.key}>
              <span className="plan-extra__n">+{formatTokens(o.tokens)}</span>
              <span className="plan-extra__what">
                tokens de IA
                <small>
                  USD {o.priceUsd}, una vez · USD {((o.priceUsd / o.tokens) * 1_000_000).toLocaleString("es", { maximumFractionDigits: 2 })} por millón
                </small>
              </span>
              {billing ? (
                <PackBuy billing={billing} pack={o.key} onPending={onPending} />
              ) : (
                contactEmail && (
                  <a className="btn btn-ghost btn-sm" href={`mailto:${contactEmail}?subject=${subject}`}>
                    Pedir
                  </a>
                )
              )}
            </div>
          );
        })}
      </div>
      <p className="plan-fairuse">
        {billing
          ? "Aparecen aquí y en el medidor de la cabecera en cuanto se confirma el pago."
          : "Todavía no hay pago en línea: pídelas y te enviamos cómo pagar. Las activamos el mismo día y aparecen aquí y en el medidor de la cabecera."}
      </p>
    </section>
  );
}

function Usage({ label, used, limit, format = String }: { label: string; used: number; limit: number | null; format?: (n: number) => string }) {
  const pct = limit ? Math.min(1, used / limit) : 0;
  return (
    <div className="plan-usage__row">
      <span className="plan-usage__label">{label}</span>
      <span className="plan-usage__num">
        {format(used)}
        {limit !== null ? ` / ${format(limit)}` : " · sin límite"}
      </span>
      {limit !== null && (
        <span className="plan-usage__bar" aria-hidden="true">
          <span className={pct >= 1 ? "is-full" : ""} style={{ transform: `scaleX(${pct})` }} />
        </span>
      )}
    </div>
  );
}

function PlanCard({
  plan,
  period,
  current,
  trialing,
  onChoose,
  chosen = false,
}: {
  plan: PlanDef;
  period: BillingPeriodKey;
  current: boolean;
  trialing: boolean;
  onChoose?: () => void;
  chosen?: boolean;
}) {
  const price = periodPrice(plan, period);
  const lim = (n: number | null, one: string, many: string) =>
    n === null ? `${many} sin límite` : `${n} ${n === 1 ? one : many}`;
  return (
    <article className={`plan-card${current ? " is-current" : ""}${chosen ? " is-chosen" : ""}`}>
      <div className="plan-card__head">
        <span className="plan-card__name">{plan.name}</span>
        {current && <span className="plan-card__badge">{trialing ? "En prueba" : "Tu plan"}</span>}
      </div>
      <span className="plan-card__price">{formatPeriodPrice(plan, period)}</span>
      {price && price.saved > 0 && <span className="plan-card__offer">Ahorras {formatUsd(price.saved)}: unos {formatUsd(price.perMonth)} al mes</span>}
      <p className="plan-card__tagline">{plan.tagline}</p>
      <ul className="plan-card__rows">
        <li>
          <NavIcon name="whatsapp" size={13} />
          {lim(plan.limits.numbers, "número de WhatsApp", "números de WhatsApp")}
        </li>
        <li>
          <NavIcon name="user" size={13} />
          {lim(plan.limits.users, "usuario", "usuarios")}
        </li>
        <li>
          <NavIcon name="user" size={13} />
          {lim(plan.limits.contacts, "contacto", "contactos")}
        </li>
        <li>
          <NavIcon name="pipeline" size={13} />
          {lim(plan.limits.deals, "oportunidad abierta", "oportunidades abiertas")}
        </li>
        <li>
          <NavIcon name="message" size={13} />
          {lim(plan.limits.activeContacts, "contacto activo al mes", "contactos activos al mes")}
        </li>
        {plan.aiTokens !== null && (
          <li>
            <NavIcon name="sparkles" size={13} />
            {formatAiIncluded(plan.aiTokens)}
          </li>
        )}
        <li>
          <NavIcon name="paperclip" size={13} />
          {formatRetention(plan.mediaRetentionDays)}
        </li>
        {PLAN_FEATURES.map((f) => (
          <li key={f} className={plan.features[f] ? "" : "is-off"}>
            <NavIcon name={plan.features[f] ? "check" : "minus"} size={13} />
            {FEATURE_LABELS[f]}
          </li>
        ))}
      </ul>
      {onChoose && (
        <button type="button" className={`btn ${chosen ? "btn-primary" : "btn-ghost"} btn-sm plan-card__choose`} onClick={onChoose} aria-pressed={chosen}>
          {current && !trialing ? "Renovar o cambiar" : current && trialing ? `Quedarme con ${plan.name}` : `Elegir ${plan.name}`}
        </button>
      )}
    </article>
  );
}
