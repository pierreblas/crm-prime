"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PLATFORM_TRIALS_LIMIT, TRIAL_DAYS, TRIAL_EMAIL_KINDS } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { fetchPlatformTrials } from "@/lib/bff";
import { date, toCsv } from "./platformFormat";
import {
  TRIAL_EMAIL_LABEL,
  TRIAL_FILTERS,
  TRIAL_FILTER_LABEL,
  TRIAL_STATE_LABEL,
  filterTrials,
  trialCsvRows,
  trialEmailCell,
  trialUseLabel,
  untilOrSince,
  type TrialFilter,
} from "./trialsFormat";

/**
 * Consola › Pruebas: cada prueba de Pro en curso o recién terminada, lo que la
 * empresa llegó a usar y los tres correos que la acompañan (3 días antes, el
 * último día y 3 días después): si salieron, a cuántos, o por qué no. Sirve
 * para comprobar que los correos se mandan y para ver cuántas pruebas compran.
 */
export function TrialsPanel({ onOpenOrg }: { onOpenOrg: (id: string) => void }) {
  const [filter, setFilter] = useState<TrialFilter>("all");
  const [search, setSearch] = useState("");
  const q = useQuery({ queryKey: ["platform", "trials"], queryFn: fetchPlatformTrials });
  const d = q.data;
  const rows = d ? filterTrials(d.rows, { filter, q: search }) : [];

  function exportCsv() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([`\uFEFF${toCsv(trialCsvRows(rows))}`], { type: "text/csv;charset=utf-8" }));
    a.download = `driony-pruebas-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <section className="pc-panel pc-trials" data-trials-panel>
      <div className="pc-panel__head">
        <div>
          <h2>Pruebas</h2>
          <p className="pc-muted pc-ads__lead pc-trials__lead">
            Las pruebas de Pro ({TRIAL_DAYS} días) en curso y las que terminaron en los últimos {d?.days ?? 30} días. Cada una recibe hasta tres correos: 3
            días antes de terminar, el último día y 3 días después. Aquí se ve si salieron.
          </p>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => q.refetch()} disabled={q.isFetching}>
          {q.isFetching ? "Actualizando…" : "Actualizar"}
        </button>
      </div>

      {q.isError && <p className="pc-ads__error">No se pudieron cargar las pruebas.</p>}
      {q.isPending && <div className="skeleton" style={{ height: 120 }} />}

      {d && !d.mailer && (
        <p className="pc-refs__note" role="status" data-trials-nomail>
          Este servidor no tiene correo del sistema configurado: los correos de la prueba no se envían, solo quedan apuntados aquí.
        </p>
      )}
      {d && !d.sweep && (
        <p className="pc-refs__note" role="status">
          El barrido del cobro está apagado (BILLING_SWEEP=off): mientras siga así, los correos de la prueba no salen.
        </p>
      )}

      {d && (
        <div className="pc-kpis pc-pay__kpis" aria-label="Cifras de las pruebas">
          {(
            [
              ["En prueba", d.totals.running, "corriendo ahora", false],
              ["Con plan", d.totals.paid, `de ${d.rows.length.toLocaleString("es")} pruebas en la lista`, false],
              ["Sin comprar", d.totals.ended, "terminaron y siguen en Gratis", false],
              ["Correos enviados", d.totals.emailsSent, "llegaron al servidor de correo", false],
              ["Correos con fallo", d.totals.emailsFailed, d.totals.emailsFailed > 0 ? "revísalos con el filtro" : "ninguno", d.totals.emailsFailed > 0],
            ] as const
          ).map(([label, value, sub, warn]) => (
            <div className={`pc-kpi${warn ? " is-warn" : ""}`} key={label}>
              <span className="pc-kpi__label">{label}</span>
              <span className="pc-kpi__value">{value.toLocaleString("es")}</span>
              <span className="pc-kpi__sub">{sub}</span>
            </div>
          ))}
        </div>
      )}

      {d?.truncated && (
        <p className="pc-refs__note" role="status">
          Hay más de {PLATFORM_TRIALS_LIMIT.toLocaleString("es")} pruebas en el periodo: la lista enseña las que terminan más tarde y las cifras son de la lista.
        </p>
      )}

      {d && d.rows.length === 0 && <p className="pc-empty">Ninguna prueba en curso ni terminada en los últimos {d.days} días.</p>}

      {d && d.rows.length > 0 && (
        <div className="pc-pay__tools">
          <div className="seg seg-sm" role="group" aria-label="Estado">
            {TRIAL_FILTERS.map((s) => (
              <button key={s} type="button" className={filter === s ? "is-active" : undefined} aria-pressed={filter === s} onClick={() => setFilter(s)}>
                {TRIAL_FILTER_LABEL[s]}
              </button>
            ))}
          </div>
          <label className="pc-search pc-pay__search">
            <NavIcon name="search" size={15} />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Empresa" aria-label="Buscar por empresa" />
          </label>
          <button type="button" className="btn btn-ghost btn-sm" onClick={exportCsv} disabled={rows.length === 0} title="Descarga las pruebas de la lista en CSV">
            <NavIcon name="arrow-down" size={14} /> CSV
          </button>
        </div>
      )}

      {d && d.rows.length > 0 && rows.length === 0 && <p className="pc-empty">Ninguna prueba con ese filtro.</p>}

      {rows.length > 0 && (
        <div className="pc-table-wrap">
          <table className="pc-table pc-trials__table">
            <thead>
              <tr>
                <th>Empresa</th>
                <th>Termina</th>
                <th>Lo que usó</th>
                {TRIAL_EMAIL_KINDS.map((k) => (
                  <th key={k}>Correo: {TRIAL_EMAIL_LABEL[k].toLowerCase()}</th>
                ))}
                <th>Resultado</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.org.id} data-trial-state={r.state}>
                  <td className="wrap">
                    <button type="button" className="pc-refs__org" onClick={() => onOpenOrg(r.org.id)}>
                      {r.org.name}
                    </button>
                  </td>
                  <td>
                    {date(r.endsAt)} <small>{untilOrSince(r.endsAt)}</small>
                  </td>
                  <td className={r.chats === 0 ? "wrap pc-muted" : "wrap"}>{trialUseLabel(r)}</td>
                  {TRIAL_EMAIL_KINDS.map((k) => {
                    const c = trialEmailCell(r, k);
                    return (
                      <td key={k} className="wrap" data-trial-mail={k} data-tone={c.tone}>
                        <span className={`pc-trials__mail is-${c.tone}`}>
                          <span>{c.label}</span>
                          {c.detail && <small>{c.detail}</small>}
                        </span>
                      </td>
                    );
                  })}
                  <td>
                    <span className={r.state === "paid" ? "pc-ok" : r.state === "trial" ? undefined : "pc-muted"}>
                      {r.state === "paid" ? `${TRIAL_STATE_LABEL.paid} ${r.planName}` : TRIAL_STATE_LABEL[r.state]}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
