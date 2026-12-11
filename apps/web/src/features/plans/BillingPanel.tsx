"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BILLING_GRACE_DAYS,
  PLANS,
  asSentence,
  formatCents,
  periodPrice,
  renewalWindow,
  type AiPackKey,
  type BillingPaymentDto,
  type BillingPeriodKey,
  type BillingStateDto,
  type CheckoutResultDto,
  type PaidPlanKey,
  type PlanKey,
  type StartCheckoutInput,
} from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { fetchBillingPayment, fetchBillingQuote, removeBillingCard, setBillingRenewal, startBillingCheckout, startCardRegistration } from "@/lib/bff";
import { confirmDialog } from "@/lib/confirm";
import { toast } from "@/lib/toast";
import { REFERRALS_KEY } from "./ReferralPanel";
import { MY_PLAN_KEY, useMyPlan } from "./usePlan";

/**
 * El cobro en línea en Ajustes › Plan (solo administradores y con pasarela):
 * el estado de la suscripción, elegir y pagar un plan, comprar tokens extra,
 * la tarjeta guardada y los pagos. El plan se activa cuando la pasarela
 * confirma el pago, no al volver de ella: por eso, al volver, se espera.
 */

const PERIOD_WORDS: Record<BillingPeriodKey, string> = { month: "1 mes", half: "6 meses", year: "1 año" };
const STATUS_WORDS: Record<BillingPaymentDto["status"], string> = {
  pending: "Por confirmar",
  paid: "Pagado",
  failed: "No se pudo",
  canceled: "Anulado",
  expired: "Sin terminar",
};

function longDate(iso: string): string {
  return new Date(iso).toLocaleDateString("es", { day: "numeric", month: "long" });
}

/** Lo que hace la pantalla con la respuesta de un pago. */
function useCheckout(onPending: (paymentId: string) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: StartCheckoutInput) => startBillingCheckout(input),
    onSuccess: (r: CheckoutResultDto) => {
      if (r.status === "redirect") {
        window.location.assign(r.url);
        return;
      }
      if (r.status === "paid") toast.success(r.message ?? "Pago recibido: ya está activo.");
      else if (r.status === "scheduled") toast.success(r.message ?? "Listo.");
      else if (r.status === "failed") toast.error(`No se pudo cobrar.${r.message ? ` ${asSentence(r.message)}` : ""}`);
      else if (r.paymentId) onPending(r.paymentId);
      void queryClient.invalidateQueries({ queryKey: MY_PLAN_KEY });
      void queryClient.invalidateQueries({ queryKey: ["ai-status"] });
      // Un pago puede usar saldo de referidos: el bloque «Recomienda Driony» se pone al día.
      void queryClient.invalidateQueries({ queryKey: REFERRALS_KEY });
    },
    onError: (e) => {
      toast.error((e as Error).message);
      // Si el importe cambió desde que se mostró, la cifra y el saldo se piden de nuevo.
      void queryClient.invalidateQueries({ queryKey: ["billing-quote"] });
      void queryClient.invalidateQueries({ queryKey: MY_PLAN_KEY });
      void queryClient.invalidateQueries({ queryKey: REFERRALS_KEY });
    },
  });
}

// ── Estado de la suscripción ────────────────────────────────

/** En la tarjeta del plan actual: hasta cuándo está pagado, cómo se renueva y la tarjeta. */
export function BillingStatus({ billing, onPay }: { billing: BillingStateDto; onPay: () => void }) {
  const queryClient = useQueryClient();
  const sub = billing.subscription;
  const live = sub && sub.status !== "ended";
  const refresh = () => void queryClient.invalidateQueries({ queryKey: MY_PLAN_KEY });

  const card = useMutation({
    mutationFn: startCardRegistration,
    onSuccess: (r) => window.location.assign(r.url),
    onError: (e) => toast.error((e as Error).message),
  });
  const removeCard = useMutation({
    mutationFn: removeBillingCard,
    onSuccess: () => {
      toast.success("Tarjeta quitada: la próxima vez te avisamos para pagar.");
      refresh();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const renewal = useMutation({
    mutationFn: (on: boolean) => setBillingRenewal(on),
    onSuccess: (_r, on) => {
      toast.success(on ? "Renovación reactivada." : "Renovación cancelada: tu plan sigue hasta el final de lo pagado.");
      refresh();
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const nextPlan = sub ? PLANS[(sub.pendingPlan ?? sub.plan) as PlanKey] : null;
  const nextPeriod = sub ? ((sub.pendingPeriod ?? sub.period) as BillingPeriodKey) : "month";
  const nextAmount = nextPlan ? periodPrice(nextPlan, nextPeriod) : null;
  const listTotal = nextAmount ? formatCents(nextAmount.total * 100, billing.currency) : "";
  // Con saldo de referidos, lo que se cobra de verdad en la renovación (0: la cubre el saldo).
  const usesCredit = !!sub && !!nextAmount && sub.nextChargeCents < nextAmount.total * 100;
  const covered = usesCredit && sub.nextChargeCents === 0;
  const nextTotal = sub && usesCredit ? formatCents(sub.nextChargeCents, billing.currency) : listTotal;
  const creditNote = usesCredit ? ` (${listTotal} menos tu saldo de referidos)` : "";
  // Sin tarjeta, en la última semana: la renovación ya se puede pagar (es a lo que lleva el correo «Toca pagar»).
  // Si el saldo la cubre entera se renueva sola: no hay nada que pagar.
  const due = sub && !covered ? renewalWindow({ ...sub, periodEnd: new Date(sub.periodEnd), hasCard: !!billing.card, now: new Date() }) : "none";

  // Sin plan pagado ni tarjeta no hay nada que contar ni que gestionar: la tarjeta se pide al pagar.
  if (!live && !billing.card) return null;

  return (
    <div className="plan-billing" data-billing-status={sub?.status ?? "none"}>
      {sub?.status === "past_due" && (
        <div className="plan-billing__due" role="alert">
          <NavIcon name="alert" size={15} />
          <span>
            <strong>Tu plan está pendiente de pago.</strong> {sub.lastFailure ? `${asSentence(sub.lastFailure)} ` : ""}
            Lo conservas hasta el {sub.graceEndsAt ? longDate(sub.graceEndsAt) : "final de la gracia"}; después pasa a Gratis sin borrar nada.
            {billing.card && sub.nextAttemptAt ? ` Volveremos a intentar el cobro el ${longDate(sub.nextAttemptAt)}.` : ""}
          </span>
          <button type="button" className="btn btn-primary btn-sm" onClick={onPay}>
            Pagar ahora
          </button>
        </div>
      )}

      {live && sub.status === "active" && due === "none" && (
        <p className="plan-billing__line">
          Pagado hasta el <strong>{longDate(sub.periodEnd)}</strong>.{" "}
          {sub.cancelAtPeriodEnd
            ? "Cancelaste la renovación: ese día pasa a Gratis."
            : covered
              ? "Tu saldo de referidos cubre la renovación: ese día se renueva sola, sin cobro."
              : billing.card
                ? `Se renueva sola ese día por ${nextTotal}${creditNote} con ${billing.card.brand} ••${billing.card.last4}.`
                : "No se renueva sola: te avisaremos para pagar antes de esa fecha."}
          {(sub.pendingPlan || sub.pendingPeriod) && !sub.cancelAtPeriodEnd && nextPlan && (
            <> En la renovación pasas a {nextPlan.name}, {PERIOD_WORDS[nextPeriod]}.</>
          )}
        </p>
      )}
      {live && due !== "none" && (
        <div className={`plan-billing__renew${due === "soon" ? " is-soon" : ""}`} role="status">
          <NavIcon name="clock" size={15} />
          <span>
            <strong>Tu plan vence el {longDate(sub.periodEnd)}.</strong> Paga la renovación ({nextTotal}
            {usesCredit ? ", ya descontado tu saldo" : ""}
            {nextPlan && (sub.pendingPlan || sub.pendingPeriod) ? `, ${nextPlan.name}, ${PERIOD_WORDS[nextPeriod]}` : ""}) para seguir
            sin cortes: el nuevo periodo empieza ese día, aunque pagues antes.
          </span>
          <button type="button" className="btn btn-primary btn-sm" onClick={onPay}>
            Pagar renovación
          </button>
        </div>
      )}
      {!live && billing.card && (
        <p className="plan-billing__line">
          Tarjeta guardada: {billing.card.brand} ••{billing.card.last4}.
        </p>
      )}

      <div className="plan-billing__actions">
        <button type="button" className="btn btn-ghost btn-sm" disabled={card.isPending} onClick={() => card.mutate()}>
          <NavIcon name="card" size={14} />
          {billing.card ? "Cambiar tarjeta" : "Guardar una tarjeta"}
        </button>
        {billing.card && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={removeCard.isPending}
            onClick={() =>
              void confirmDialog({
                title: "¿Quitar la tarjeta?",
                message: "Tu plan dejará de renovarse solo: te avisaremos para pagar antes de que venza.",
                confirmLabel: "Quitar tarjeta",
              }).then((ok) => ok && removeCard.mutate())
            }
          >
            Quitar tarjeta
          </button>
        )}
        {sub?.status === "active" &&
          (sub.cancelAtPeriodEnd ? (
            <button type="button" className="btn btn-ghost btn-sm" disabled={renewal.isPending} onClick={() => renewal.mutate(true)}>
              Reactivar la renovación
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-sm plan-billing__cancel"
              disabled={renewal.isPending}
              onClick={() =>
                void confirmDialog({
                  title: "¿Cancelar la renovación?",
                  message: `Tu plan sigue hasta el ${longDate(sub.periodEnd)} y ese día pasa a Gratis, sin borrar nada. No se devuelve lo pagado.`,
                  confirmLabel: "Cancelar renovación",
                  cancelLabel: "Seguir con mi plan",
                  danger: true,
                }).then((ok) => ok && renewal.mutate(false))
              }
            >
              Cancelar renovación
            </button>
          ))}
      </div>
    </div>
  );
}

// ── Elegir y pagar un plan ──────────────────────────────────

/**
 * Debajo de los planes, al pulsar «Elegir»: qué se cobra y cómo pagarlo.
 * Con una suscripción en marcha, subir de plan cobra la diferencia; bajar o
 * cambiar de periodo se deja para la renovación.
 */
export function PlanCheckout({
  billing,
  plan,
  period,
  onClose,
  onPending,
  trialEndsAt = null,
}: {
  billing: BillingStateDto;
  plan: PaidPlanKey;
  period: BillingPeriodKey;
  onClose: () => void;
  onPending: (paymentId: string) => void;
  /** La prueba del alta sigue corriendo: el primer periodo pagado empieza cuando termina. */
  trialEndsAt?: string | null;
}) {
  const sub = billing.subscription;
  const live = sub && sub.status !== "ended" ? sub : null;
  const [method, setMethod] = useState<"card" | "link">(billing.card ? "card" : "link");
  const checkout = useCheckout(onPending);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    // En llaves: scrollIntoView devuelve una promesa en Chrome reciente, y un
    // efecto que devuelve algo que no es una función rompe la página.
    ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [plan, period]);

  // La cifra antes de cobrar: precio, saldo de referidos y lo que queda por pagar.
  const quote = useQuery({
    queryKey: ["billing-quote", plan, period, method, billing.creditCents, billing.subscription?.status ?? "none", billing.subscription?.plan ?? "", billing.subscription?.periodEnd ?? ""],
    queryFn: () => fetchBillingQuote({ kind: "plan", plan, period, method }),
    retry: false,
    staleTime: 0,
  });
  const q = quote.data?.action === "pay" ? quote.data : null;
  const free = !!q && q.creditCents > 0 && q.chargeCents === 0;

  const def = PLANS[plan];
  const price = periodPrice(def, period);
  const listTotal = price ? formatCents(price.total * 100, billing.currency) : "";
  // Con saldo, «pagas» es lo que queda por cobrar; sin saldo, el precio de siempre.
  const total = q && q.creditCents > 0 && q.priceCents === (price?.total ?? 0) * 100 ? `${formatCents(q.chargeCents, q.currency)} (${listTotal} menos tu saldo)` : listTotal;
  const charge = q ? formatCents(q.chargeCents, q.currency) : null;
  const current = live ? PLANS[live.plan as PlanKey] : null;
  const isRenewal = live && (live.status === "past_due" || (plan === (live.pendingPlan ?? live.plan) && period === (live.pendingPeriod ?? live.period)));
  const isUpgrade = live && !isRenewal && live.status === "active" && period === live.period && (def.priceUsd ?? 0) > (current?.priceUsd ?? 0);
  const atRenewal = live && live.status === "active" && !isRenewal && !isUpgrade;

  let lede: string;
  if (atRenewal) lede = `Sin cobro ahora: el cambio se aplica en tu renovación del ${longDate(live.periodEnd)}, al precio de ${def.name} (${listTotal}).`;
  else if (isUpgrade) lede = `Cambias a ${def.name} ahora mismo y pagas solo la diferencia por lo que queda hasta el ${longDate(live.periodEnd)}. La fecha de renovación no cambia.`;
  else if (isRenewal) lede = `Pagas ${total} por ${def.name}, ${PERIOD_WORDS[period]}: el nuevo periodo empieza el ${longDate(live.periodEnd)}.`;
  else if (trialEndsAt)
    lede = `Pagas ${total} por ${def.name}, ${PERIOD_WORDS[period]}. El plan se activa al confirmarse el pago y no pierdes los días de prueba: el periodo pagado empieza el ${longDate(trialEndsAt)}, cuando termina tu prueba.`;
  else lede = `Pagas ${total} por ${def.name}, ${PERIOD_WORDS[period]}. El plan empieza hoy, en cuanto se confirme el pago.`;

  // El botón dice la cifra que se va a cobrar; mientras llega, lo de siempre.
  const amount = charge ?? (isUpgrade ? "la diferencia" : listTotal);
  const payLabel = atRenewal
    ? "Cambiar en la renovación"
    : free
      ? "Pagar con mi saldo"
      : method === "card" && billing.card
        ? `Pagar ${amount} con ${billing.card.brand} ••${billing.card.last4}`
        : method === "card"
          ? `Guardar tarjeta y pagar${charge ? ` ${charge}` : ""}`
          : `Ir a pagar ${amount}`;

  return (
    <section className="plan-checkout" ref={ref} aria-label={`Pagar ${def.name}`} data-plan-checkout={plan}>
      <div className="plan-checkout__head">
        <h4 className="plan-all__title">
          {def.name} · {PERIOD_WORDS[period]}
        </h4>
        <button type="button" className="icon-btn" aria-label="Cerrar" title="Cerrar" onClick={onClose}>
          <NavIcon name="x" size={15} />
        </button>
      </div>
      <p className="plan-checkout__lede">{lede}</p>

      {!atRenewal && q && (
        <dl className="plan-checkout__sum" data-quote>
          <div>
            <dt>{q.description}</dt>
            <dd>{formatCents(q.priceCents, q.currency)}</dd>
          </div>
          {q.creditCents > 0 && (
            <div className="is-credit">
              <dt>Saldo de referidos</dt>
              <dd>−{formatCents(q.creditCents, q.currency)}</dd>
            </div>
          )}
          <div className="is-total">
            <dt>Pagas</dt>
            <dd>{formatCents(q.chargeCents, q.currency)}</dd>
          </div>
        </dl>
      )}

      {!atRenewal && !free && (
        <fieldset className="plan-checkout__methods">
          <legend>¿Cómo quieres pagar?</legend>
          <label className={method === "card" ? "is-on" : ""}>
            <input type="radio" name="pay-method" checked={method === "card"} onChange={() => setMethod("card")} />
            <span>
              <strong>Con tarjeta</strong>
              <small>{billing.card ? `${billing.card.brand} ••${billing.card.last4}. ` : ""}Se renueva sola al final de cada periodo.</small>
            </span>
          </label>
          <label className={method === "link" ? "is-on" : ""}>
            <input type="radio" name="pay-method" checked={method === "link"} onChange={() => setMethod("link")} />
            <span>
              <strong>Pago único</strong>
              <small>Con tarjeta en la página de Flow, sin guardarla. Te avisamos antes de vencer.</small>
            </span>
          </label>
        </fieldset>
      )}

      <div className="plan-checkout__foot">
        <button
          type="button"
          className="btn btn-primary"
          disabled={checkout.isPending || (!atRenewal && quote.isPending)}
          // Va la cifra que se mostró: si al pedir el pago ya es otra, no se cobra y se avisa.
          onClick={() =>
            checkout.mutate(
              { kind: "plan", plan, period, method, ...(q ? { expectedChargeCents: q.chargeCents } : {}) },
              { onSuccess: (r) => r.status !== "redirect" && r.status !== "failed" && onClose() },
            )
          }
        >
          {checkout.isPending ? "Un momento…" : payLabel}
        </button>
        {!atRenewal &&
          (free ? <small>Tu saldo de referidos cubre este pago: no se cobra nada.</small> : <small>Pago seguro con Flow. Se cobra el precio publicado, sin cargos aparte.</small>)}
      </div>
    </section>
  );
}

// ── Tokens extra ────────────────────────────────────────────

/** El botón de comprar un paquete: con tarjeta guardada, un clic; si no, a la página de pago. */
export function PackBuy({ billing, pack, onPending }: { billing: BillingStateDto; pack: AiPackKey; onPending: (id: string) => void }) {
  const checkout = useCheckout(onPending);
  const blocked = billing.subscription?.status === "past_due";
  return (
    <span className="plan-extra__buy">
      {billing.card ? (
        <button
          type="button"
          className="btn btn-soft btn-sm"
          disabled={checkout.isPending || blocked}
          onClick={() => checkout.mutate({ kind: "pack", pack, method: "card" })}
          title={`Se cobra a ${billing.card.brand} ••${billing.card.last4}`}
        >
          {checkout.isPending ? "Un momento…" : `Comprar con ••${billing.card.last4}`}
        </button>
      ) : null}
      <button
        type="button"
        className={billing.card ? "plan-extra__other" : "btn btn-soft btn-sm"}
        disabled={checkout.isPending || blocked}
        onClick={() => checkout.mutate({ kind: "pack", pack, method: "link" })}
      >
        {billing.card ? "u otro medio" : "Comprar"}
      </button>
    </span>
  );
}

// ── Pagos ───────────────────────────────────────────────────

/**
 * Los pagos de la empresa. La factura no la emite Driony: quien la necesite
 * escribe y se la hacen a mano (por eso el aviso va aquí, donde se busca).
 */
export function PaymentsList({ payments, contactEmail }: { payments: BillingPaymentDto[]; contactEmail: string | null }) {
  if (!payments.length) return null;
  return (
    <section className="plan-payments" aria-label="Tus pagos">
      <h4 className="plan-all__title">Pagos</h4>
      <ul>
        {payments.map((p) => (
          <li key={p.id} className={`is-${p.status}`} data-payment-status={p.status}>
            <span className="plan-payments__date">{new Date(p.paidAt ?? p.createdAt).toLocaleDateString("es", { day: "numeric", month: "short" })}</span>
            <span className="plan-payments__what">
              {p.description}
              {p.failureReason && p.status !== "paid" && <small>{asSentence(p.failureReason)}</small>}
            </span>
            <span className="plan-payments__amount">
              {formatCents(p.amountCents, p.currency)}
              {p.creditCents > 0 && (
                <small>
                  {formatCents(p.listCents, p.currency)} − {formatCents(p.creditCents, p.currency)} de saldo
                </small>
              )}
            </span>
            <span className="plan-payments__status">
              {p.method === "credit" && p.status === "paid" ? "Pagado con saldo" : STATUS_WORDS[p.status]}
              {p.mediaLabel && p.status === "paid" && p.method !== "credit" ? ` · ${p.mediaLabel}` : ""}
            </span>
          </li>
        ))}
      </ul>
      {contactEmail && (
        <p className="plan-fairuse plan-direct">
          ¿Necesitas factura de algún pago?{" "}
          <a href={`mailto:${contactEmail}?subject=${encodeURIComponent("Factura de un pago")}`}>Escríbenos</a> y te la enviamos.
        </p>
      )}
    </section>
  );
}

// ── La vuelta desde la pasarela ─────────────────────────────

/**
 * Al volver de la pasarela (?pago=<id>, ?tarjeta=ok|error): espera a que el
 * pago se confirme (hasta 2 minutos, preguntando cada 3 segundos) y dice cómo
 * quedó. También la usa un cobro a tarjeta que quedó «por confirmar».
 */
export function PaymentWatch({ paymentId, card, onDone }: { paymentId: string | null; card: string | null; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<{ status: BillingPaymentDto["status"] | "timeout"; payment?: BillingPaymentDto } | null>(null);

  useEffect(() => {
    if (!paymentId) return;
    let stop = false;
    const started = Date.now();
    const tick = async () => {
      if (stop) return;
      try {
        const p = await fetchBillingPayment(paymentId);
        if (p.status !== "pending") {
          setState({ status: p.status, payment: p });
          void queryClient.invalidateQueries({ queryKey: MY_PLAN_KEY });
          void queryClient.invalidateQueries({ queryKey: ["ai-status"] });
          return;
        }
        setState({ status: "pending", payment: p });
      } catch {
        /* un fallo de red: se vuelve a intentar */
      }
      if (Date.now() - started > 120_000) setState((s) => ({ status: "timeout", payment: s?.payment }));
      else setTimeout(() => void tick(), 3000);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [paymentId, queryClient]);

  if (!paymentId && card) {
    return (
      <div className={`plan-watch ${card === "ok" ? "is-ok" : "is-bad"}`} role="status">
        <NavIcon name={card === "ok" ? "check" : "alert"} size={16} />
        <span>{card === "ok" ? "Tarjeta guardada." : "No se guardó la tarjeta. Puedes intentarlo de nuevo."}</span>
        <button type="button" className="icon-btn" aria-label="Cerrar" onClick={onDone}>
          <NavIcon name="x" size={14} />
        </button>
      </div>
    );
  }
  if (!paymentId) return null;
  const s = state?.status ?? "pending";
  const text =
    s === "paid"
      ? `Pago recibido: ${state?.payment?.description ?? "listo"}.`
      : s === "pending"
        ? "Estamos confirmando tu pago con la pasarela…"
        : s === "timeout"
          ? "La pasarela aún no confirma el pago. Si pagaste, se activará solo en unos minutos; te avisaremos por correo."
          : `El pago no se completó.${state?.payment?.failureReason ? ` ${asSentence(state.payment.failureReason)}` : ""}`;
  return (
    <div className={`plan-watch ${s === "paid" ? "is-ok" : s === "pending" || s === "timeout" ? "is-wait" : "is-bad"}`} role="status" aria-live="polite" data-payment-watch={s}>
      <NavIcon name={s === "paid" ? "check" : s === "pending" ? "clock" : "alert"} size={16} />
      <span>{text}</span>
      {s !== "pending" && (
        <button type="button" className="icon-btn" aria-label="Cerrar" onClick={onDone}>
          <NavIcon name="x" size={14} />
        </button>
      )}
    </div>
  );
}

// ── Aviso en todo el panel ──────────────────────────────────

/**
 * Para los administradores, en todas las pantallas: el plan pendiente de pago
 * y, sin tarjeta, el que vence en los próximos días.
 */
export function BillingNotice() {
  const { data } = useMyPlan();
  const billing = data?.billing;
  const sub = billing?.subscription;
  if (!sub) return null;
  if (sub.status === "active" && renewalWindow({ ...sub, periodEnd: new Date(sub.periodEnd), hasCard: !!billing?.card, now: new Date() }) === "soon") {
    const days = Math.ceil((new Date(sub.periodEnd).getTime() - Date.now()) / 86_400_000);
    return (
      <div className="ai-notice" role="status" data-billing-notice="due">
        <NavIcon name="clock" size={16} />
        <span className="ai-notice__text">
          <strong>Tu plan vence {days <= 0 ? "hoy" : days === 1 ? "mañana" : `el ${longDate(sub.periodEnd)}`}.</strong> Págalo para seguir sin cortes; si
          no, tienes {BILLING_GRACE_DAYS} días más antes de pasar a Gratis.
        </span>
        <Link href="/settings?tab=plan" className="btn btn-primary btn-sm">
          Pagar renovación
        </Link>
      </div>
    );
  }
  if (sub.status !== "past_due") return null;
  return (
    <div className="ai-notice is-high" role="status" data-billing-notice>
      <NavIcon name="alert" size={16} />
      <span className="ai-notice__text">
        <strong>Tu plan está pendiente de pago.</strong> Lo conservas hasta el {sub.graceEndsAt ? longDate(sub.graceEndsAt) : "final de la gracia"}; después pasa a Gratis.
      </span>
      <Link href="/settings?tab=plan" className="btn btn-primary btn-sm">
        Pagar ahora
      </Link>
    </div>
  );
}
