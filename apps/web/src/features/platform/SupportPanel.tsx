"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PlatformSupportOverview, PlatformSupportThread } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { toast } from "@/lib/toast";
import { fetchPlatformSupport, savePlatformSupportSettings } from "@/lib/bff";
import { relative } from "./platformFormat";

/** «12 min», «3 h», «2 d»: la mediana de la primera respuesta. */
export function waitLabel(sec: number | null): string {
  if (sec === null) return "—";
  if (sec < 60) return `${sec} s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  if (sec < 86_400) return `${(sec / 3600).toFixed(sec < 36_000 ? 1 : 0)} h`;
  return `${(sec / 86_400).toFixed(1)} d`;
}

/**
 * Consola › Soporte: los chats que las empresas abren desde el «?» de su panel.
 * Se atienden en la Bandeja de la cuenta elegida aquí (la de Driony), con su
 * equipo; aquí se ve cómo va: quién espera, cuánto tardamos, quién escribe más.
 */
export function SupportPanel({ onOpenOrg }: { onOpenOrg: (id: string) => void }) {
  const qc = useQueryClient();
  const data = useQuery({ queryKey: ["platform", "support"], queryFn: () => fetchPlatformSupport(), refetchInterval: 30_000 });
  const [onlyWaiting, setOnlyWaiting] = useState(false);
  const d = data.data;
  const threads = (d?.threads ?? []).filter((t) => !onlyWaiting || t.awaiting);

  return (
    <div className="pc-support" data-support-panel>
      <DeskSettings d={d} onSaved={(next) => qc.setQueryData(["platform", "support"], next)} />

      <section className="pc-kpis" aria-label="Cifras del soporte">
        <Stat label="Esperan respuesta" value={d?.kpis.awaiting} sub="su último mensaje es del cliente" warn={!!d && d.kpis.awaiting > 0} />
        <Stat label="Chats abiertos" value={d?.kpis.open} sub={d ? `${d.kpis.unassigned} sin asesor asignado` : undefined} warn={!!d && d.kpis.unassigned > 0} />
        <Stat label="Primera respuesta" value={d ? waitLabel(d.kpis.firstReplySec) : undefined} sub="mediana en 30 días" />
        <Stat label="Mensajes de clientes" value={d?.kpis.inbound7d} sub="en 7 días" />
        <Stat
          label="Sin entregar"
          value={d?.kpis.pending}
          sub={d && d.kpis.pending > 0 ? "esperan a que haya cuenta que atienda" : "todo llegó a la Bandeja"}
          warn={!!d && d.kpis.pending > 0}
        />
      </section>

      <div className="pc-grid2 pc-support__grid">
        <section className="pc-panel">
          <div className="pc-panel__head">
            <h2>
              Chats <span className="pc-muted" style={{ fontWeight: 500, fontSize: 13 }}>· {threads.length}</span>
            </h2>
            <label className="pc-support__toggle">
              <input type="checkbox" checked={onlyWaiting} onChange={(e) => setOnlyWaiting(e.target.checked)} /> Solo los que esperan respuesta
            </label>
          </div>
          {data.isError && <p style={{ color: "var(--danger)" }}>No se pudo cargar el soporte.</p>}
          {data.isPending && <div className="skeleton" style={{ height: 120 }} />}
          {d && threads.length === 0 && (
            <p className="pc-empty">{onlyWaiting ? "Nadie espera respuesta." : "Todavía nadie escribió al soporte."}</p>
          )}
          {threads.length > 0 && <ThreadList threads={threads} onOpenOrg={onOpenOrg} />}
        </section>

        <section className="pc-panel">
          <div className="pc-panel__head">
            <h2>Empresas que más escriben</h2>
            <span className="pc-muted" style={{ fontSize: 12.5 }}>30 días</span>
          </div>
          {d && d.topOrgs.length === 0 && <p className="pc-empty">Sin mensajes en 30 días.</p>}
          {d && d.topOrgs.length > 0 && (
            <ol className="pc-support__top">
              {d.topOrgs.map((o) => (
                <li key={o.orgId}>
                  <button type="button" className="pc-th" style={{ color: "var(--accent-text)" }} onClick={() => onOpenOrg(o.orgId)}>
                    {o.orgName}
                  </button>
                  <span className="pc-muted">{o.messages.toLocaleString("es")} mensajes</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}

/** La lista de hilos: también la usa la ficha de una empresa. */
export function ThreadList({ threads, onOpenOrg, compact = false }: { threads: PlatformSupportThread[]; onOpenOrg?: (id: string) => void; compact?: boolean }) {
  return (
    <ul className="pc-support__threads" data-support-threads>
      {threads.map((t) => (
        <li key={t.threadId} className={t.awaiting ? "is-waiting" : undefined} data-support-thread={t.threadId}>
          <div className="pc-support__who">
            <strong>{t.userName?.trim() || t.userEmail}</strong>
            {!compact &&
              (onOpenOrg ? (
                <button type="button" className="pc-th" style={{ color: "var(--accent-text)" }} onClick={() => onOpenOrg(t.orgId)}>
                  {t.orgName}
                </button>
              ) : (
                <span className="pc-muted">{t.orgName}</span>
              ))}
            <span className="pc-muted" title={t.lastAt}>{relative(t.lastAt)}</span>
          </div>
          <p className="pc-support__last">
            <span className="pc-muted">{t.lastDirection === "in" ? "Cliente:" : "Soporte:"}</span> {t.lastText || "—"}
          </p>
          <div className="pc-support__state">
            {t.awaiting ? <span className="pc-warn">Espera respuesta</span> : <span className="pc-ok">Respondido</span>}
            {t.pending > 0 && <span className="pc-danger">{t.pending} sin entregar</span>}
            <span className="pc-muted">{t.assignee ? `Atiende ${t.assignee}` : "Sin asesor"}</span>
            {t.inboxUrl && (
              <a className="btn btn-ghost btn-sm" href={t.inboxUrl} target="_blank" rel="noopener noreferrer" data-support-inbox-link>
                Abrir en la Bandeja <NavIcon name="arrow-right" size={12} />
              </a>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function DeskSettings({ d, onSaved }: { d: PlatformSupportOverview | undefined; onSaved: (next: PlatformSupportOverview) => void }) {
  const [slug, setSlug] = useState("");
  const current = d?.settings.orgSlug ?? null;
  useEffect(() => {
    setSlug(current ?? "");
  }, [current]);
  const save = useMutation({
    mutationFn: (orgSlug: string | null) => savePlatformSupportSettings({ orgSlug }),
    onSuccess: (next) => {
      onSaved(next);
      toast.success(next.settings.orgSlug ? `Atiende ${next.settings.orgName ?? next.settings.orgSlug}` : "Soporte sin cuenta");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const dirty = slug.trim().toLowerCase() !== (current ?? "");

  return (
    <section className="pc-panel pc-support__desk" data-support-desk-settings>
      <div className="pc-support__desk-copy">
        <h2>Quién atiende</h2>
        {d && current && d.settings.orgName ? (
          <p>
            Los chats llegan a la Bandeja de <strong>{d.settings.orgName}</strong>, en el canal «Soporte». Los atienden sus usuarios, con
            asignación, notas y etiquetas. La IA no responde sola.
            {d.settings.inboxBase && (
              <>
                {" "}
                <a href={`${d.settings.inboxBase}/`} target="_blank" rel="noopener noreferrer">
                  Abrir su Bandeja
                </a>
              </>
            )}
          </p>
        ) : d && current ? (
          <p className="pc-danger">No existe ninguna cuenta «{current}»: los mensajes se guardan y se entregan al corregirlo.</p>
        ) : (
          <p>Sin cuenta elegida: lo que escriben los clientes se guarda y se entrega en cuanto elijas una.</p>
        )}
      </div>
      <form
        className="pc-support__desk-form"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(slug.trim() ? slug.trim().toLowerCase() : null);
        }}
      >
        <label>
          <span className="pc-muted">Subdominio de la cuenta</span>
          <span className="pc-support__slug">
            <input className="field" value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="drionycrm" aria-label="Subdominio de la cuenta que atiende" />
          </span>
        </label>
        <button type="submit" className="btn btn-primary btn-sm" disabled={!dirty || save.isPending}>
          {save.isPending ? "Guardando…" : "Guardar"}
        </button>
      </form>
    </section>
  );
}

function Stat({ label, value, sub, warn }: { label: string; value: number | string | undefined; sub?: string; warn?: boolean }) {
  return (
    <div className={`pc-kpi${warn ? " is-warn" : ""}`}>
      <span className="pc-kpi__label">{label}</span>
      <span className="pc-kpi__value">{value === undefined ? "—" : typeof value === "number" ? value.toLocaleString("es") : value}</span>
      {sub && <span className="pc-kpi__sub">{sub}</span>}
    </div>
  );
}
