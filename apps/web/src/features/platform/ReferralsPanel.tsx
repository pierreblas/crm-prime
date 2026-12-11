"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  PLANS,
  REFERRAL_AMOUNT_MAX_CENTS,
  REFERRAL_AMOUNT_MIN_CENTS,
  REFERRAL_STATUSES,
  formatCents,
  type PlanKey,
  type ReferralProgramDto,
  type ReferralReportDto,
  type ReferralSettings,
  type ReferralStatus,
} from "@crm/shared";
import { fetchPlatformReferrals, savePlatformReferralSettings } from "@/lib/bff";
import { confirmDialog } from "@/lib/confirm";
import { toast } from "@/lib/toast";
import { amountToCents, centsToAmount, dateTime, date } from "./platformFormat";

const REFERRALS_QUERY = ["platform", "referrals"] as const;

export const REFERRAL_STATUS_LABEL: Record<ReferralStatus, string> = {
  trial: "En prueba",
  paying: "Pagando",
  stopped: "Dejó de pagar",
  free: "En Gratis",
};

/** Consola › Referidos: quién recomendó a quién, cómo va cada uno y cuánto saldo se está dando. */
export function ReferralsPanel({ onOpenOrg }: { onOpenOrg: (id: string) => void }) {
  const [status, setStatus] = useState<ReferralStatus | "all">("all");
  const q = useQuery({ queryKey: REFERRALS_QUERY, queryFn: fetchPlatformReferrals });
  const d = q.data;
  const money = (cents: number) => formatCents(cents, d?.currency ?? "USD");
  const rows = d ? d.rows.filter((r) => status === "all" || r.status === status) : [];

  return (
    <section className="pc-panel pc-refs" data-referrals-panel>
      <div className="pc-panel__head">
        <div>
          <h2>Referidos</h2>
          <p className="pc-muted pc-ads__lead">
            Las empresas que llegaron recomendadas por otra. Quien recomienda gana saldo por cada mes que su referido paga; el saldo se descuenta de su plan.
          </p>
        </div>
      </div>

      {q.isError && <p className="pc-ads__error">No se pudieron cargar los referidos.</p>}
      {q.isPending && <div className="skeleton" style={{ height: 120 }} />}

      {/* Con `key`, al guardar el formulario vuelve a nacer con lo guardado. */}
      {d && <ProgramSettings key={d.program.updatedAt ?? "sin-guardar"} program={d.program} currency={d.currency} />}

      {d && (
        <div className="pc-kpis pc-refs__kpis" aria-label="Cifras de referidos">
          {(
            [
              ["Referidos", d.totals.referrals.toLocaleString("es"), null],
              ["Pagando", d.totals.paying.toLocaleString("es"), null],
              ["Saldo dado este mes", money(d.totals.rewardedMonthCents), "premios y bienvenidas"],
              ["Descontado en cobros este mes", money(d.totals.appliedMonthCents), "lo que no entró por saldo"],
              ["Saldo sin usar", money(d.totals.unusedCents), "todas las empresas"],
            ] as const
          ).map(([label, value, sub]) => (
            <div className="pc-kpi" key={label}>
              <span className="pc-kpi__label">{label}</span>
              <span className="pc-kpi__value">{value}</span>
              {sub && <span className="pc-kpi__sub">{sub}</span>}
            </div>
          ))}
        </div>
      )}

      {/* El filtro va pegado a la tabla que filtra, no arriba junto a los ajustes. */}
      {d && d.rows.length > 0 && (
        <div className="seg seg-sm pc-refs__filter" role="group" aria-label="Estado">
          {(["all", ...REFERRAL_STATUSES] as const).map((s) => (
            <button key={s} type="button" className={status === s ? "is-active" : undefined} aria-pressed={status === s} onClick={() => setStatus(s)}>
              {s === "all" ? "Todos" : REFERRAL_STATUS_LABEL[s]}
            </button>
          ))}
        </div>
      )}

      {d && d.rows.length === 0 && <p className="pc-empty">Todavía ninguna empresa llegó recomendada.</p>}
      {d && d.rows.length > 0 && rows.length === 0 && <p className="pc-empty">Ningún referido en ese estado.</p>}

      {rows.length > 0 && (
        <div className="pc-table-wrap">
          <table className="pc-table pc-refs__table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Recomendó</th>
                <th>Empresa nueva</th>
                <th>Estado</th>
                <th>Plan</th>
                <th className="num">Generado</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} data-referral-status={r.status}>
                  <td>{date(r.createdAt)}</td>
                  <td className="wrap">
                    <button type="button" className="pc-refs__org" onClick={() => onOpenOrg(r.referrer.id)}>
                      {r.referrer.name}
                    </button>
                  </td>
                  <td className="wrap">
                    <button type="button" className="pc-refs__org" onClick={() => onOpenOrg(r.referred.id)}>
                      {r.referred.name}
                    </button>
                    {r.byOperator && <span className="pc-muted"> · puesto a mano</span>}
                  </td>
                  <td>
                    <span className={r.status === "paying" ? "pc-ok" : "pc-muted"}>{REFERRAL_STATUS_LABEL[r.status]}</span>
                  </td>
                  <td>{PLANS[r.plan as PlanKey]?.name ?? r.plan}</td>
                  <td className="num">{r.generatedCents > 0 ? money(r.generatedCents) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * «Ajustes del programa»: el interruptor y los dos importes. Lo que se guarda
 * vale desde ese momento y queda en el diario. Antes de guardar se enseña qué
 * cambia: encender el programa lo ven los clientes, y un cero de más en un
 * importe se regala en cada alta.
 */
function ProgramSettings({ program, currency }: { program: ReferralProgramDto; currency: string }) {
  const queryClient = useQueryClient();
  const saved = program.settings;
  const [enabled, setEnabled] = useState(saved.enabled);
  const [welcome, setWelcome] = useState(centsToAmount(saved.welcomeCents));
  const [reward, setReward] = useState(centsToAmount(saved.rewardCentsPerMonth));
  const money = (cents: number) => formatCents(cents, currency);

  const welcomeCents = amountToCents(welcome);
  const rewardCents = amountToCents(reward);
  const inRange = (cents: number | null): cents is number => cents !== null && cents >= REFERRAL_AMOUNT_MIN_CENTS && cents <= REFERRAL_AMOUNT_MAX_CENTS;
  const range = `Entre ${money(REFERRAL_AMOUNT_MIN_CENTS)} y ${money(REFERRAL_AMOUNT_MAX_CENTS)}`;
  const next: ReferralSettings | null = inRange(welcomeCents) && inRange(rewardCents) ? { enabled, welcomeCents, rewardCentsPerMonth: rewardCents } : null;
  const dirty = !next || next.enabled !== saved.enabled || next.welcomeCents !== saved.welcomeCents || next.rewardCentsPerMonth !== saved.rewardCentsPerMonth;

  const save = useMutation({
    mutationFn: savePlatformReferralSettings,
    onSuccess: (fresh) => {
      queryClient.setQueryData<ReferralReportDto>(REFERRALS_QUERY, (old) => (old ? { ...old, program: fresh } : old));
      void queryClient.invalidateQueries({ queryKey: ["platform", "audit"] });
      toast.success(fresh.settings.enabled === saved.enabled ? "Ajustes guardados" : fresh.settings.enabled ? "Programa encendido" : "Programa apagado");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  /** Qué cambia, en una frase por cosa, para confirmarlo antes de guardar. */
  const changes = (to: ReferralSettings): string[] => [
    ...(to.enabled !== saved.enabled
      ? [to.enabled ? "Se enciende el programa: cada empresa verá su enlace para recomendar." : "Se apaga el programa: no entran referidos nuevos. El saldo ya dado y los referidos que ya existen siguen igual."]
      : []),
    ...(to.welcomeCents !== saved.welcomeCents ? [`Bienvenida: de ${money(saved.welcomeCents)} a ${money(to.welcomeCents)}.`] : []),
    ...(to.rewardCentsPerMonth !== saved.rewardCentsPerMonth ? [`Premio por mes: de ${money(saved.rewardCentsPerMonth)} a ${money(to.rewardCentsPerMonth)}.`] : []),
  ];

  return (
    <form
      className="pc-refs__program"
      data-referral-program={saved.enabled ? "on" : "off"}
      onSubmit={(e) => {
        e.preventDefault();
        if (!next || !dirty || save.isPending) return;
        void confirmDialog({ message: `${changes(next).join(" ")} ¿Guardar?` }).then((ok) => ok && save.mutate(next));
      }}
    >
      <div className="pc-refs__program-head">
        <h3>Ajustes del programa</h3>
        <span className={saved.enabled ? "pc-ok" : "pc-muted"} data-referral-program-state>
          {saved.enabled ? "Encendido" : "Apagado"}
        </span>
      </div>

      {!program.available && (
        <p className="pc-refs__note" role="status">
          Este servidor no tiene el cobro en línea activo: aunque lo enciendas, el programa no se ofrece a los clientes.
        </p>
      )}

      <label className="pf-switch">
        <input type="checkbox" role="switch" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <span className="pf-switch__track" aria-hidden />
        <span className="pf-switch__text">
          <strong>Programa encendido</strong>
          <small>
            Cada empresa tiene su enlace y quien llega con él entra como referido. Apagado no hay enlaces ni franja y no entran referidos nuevos; el saldo ya dado se sigue
            usando y los referidos que ya existen siguen dando premio.
          </small>
        </span>
      </label>

      <div className="pc-refs__amounts">
        <label>
          <span>Bienvenida, en {currency}</span>
          <input className="pc-input" inputMode="decimal" value={welcome} onChange={(e) => setWelcome(e.target.value)} aria-invalid={!inRange(welcomeCents)} data-referral-welcome />
          <small className={inRange(welcomeCents) ? undefined : "pc-ads__error"}>
            {inRange(welcomeCents) ? "Saldo de quien crea su cuenta con un enlace, una vez." : `${range}.`}
          </small>
        </label>
        <label>
          <span>Premio por mes, en {currency}</span>
          <input className="pc-input" inputMode="decimal" value={reward} onChange={(e) => setReward(e.target.value)} aria-invalid={!inRange(rewardCents)} data-referral-reward />
          <small className={inRange(rewardCents) ? undefined : "pc-ads__error"}>
            {inRange(rewardCents) ? "Saldo de quien recomendó, por cada mes de plan que su referido paga." : `${range}.`}
          </small>
        </label>
      </div>

      <div className="pc-refs__program-foot">
        <button type="submit" className="btn btn-primary btn-sm" disabled={!next || !dirty || save.isPending}>
          {save.isPending ? "Guardando…" : "Guardar"}
        </button>
        <span className="pc-muted">
          Vale desde que se guarda: no cambia el saldo ya dado.
          {program.updatedAt ? ` Último cambio: ${program.updatedBy ?? "?"}, ${dateTime(program.updatedAt)}.` : " Nunca se ha cambiado: valen los importes de fábrica."}
        </span>
      </div>
    </form>
  );
}
