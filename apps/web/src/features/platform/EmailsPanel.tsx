"use client";

import { useEffect, useState } from "react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { PLATFORM_EMAILS_DAYS, PLATFORM_EMAIL_GROUP_KEYS, PLATFORM_EMAIL_STATUS_FILTERS, platformEmailGroupOf, type PlatformEmailGroup, type PlatformEmailStatusFilter } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { fetchPlatformEmails } from "@/lib/bff";
import { dateTime, toCsv } from "./platformFormat";
import { EMAIL_GROUP_LABEL, EMAIL_STATUS_LABEL, emailCsvRows, emailKindLabel, emailOutcome } from "./emailsFormat";

const GROUPS: (PlatformEmailGroup | "all")[] = ["all", ...PLATFORM_EMAIL_GROUP_KEYS];

/**
 * Consola › Correos: cada aviso que Driony mandó por correo a los
 * administradores de una empresa (los de la prueba, los de pagos y plan y los
 * de referidos), del más nuevo al más viejo: si salió, a cuántos y, si falló,
 * por qué. Sirve para comprobar de un vistazo que el correo funciona.
 */
export function EmailsPanel({ onOpenOrg }: { onOpenOrg: (id: string) => void }) {
  const [days, setDays] = useState<number>(30);
  const [status, setStatus] = useState<PlatformEmailStatusFilter>("all");
  const [group, setGroup] = useState<PlatformEmailGroup | "all">("all");
  const [search, setSearch] = useState("");
  // Se busca con un pequeño retardo, para no pedir en cada tecla.
  const [q, setQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const list = useInfiniteQuery({
    queryKey: ["platform", "emails", { days, status, group, q }],
    queryFn: ({ pageParam }) => fetchPlatformEmails({ days, status, group, q, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  const d = list.data?.pages[0];
  const rows = list.data?.pages.flatMap((p) => p.rows) ?? [];
  const filtered = status !== "all" || group !== "all";

  function exportCsv() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([`\uFEFF${toCsv(emailCsvRows(rows))}`], { type: "text/csv;charset=utf-8" }));
    a.download = `driony-correos-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <section className="pc-panel pc-trials pc-mails" data-emails-panel>
      <div className="pc-panel__head">
        <div>
          <h2>Correos</h2>
          <p className="pc-muted pc-ads__lead pc-trials__lead">
            Los avisos que Driony manda por correo a los administradores de cada empresa: los de la prueba, los de pagos y plan, y los de referidos. Aquí se
            ve si cada uno salió, a cuántos y, si falló, por qué. Los códigos de registro, las contraseñas y las invitaciones no pasan por aquí.
          </p>
        </div>
        <div className="pc-actions">
          <div className="seg seg-sm" role="group" aria-label="Periodo">
            {PLATFORM_EMAILS_DAYS.map((n) => (
              <button key={n} type="button" className={days === n ? "is-active" : undefined} aria-pressed={days === n} onClick={() => setDays(n)} data-emails-days={n}>
                {n} días
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => list.refetch()} disabled={list.isFetching}>
            {list.isFetching ? "Actualizando…" : "Actualizar"}
          </button>
        </div>
      </div>

      {list.isError && <p className="pc-ads__error">No se pudieron cargar los correos.</p>}
      {list.isPending && <div className="skeleton" style={{ height: 120 }} />}

      {d && !d.mailer && (
        <p className="pc-refs__note" role="status" data-emails-nomail>
          Este servidor no tiene correo del sistema configurado: los avisos no se envían, solo quedan apuntados aquí.
        </p>
      )}
      {d && !d.sweep && (
        <p className="pc-refs__note" role="status">
          El barrido del cobro está apagado (BILLING_SWEEP=off): mientras siga así no salen los avisos de la prueba ni los de renovación.
        </p>
      )}

      {d && (
        <div className="pc-kpis pc-pay__kpis" aria-label="Cifras de los correos">
          {(
            [
              ["Enviados", d.totals.sent, `de ${d.totals.all.toLocaleString("es")} avisos en ${d.days} días`, false],
              ["Con fallo", d.totals.failed, d.totals.failed > 0 ? "no salieron, o salieron a medias" : "ninguno", d.totals.failed > 0],
              ["De la prueba", d.totals.byGroup.trial, "3 días antes, último día y 3 días después", false],
              ["De pagos y plan", d.totals.byGroup.billing, "pagos, cobros fallidos, renovaciones", false],
              ["De referidos", d.totals.byGroup.referral, "cuando un referido paga", false],
            ] as const
          ).map(([label, value, sub, warn]) => (
            <div className={`pc-kpi${warn ? " is-warn" : ""}`} key={label} data-emails-kpi={label}>
              <span className="pc-kpi__label">{label}</span>
              <span className="pc-kpi__value">{value.toLocaleString("es")}</span>
              <span className="pc-kpi__sub">{sub}</span>
            </div>
          ))}
        </div>
      )}

      {d && d.totals.unknown > 0 && (
        <p className="pc-muted pc-mails__old">
          {d.totals.unknown === 1 ? "1 aviso es anterior" : `${d.totals.unknown.toLocaleString("es")} avisos son anteriores`} a que se guardara el resultado del
          envío: consta que se registraron, no a cuántos llegaron.
        </p>
      )}

      {d && d.totals.all === 0 && !q && (
        <p className="pc-empty" data-emails-empty>
          Ningún aviso por correo en los últimos {d.days} días. El primero de una prueba sale 3 días antes de que termine; los de pagos, cuando hay un cobro.
        </p>
      )}
      {d && d.totals.all === 0 && q && <p className="pc-empty">Ninguna empresa con ese nombre tiene avisos en los últimos {d.days} días.</p>}

      {d && (d.totals.all > 0 || q) && (
        <div className="pc-pay__tools">
          <div className="seg seg-sm" role="group" aria-label="Resultado">
            {PLATFORM_EMAIL_STATUS_FILTERS.map((s) => (
              <button key={s} type="button" className={status === s ? "is-active" : undefined} aria-pressed={status === s} onClick={() => setStatus(s)} data-emails-status={s}>
                {EMAIL_STATUS_LABEL[s]}
              </button>
            ))}
          </div>
          <div className="seg seg-sm" role="group" aria-label="Tipo de aviso">
            {GROUPS.map((g) => (
              <button key={g} type="button" className={group === g ? "is-active" : undefined} aria-pressed={group === g} onClick={() => setGroup(g)} data-emails-group={g}>
                {EMAIL_GROUP_LABEL[g]}
              </button>
            ))}
          </div>
          <label className="pc-search pc-pay__search">
            <NavIcon name="search" size={15} />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Empresa" aria-label="Buscar por empresa" />
          </label>
          <button type="button" className="btn btn-ghost btn-sm" onClick={exportCsv} disabled={rows.length === 0} title="Descarga los avisos que se ven en la lista en CSV">
            <NavIcon name="arrow-down" size={14} /> CSV
          </button>
        </div>
      )}

      {d && d.totals.all > 0 && rows.length === 0 && filtered && <p className="pc-empty">Ningún aviso con ese filtro.</p>}

      {rows.length > 0 && (
        <div className="pc-table-wrap">
          <table className="pc-table pc-mails__table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Empresa</th>
                <th>Aviso</th>
                <th>Resultado</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const o = emailOutcome(r);
                const g = platformEmailGroupOf(r.kind);
                return (
                  <tr key={r.id} data-email-kind={r.kind} data-tone={o.tone}>
                    <td>{dateTime(r.at)}</td>
                    <td className="wrap">
                      <button type="button" className="pc-refs__org" onClick={() => onOpenOrg(r.org.id)}>
                        {r.org.name}
                      </button>
                    </td>
                    <td className="wrap">
                      {emailKindLabel(r.kind)}
                      {g && g !== "trial" && <small className="pc-mails__group">{EMAIL_GROUP_LABEL[g]}</small>}
                    </td>
                    <td className="wrap">
                      <span className={`pc-trials__mail pc-mails__result is-${o.tone}`}>
                        <span>{o.label}</span>
                        {o.detail && <small>{o.detail}</small>}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {rows.length > 0 && (
        <div className="pc-mails__more">
          <span className="pc-muted" data-emails-count>
            {rows.length === 1 ? "1 aviso" : `${rows.length.toLocaleString("es")} avisos`}
            {!filtered && d && d.totals.all > rows.length ? ` de ${d.totals.all.toLocaleString("es")}` : ""}
          </span>
          {list.hasNextPage && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage} data-emails-more>
              {list.isFetchingNextPage ? "Cargando…" : "Ver más"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
