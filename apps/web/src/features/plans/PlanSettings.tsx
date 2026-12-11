"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AI_PACKS,
  AI_PACK_MONTHS,
  BILLING_PERIOD_KEYS,
  BILLING_PERIODS,
  PAID_PLAN_KEYS,
  FEATURE_LABELS,
  PLAN_FEATURES,
  TRIAL_AI_TOKENS,
  formatAiIncluded,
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
  renewalWindow,
  retentionLabel,
} from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { useMyPlan } from "./usePlan";
import { BillingStatus, PackBuy, PaymentWatch, PaymentsList, PlanCheckout } from "./BillingPanel";
import { ReferralJump, ReferralPanel } from "./ReferralPanel";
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

  // Un plan elegido en /precios (?elegir=pro&periodo=year, tras el alta): se abre su pago una vez cargado el plan.
  const pickedFromPricing = useRef(false);
  useEffect(() => {
    const want = params.get("elegir");
    if (!data || !want || pickedFromPricing.current) return;
    pickedFromPricing.current = true;
    const p = params.get("periodo");
    if (data.billing?.enabled && (PAID_PLAN_KEYS as readonly string[]).includes(want)) {
      if (p && (BILLING_PERIOD_KEYS as readonly string[]).includes(p)) setPeriod(p as BillingPeriodKey);
      setChoice(want as PaidPlanKey);
    }
    const url = new URL(window.location.href);
    url.searchParams.delete("elegir");
    url.searchParams.delete("periodo");
    window.history.replaceState(null, "", url.pathname + url.search);
  }, [data, params]);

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
  // Sin tarjeta, en la última semana la renovación ya se puede pagar: el plan actual vuelve a tener botón.
  const renewalOpen =
    !!sub && !!billing && renewalWindow({ ...sub, periodEnd: new Date(sub.periodEnd), hasCard: !!billing.card, now: new Date() }) !== "none";
  /** El botón de un plan: se elige si se paga y no es justo el que ya está pagado así (salvo para renovarlo). */
  const chooseFor = (p: PlanDef): (() => void) | undefined => {
    const isSub = !!sub && sub.plan === p.key && sub.period === period;
    const settled = isSub && sub!.status === "active" && !sub!.pendingPlan && !sub!.pendingPeriod && !renewalOpen;
    return billing && p.priceUsd !== null && p.priceUsd > 0 && !settled ? () => choose(p.key as PaidPlanKey) : undefined;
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
      {trial && <TrialNotice trial={trial} canPay={!!billing} />}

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
        {billing && <ReferralJump />}

        <h4 className="sr-only">Lo que llevas usado</h4>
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

        <div className="plan-current__foot">
          <ul className="plan-features" aria-label={`Qué incluye ${plan.name}`}>
            {PLAN_FEATURES.map((f) => (
              <li key={f} className={plan.features[f] ? "is-on" : "is-off"}>
                <NavIcon name={plan.features[f] ? "check" : "lock"} size={14} />
                {FEATURE_LABELS[f]}
                <span className="sr-only">{plan.features[f] ? ": incluido" : ": no incluido"}</span>
              </li>
            ))}
          </ul>
          {/* La letra pequeña de los límites, a mano pero plegada: no compite con el uso. */}
          <details className="plan-rules">
            <summary>
              Cómo se cuentan los límites
              <NavIcon name="chevron-down" size={14} />
            </summary>
            <p>
              Contactos, oportunidades y contactos activos son de <strong>uso razonable</strong>: quien te escribe por
              WhatsApp entra siempre; al tope se frena crear o importar a mano. Si superas los activos del mes de forma
              sostenida, te propondremos el plan que te corresponde. {formatRetention(plan.mediaRetentionDays)}.
            </p>
            {plan.aiTokens !== null && !ownKey && (
              <p>
                La IA incluida se mide en tokens, entrada y salida por igual, y de ahí sale todo lo que hace la IA: al
                gastarlos, el agente termina las conversaciones que ya atendía y los chats nuevos pasan a tu equipo hasta
                el día 1. Con tu propia clave de IA no hay cupo.
              </p>
            )}
            {ownKey && (
              <p>
                Usas tu propia clave de IA: los tokens los pagas a tu proveedor a precio de lista y no hay cupo. El
                detalle, por función y modelo, está en <Link href="/settings?tab=aiUsage">Consumo de IA</Link>.
              </p>
            )}
          </details>
        </div>
      </section>

      <section id="planes" className="plan-all" aria-labelledby="plan-all-title">
        <div className="plan-all__head">
          <h4 className="plan-all__title" id="plan-all-title">
            {billing ? "Elige tu plan" : "Todos los planes"}
          </h4>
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
        {/* Ancho: una tabla para comparar fila a fila. Angosto (celular): una tarjeta por plan. */}
        <PlanCompare plans={plans} period={period} currentKey={plan.key} trialing={trialing} chosen={choice} chooseFor={chooseFor} />
        <div className="plan-grid">
          {plans.map((p) => {
            const onChoose = chooseFor(p);
            return (
              <PlanCard key={p.key} plan={p} period={period} current={p.key === plan.key} trialing={trialing} onChoose={onChoose} chosen={choice === p.key} />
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
            trialEndsAt={trialing && !sub ? trial!.endsAt : null}
          />
        )}
        {data.contactEmail && plan.key !== "custom" && (
          <p className="plan-fairuse plan-direct">
            ¿Necesitas más de lo que trae {plans.at(-1)?.name ?? "el plan más grande"}? Armamos un plan a medida:{" "}
            <a href={`mailto:${data.contactEmail}?subject=${encodeURIComponent("Plan a medida")}`}>escríbenos</a>.
          </p>
        )}
        {billing && data.contactEmail && (
          <p className="plan-fairuse plan-direct">
            ¿Prefieres pagar por transferencia directa o necesitas factura?{" "}
            <a href={`mailto:${data.contactEmail}?subject=${subject}`}>Escríbenos</a>.
          </p>
        )}
      </section>

      {plan.aiTokens !== null && !ownKey && (
        <AiExtra packs={data.aiPacks} contactEmail={data.contactEmail} billing={billing} onPending={(id) => setWatch({ paymentId: id, card: null })} />
      )}

      {billing && <PaymentsList payments={billing.payments} contactEmail={data.contactEmail} />}

      {billing && <ReferralPanel />}
    </div>
  );
}

/** "14 de noviembre". */
function longDate(iso: string): string {
  return new Date(iso).toLocaleDateString("es", { day: "numeric", month: "long" });
}

/** El aviso ya terminado se enseña dos semanas; después la prueba es historia. */
const ENDED_NOTICE_MS = 14 * 86_400_000;

function TrialNotice({ trial, canPay }: { trial: NonNullable<MyPlanDto["trial"]>; canPay: boolean }) {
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
            {canPay && " Si eliges tu plan antes, el periodo pagado empieza cuando termina la prueba: no pierdes días."}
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

/**
 * Una medida del uso. La barra va en aguamarina y en ámbar desde el 80 %, como
 * el anillo del consumo de IA; al tope lo dice también en palabras.
 */
function Usage({ label, used, limit, format = limitValue }: { label: string; used: number; limit: number | null; format?: (n: number) => string }) {
  const pct = limit ? Math.min(1, used / limit) : 0;
  const level = limit === null ? "none" : used >= limit ? "full" : pct >= 0.8 ? "near" : "ok";
  return (
    <div className="plan-usage__row" data-level={level}>
      <span className="plan-usage__label">{label}</span>
      <span className="plan-usage__num">
        {format(used)}
        <span className="plan-usage__of">{limit !== null ? ` / ${format(limit)}` : " · sin límite"}</span>
      </span>
      {limit !== null && (
        <span className="plan-usage__bar" aria-hidden="true">
          <span style={{ transform: `scaleX(${pct})` }} />
        </span>
      )}
      {level === "full" && <span className="plan-usage__flag">Al tope</span>}
    </div>
  );
}

/** El precio en tres partes, «USD» · «49» · «/mes», para el importe grande y lo demás chico; «Sin costo» va solo. */
function PlanPrice({ plan, period }: { plan: PlanDef; period: BillingPeriodKey }) {
  const price = periodPrice(plan, period);
  if (!price) {
    return (
      <span className="plan-compare__price">
        <strong>{formatPlanPrice(plan)}</strong>
      </span>
    );
  }
  const unit = period === "month" ? "/mes" : period === "half" ? "cada 6 meses" : "al año";
  return (
    <span className="plan-compare__price">
      <small>USD</small>
      <strong>{formatUsd(price.total).replace(/^USD /, "")}</strong>
      <small>{unit}</small>
    </span>
  );
}

/** «1», «2.000» o «Sin límite». */
function limitValue(n: number | null): string {
  // Con punto de miles también en las de cuatro cifras, que `es` deja juntas (como formatUsd).
  return n === null ? "Sin límite" : String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

const COMPARE_ROWS: { label: string; value: (p: PlanDef) => string }[] = [
  { label: "Números de WhatsApp", value: (p) => limitValue(p.limits.numbers) },
  { label: "Usuarios", value: (p) => limitValue(p.limits.users) },
  { label: "Contactos", value: (p) => limitValue(p.limits.contacts) },
  { label: "Oportunidades abiertas", value: (p) => limitValue(p.limits.deals) },
  { label: "Contactos activos al mes", value: (p) => limitValue(p.limits.activeContacts) },
  { label: "Tokens de IA al mes", value: (p) => (p.aiTokens === null ? "Con tu clave" : formatTokens(p.aiTokens)) },
  { label: "Adjuntos guardados", value: (p) => retentionLabel(p.mediaRetentionDays) },
];

/**
 * Los planes lado a lado: una columna por plan y una fila por límite o
 * función, para comparar sin leer cuatro listas. El botón va arriba, junto
 * al precio; la columna del plan actual va teñida y la elegida, con el lavado
 * de selección.
 */
function PlanCompare({
  plans,
  period,
  currentKey,
  trialing,
  chosen,
  chooseFor,
}: {
  plans: PlanDef[];
  period: BillingPeriodKey;
  currentKey: string;
  trialing: boolean;
  chosen: PaidPlanKey | null;
  chooseFor: (p: PlanDef) => (() => void) | undefined;
}) {
  const col = (p: PlanDef) => `${p.key === currentKey ? " is-current" : ""}${chosen === p.key ? " is-chosen" : ""}`;
  return (
    <div className="plan-compare">
      <table>
        <caption className="sr-only">Comparación de planes</caption>
        <thead>
          <tr>
            <td />
            {plans.map((p) => {
              const price = periodPrice(p, period);
              return (
                <th key={p.key} scope="col" className={`plan-compare__plan${col(p)}`}>
                  <span className="plan-compare__name">
                    {p.name}
                    {p.key === currentKey && <span className="plan-card__badge">{trialing ? "En prueba" : "Tu plan"}</span>}
                  </span>
                  <PlanPrice plan={p} period={period} />
                  {price && price.saved > 0 && <span className="plan-card__offer">Ahorras {formatUsd(price.saved)}</span>}
                </th>
              );
            })}
          </tr>
          <tr className="plan-compare__actions">
            <td />
            {plans.map((p) => {
              const onChoose = chooseFor(p);
              const current = p.key === currentKey;
              return (
                <td key={p.key} className={col(p)}>
                  {onChoose && (
                    <button type="button" className={`btn ${chosen === p.key ? "btn-primary" : "btn-ghost"} btn-sm`} onClick={onChoose} aria-pressed={chosen === p.key}>
                      {current && !trialing ? "Renovar o cambiar" : current && trialing ? "Quedarme" : "Elegir"}
                      <span className="sr-only"> {p.name}</span>
                    </button>
                  )}
                </td>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {COMPARE_ROWS.map((r) => (
            <tr key={r.label}>
              <th scope="row">{r.label}</th>
              {plans.map((p) => (
                <td key={p.key} className={col(p)}>
                  {r.value(p)}
                </td>
              ))}
            </tr>
          ))}
          {PLAN_FEATURES.map((f) => (
            <tr key={f}>
              <th scope="row">{FEATURE_LABELS[f]}</th>
              {plans.map((p) => (
                <td key={p.key} className={`plan-compare__has${p.features[f] ? " is-on" : ""}${col(p)}`}>
                  <NavIcon name={p.features[f] ? "check" : "minus"} size={15} />
                  <span className="sr-only">{p.features[f] ? "Incluido" : "No incluido"}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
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
    n === null ? `${many[0]!.toUpperCase()}${many.slice(1)} sin límite` : `${limitValue(n)} ${n === 1 ? one : many}`;
  return (
    <article className={`plan-card${current ? " is-current" : ""}${chosen ? " is-chosen" : ""}`}>
      <div className="plan-card__head">
        <span className="plan-card__name">{plan.name}</span>
        {current && <span className="plan-card__badge">{trialing ? "En prueba" : "Tu plan"}</span>}
      </div>
      <PlanPrice plan={plan} period={period} />
      {price && price.saved > 0 && <span className="plan-card__offer">Ahorras {formatUsd(price.saved)}: unos {formatUsd(price.perMonth)} al mes</span>}
      <p className="plan-card__tagline">{plan.tagline}</p>
      {onChoose && (
        <button type="button" className={`btn ${chosen ? "btn-primary" : "btn-ghost"} btn-sm plan-card__choose`} onClick={onChoose} aria-pressed={chosen}>
          {current && !trialing ? "Renovar o cambiar" : current && trialing ? `Quedarme con ${plan.name}` : `Elegir ${plan.name}`}
        </button>
      )}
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
    </article>
  );
}
