"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PLATFORM_PAYMENTS_LIMIT, formatCents } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { fetchPlatformPayments } from "@/lib/bff";
import {
  PAYMENT_FILTERS,
  PAYMENT_FILTER_LABEL,
  PAY_REASON,
  PAY_STATUS,
  currentMonth,
  dateTime,
  filterPayments,
  monthLabel,
  monthRange,
  payMedia,
  paymentCsvRows,
  shiftMonth,
  toCsv,
  type PaymentFilter,
} from "./platformFormat";

/**
 * Consola › Pagos: lo que pagaron todas las empresas, mes a mes. Las cifras son
 * de todo el mes; los filtros y el CSV, de la lista. El detalle de una empresa
 * (suscripción, tarjeta, saldo) sigue en su ficha.
 */
export function PaymentsPanel({ onOpenOrg }: { onOpenOrg: (id: string) => void }) {
  const thisMonth = currentMonth();
  const [month, setMonth] = useState(thisMonth);
  const [status, setStatus] = useState<PaymentFilter>("all");
  const [search, setSearch] = useState("");
  const q = useQuery({
    queryKey: ["platform", "payments", month],
    queryFn: () => {
      const range = monthRange(month)!;
      return fetchPlatformPayments(range.from, range.to);
    },
  });
  const d = q.data;
  const money = (cents: number, currency = d?.currency ?? "USD") => formatCents(cents, currency);
  const rows = d ? filterPayments(d.rows, { status, q: search }) : [];
  const withCredit = rows.some((p) => p.creditCents > 0);
  // «Diciembre de 2026»: la mayúscula va aquí, no en los estilos.
  const title = monthLabel(month).replace(/^./, (c) => c.toUpperCase());

  function exportCsv() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([`\uFEFF${toCsv(paymentCsvRows(rows))}`], { type: "text/csv;charset=utf-8" }));
    a.download = `driony-pagos-${month}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <section className="pc-panel pc-pay" data-payments-panel>
      <div className="pc-panel__head">
        <div>
          <h2>Pagos</h2>
          <p className="pc-muted pc-ads__lead">Lo que pagaron todas las empresas por sus planes y sus tokens extra. Un pago cuenta en el día en que se confirmó.</p>
        </div>
        <div className="pc-pay__month" role="group" aria-label="Mes">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Mes anterior">
            <NavIcon name="chevron-left" size={14} />
          </button>
          <span className="pc-pay__month-label" aria-live="polite" data-payments-month={month}>
            {title}
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMonth(shiftMonth(month, 1))} disabled={month >= thisMonth} aria-label="Mes siguiente">
            <NavIcon name="chevron-right" size={14} />
          </button>
        </div>
      </div>

      {q.isError && <p className="pc-ads__error">No se pudieron cargar los pagos.</p>}
      {q.isPending && <div className="skeleton" style={{ height: 120 }} />}

      {d && !d.available && (
        <p className="pc-refs__note" role="status" data-payments-off>
          Este servidor no tiene el cobro en línea activo: no entran pagos nuevos. Aquí se ven los que hubo.
        </p>
      )}

      {d && (
        <div className="pc-kpis pc-pay__kpis" aria-label={`Cifras de ${monthLabel(month)}`}>
          {(
            [
              ["Cobrado", money(d.totals.paidCents), d.totals.paidCount === 1 ? "1 pago confirmado" : `${d.totals.paidCount.toLocaleString("es")} pagos confirmados`],
              ["Descontado por saldo", money(d.totals.creditCents), "referidos, en pagos confirmados"],
              ["Fallidos", d.totals.failedCount.toLocaleString("es"), "cobros que la pasarela rechazó"],
              ["Por confirmar", d.totals.pendingCount.toLocaleString("es"), "a medias en la pasarela"],
            ] as const
          ).map(([label, value, sub]) => (
            <div className="pc-kpi" key={label}>
              <span className="pc-kpi__label">{label}</span>
              <span className="pc-kpi__value">{value}</span>
              <span className="pc-kpi__sub">{sub}</span>
            </div>
          ))}
        </div>
      )}

      {d?.truncated && (
        <p className="pc-refs__note" role="status">
          Este mes tiene más de {PLATFORM_PAYMENTS_LIMIT.toLocaleString("es")} pagos: la lista enseña los más recientes. Las cifras de arriba cuentan todos.
        </p>
      )}

      {d && d.rows.length === 0 && <p className="pc-empty">Ningún pago en {monthLabel(month)}.</p>}

      {d && d.rows.length > 0 && (
        <div className="pc-pay__tools">
          <div className="seg seg-sm" role="group" aria-label="Estado">
            {PAYMENT_FILTERS.map((s) => (
              <button key={s} type="button" className={status === s ? "is-active" : undefined} aria-pressed={status === s} onClick={() => setStatus(s)}>
                {PAYMENT_FILTER_LABEL[s]}
              </button>
            ))}
          </div>
          <label className="pc-search pc-pay__search">
            <NavIcon name="search" size={15} />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Empresa" aria-label="Buscar por empresa" />
          </label>
          <button type="button" className="btn btn-ghost btn-sm" onClick={exportCsv} disabled={rows.length === 0} title="Descarga los pagos de la lista en CSV">
            <NavIcon name="arrow-down" size={14} /> CSV
          </button>
        </div>
      )}

      {d && d.rows.length > 0 && rows.length === 0 && <p className="pc-empty">Ningún pago con ese filtro.</p>}

      {rows.length > 0 && (
        <div className="pc-table-wrap">
          <table className="pc-table pc-pay__table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Empresa</th>
                <th>Qué</th>
                {/* Con saldo de referidos en algún pago: el precio, el saldo usado y lo cobrado. */}
                {withCredit && <th className="num">Precio</th>}
                {withCredit && <th className="num">Saldo</th>}
                <th className="num">{withCredit ? "Cobrado" : "Importe"}</th>
                <th>Estado</th>
                <th>Medio</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className={p.status === "paid" ? undefined : "is-off"} data-payment-status={p.status}>
                  <td>{dateTime(p.paidAt ?? p.createdAt)}</td>
                  <td className="wrap">
                    <button type="button" className="pc-refs__org" onClick={() => onOpenOrg(p.org.id)}>
                      {p.org.name}
                    </button>
                  </td>
                  <td className="wrap">
                    {p.description}
                    {/* «Cambio a Empresa» y «Tokens extra» ya lo dicen; un plan puede ser alta o renovación. */}
                    {(p.reason === "first" || p.reason === "renewal") && <span className="pc-muted"> · {PAY_REASON[p.reason]}</span>}
                  </td>
                  {withCredit && <td className="num">{money(p.listCents, p.currency)}</td>}
                  {withCredit && <td className="num">{p.creditCents > 0 ? `−${money(p.creditCents, p.currency)}` : "—"}</td>}
                  <td className="num">{money(p.amountCents, p.currency)}</td>
                  <td className="wrap">
                    <span className={p.status === "paid" ? "pc-ok" : p.status === "failed" ? "pc-pay__failed" : "pc-muted"}>{PAY_STATUS[p.status] ?? p.status}</span>
                    {p.failureReason && <span className="pc-muted"> · {p.failureReason}</span>}
                  </td>
                  <td className="pc-muted">{payMedia(p) || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
