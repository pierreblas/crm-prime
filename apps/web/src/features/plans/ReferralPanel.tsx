"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { formatCents, type ReferralStatus } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { fetchReferralState } from "@/lib/bff";
import { toast } from "@/lib/toast";
import { InviteDialog } from "./InviteDialog";
import { ReferralCodeEditor } from "./ReferralCodeEditor";
import { inviteShareText } from "./inviteFormat";
import { REFERRALS_KEY } from "./referralQuery";

export { REFERRALS_KEY };

/**
 * Bajo el plan actual: la línea que lleva al bloque «Recomienda Driony», que
 * está al final de la página, con el saldo si ya hay. Con el programa apagado
 * queda solo el saldo, si lo tiene.
 */
export function ReferralJump() {
  const { data } = useQuery({ queryKey: REFERRALS_KEY, queryFn: fetchReferralState, retry: false });
  if (!data) return null;
  const on = data.enabled && !!data.url;
  if (!on && data.balanceCents <= 0) return null;
  const money = (cents: number) => formatCents(cents, data.currency);
  return (
    <p className="plan-ref__jump" data-referral-jump>
      {data.balanceCents > 0 ? (
        <>
          Tienes <strong>{money(data.balanceCents)} de saldo</strong>: se descuenta solo de tu próximo pago del plan.{" "}
        </>
      ) : null}
      {on && <a href="#recomienda">Recomienda Driony y gana {money(data.rewardCentsPerMonth)} de saldo por cada mes que pague tu referido</a>}
    </p>
  );
}

/**
 * «Recomienda Driony» en Ajustes › Plan (solo administradores y con el cobro en
 * línea): el enlace de la empresa, su saldo y cómo van sus referidos. De cada
 * referido se ve el nombre, desde cuándo y su estado; nada más. Los importes
 * son los que el operador tiene puestos hoy.
 *
 * Con el programa apagado no hay enlace: quien ya tiene saldo o referidos los
 * sigue viendo, con el aviso de la pausa; quien no tiene nada no ve el bloque.
 */
export function ReferralPanel() {
  const { data } = useQuery({ queryKey: REFERRALS_KEY, queryFn: fetchReferralState, retry: false });
  const [inviting, setInviting] = useState(false);
  if (!data) return null;
  const url = data.enabled ? data.url : null;
  if (!url && data.balanceCents <= 0 && data.earnedCents <= 0 && data.referrals.length === 0) return null;

  const money = (cents: number) => formatCents(cents, data.currency);
  const welcome = money(data.welcomeOfferCents);
  const monthly = money(data.rewardCentsPerMonth);
  const STATUS: Record<ReferralStatus, string> = {
    trial: "En prueba",
    paying: `Pagando · te da ${monthly} al mes`,
    stopped: "Dejó de pagar",
    free: "En Gratis",
  };
  const share = `https://wa.me/?text=${encodeURIComponent(inviteShareText(url ?? "", welcome))}`;
  const copy = () =>
    navigator.clipboard.writeText(url ?? "").then(
      () => toast.success("Enlace copiado"),
      () => toast.error("No se pudo copiar: selecciónalo y cópialo a mano."),
    );

  return (
    <section className="plan-ref" id="recomienda" aria-label={url ? "Recomienda Driony" : "Tus recomendaciones"} data-referrals={url ? "on" : "paused"}>
      <h4 className="plan-all__title">{url ? "Recomienda Driony" : "Tus recomendaciones"}</h4>
      {data.welcomeCents > 0 && data.balanceCents >= data.welcomeCents && data.earnedCents === 0 && (
        <p className="plan-ref__welcome" role="status">
          <NavIcon name="check" size={15} />
          <span>
            Llegaste con una recomendación: tienes <strong>{money(data.welcomeCents)} de saldo de bienvenida</strong>. Se descuenta solo de tu primer pago.
          </span>
        </p>
      )}
      {url ? (
        <>
          <ReferralCodeEditor state={data} />
          <div className="plan-ref__link">
            <span className="plan-ref__label">Tu enlace</span>
            <code data-referral-url>{url}</code>
            <button type="button" className="btn btn-soft btn-sm" onClick={() => void copy()}>
              Copiar
            </button>
            <a className="btn btn-ghost btn-sm" href={share} target="_blank" rel="noreferrer">
              Enviar por WhatsApp
            </a>
            {data.emailInvites && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setInviting(true)} data-referral-invite>
                Invitar por correo
              </button>
            )}
          </div>
          <p className="plan-ref__how">
            Quien cree su cuenta con tu enlace o con tu código paga {welcome} menos en su primer pago. Tú ganas {monthly} de saldo por cada mes que esa empresa pague su plan. El saldo se
            descuenta solo de tu plan. <Link href="/docs/planes#recomienda-driony">Condiciones</Link>
          </p>
        </>
      ) : (
        <p className="plan-ref__how" role="status" data-referral-paused>
          El programa de recomendaciones está en pausa: por ahora no entran referidos nuevos. Tu saldo se sigue descontando solo de tu plan
          {data.referrals.length > 0 ? " y tus referidos de siempre te siguen dando saldo cuando pagan" : ""}.
        </p>
      )}

      <dl className="plan-ref__numbers">
        <div>
          <dt>Tu saldo</dt>
          <dd data-referral-balance>{money(data.balanceCents)}</dd>
        </div>
        <div>
          <dt>Ganado hasta hoy</dt>
          <dd>{money(data.earnedCents)}</dd>
        </div>
      </dl>

      {data.referrals.length > 0 ? (
        <ul className="plan-ref__list" aria-label="Tus referidos">
          {data.referrals.map((r) => (
            <li key={`${r.name}-${r.since}`} data-referral-status={r.status}>
              <span className="plan-ref__name">{r.name}</span>
              <span className="plan-ref__since">desde el {new Date(r.since).toLocaleDateString("es", { day: "numeric", month: "short" })}</span>
              <span className={`plan-ref__status is-${r.status}`}>{STATUS[r.status]}</span>
            </li>
          ))}
        </ul>
      ) : url ? (
        <p className="plan-ref__empty">Todavía no ha entrado nadie con tu enlace.</p>
      ) : null}
      {inviting && url && <InviteDialog state={data} onClose={() => setInviting(false)} />}
    </section>
  );
}
