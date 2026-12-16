"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FEEDBACK_KIND_LABEL,
  FEEDBACK_STATUS_LABEL,
  SUPPORT_TEXT_MAX,
  feedbackKinds,
  feedbackStatuses,
  type FeedbackKind,
  type FeedbackStatus,
  type PlatformFeedback,
  type PlatformOpinionSummary,
} from "@crm/shared";
import { toast } from "@/lib/toast";
import { fetchPlatformFeedback, fetchPlatformOpinionSummary, replyPlatformFeedback, updatePlatformFeedback } from "@/lib/bff";
import { dateTime } from "./platformFormat";

const PERIODS = [7, 30, 90] as const;

/**
 * Consola › Opiniones: lo que las empresas nos dicen desde el «?» de su panel
 * (opiniones con estrellas, errores y sugerencias). Arriba, cómo van las
 * estrellas frente al periodo anterior; abajo, cada mensaje, que se puede
 * responder: la respuesta le llega a esa persona por su chat de soporte.
 */
export function FeedbackPanel({ onOpenOrg }: { onOpenOrg: (id: string) => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<FeedbackKind | "all">("all");
  const [status, setStatus] = useState<FeedbackStatus | "open">("open");
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const list = useQuery({
    queryKey: ["platform", "feedback", kind, status],
    queryFn: () => fetchPlatformFeedback({ kind: kind === "all" ? undefined : kind, status }),
  });
  const summary = useQuery({
    queryKey: ["platform", "opinions", days],
    queryFn: () => fetchPlatformOpinionSummary(days),
  });
  const update = useMutation({
    mutationFn: ({ id, s }: { id: string; s: FeedbackStatus }) => updatePlatformFeedback(id, { status: s }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["platform", "feedback"] }),
    onError: (e: Error) => toast.error(e.message),
  });
  const d = list.data;

  return (
    <div className="pc-opinions" data-feedback-panel>
      <section className="pc-panel" data-opinion-summary>
        <div className="pc-panel__head">
          <h2>Cómo nos califican</h2>
          <div className="seg" role="tablist" aria-label="Periodo">
            {PERIODS.map((p) => (
              <button key={p} type="button" role="tab" aria-selected={days === p} onClick={() => setDays(p)}>
                {p} días
              </button>
            ))}
          </div>
        </div>
        <OpinionSummary s={summary.data} loading={summary.isPending} />
      </section>

      <section className="pc-panel">
        <div className="pc-panel__head">
          <h2>Lo que nos escriben</h2>
          <span className="pc-muted" style={{ fontSize: 12.5 }}>
            {d ? `${d.newCount} sin leer · ${d.opinions} opiniones en total` : "Opiniones, errores y sugerencias"}
          </span>
        </div>
        <div className="pc-filters">
          <label>
            Tipo{" "}
            <select className="field" value={kind} onChange={(e) => setKind(e.target.value as FeedbackKind | "all")}>
              <option value="all">Todos</option>
              {feedbackKinds.map((k) => (
                <option key={k} value={k}>{FEEDBACK_KIND_LABEL[k]}</option>
              ))}
            </select>
          </label>
          <label>
            Estado{" "}
            <select className="field" value={status} onChange={(e) => setStatus(e.target.value as FeedbackStatus | "open")}>
              <option value="open">Por atender (nuevos y vistos)</option>
              {feedbackStatuses.map((s) => (
                <option key={s} value={s}>{FEEDBACK_STATUS_LABEL[s]}</option>
              ))}
            </select>
          </label>
        </div>
        {list.isError && <p style={{ color: "var(--danger)" }}>No se pudo cargar.</p>}
        {list.isPending && <div className="skeleton" style={{ height: 80 }} />}
        {d && d.items.length === 0 && <p className="pc-empty">Nada con estos filtros.</p>}
        {d && d.items.length > 0 && (
          <ul className="pc-feedback">
            {d.items.map((f) => (
              <FeedbackItem key={f.id} f={f} onOpenOrg={onOpenOrg} busy={update.isPending} onStatus={(s) => update.mutate({ id: f.id, s })} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function OpinionSummary({ s, loading }: { s: PlatformOpinionSummary | undefined; loading: boolean }) {
  if (loading || !s) return <div className="skeleton" style={{ height: 96 }} />;
  if (s.count === 0) {
    return <p className="pc-empty">Sin opiniones con estrellas en {s.days} días{s.prevCount ? ` (${s.prevCount} en los ${s.days} anteriores)` : ""}.</p>;
  }
  const max = Math.max(...s.stars, 1);
  const delta = s.avg !== null && s.prevAvg !== null ? Math.round((s.avg - s.prevAvg) * 10) / 10 : null;
  return (
    <div className="pc-opinion-sum">
      <div className="pc-opinion-sum__avg">
        <span className="pc-opinion-sum__num">{s.avg?.toFixed(1)}</span>
        <span className="pc-opinion-sum__stars" aria-label={`${s.avg} de 5`}>
          {"★".repeat(Math.round(s.avg ?? 0))}
          <span>{"★".repeat(5 - Math.round(s.avg ?? 0))}</span>
        </span>
        <span className="pc-muted">
          {s.count} {s.count === 1 ? "opinión" : "opiniones"}
          {delta === null
            ? s.prevCount === 0
              ? " · sin datos del periodo anterior"
              : ""
            : delta === 0
              ? " · igual que el periodo anterior"
              : ` · ${delta > 0 ? "▲" : "▼"} ${Math.abs(delta).toFixed(1)} frente a los ${s.days} días anteriores`}
        </span>
      </div>
      <ol className="pc-opinion-sum__bars" aria-label="Reparto por estrellas">
        {[5, 4, 3, 2, 1].map((n) => {
          const c = s.stars[n - 1]!;
          return (
            <li key={n}>
              <span className="pc-opinion-sum__label">{n} ★</span>
              <span className="pc-opinion-sum__track">
                <span className={`pc-opinion-sum__fill${n <= 2 ? " is-low" : ""}`} style={{ width: `${(c / max) * 100}%` }} />
              </span>
              <span className="pc-opinion-sum__count">{c}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function FeedbackItem({ f, onOpenOrg, onStatus, busy }: { f: PlatformFeedback; onOpenOrg: (id: string) => void; onStatus: (s: FeedbackStatus) => void; busy: boolean }) {
  const qc = useQueryClient();
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState("");
  const reply = useMutation({
    mutationFn: () => replyPlatformFeedback(f.id, text.trim()),
    onSuccess: () => {
      toast.success("Respuesta enviada por su chat de soporte");
      setReplying(false);
      setText("");
      void qc.invalidateQueries({ queryKey: ["platform", "feedback"] });
      void qc.invalidateQueries({ queryKey: ["platform", "support"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <li className={`pc-feedback__item is-${f.kind}${f.status === "new" ? " is-new" : ""}`} data-feedback-id={f.id}>
      <div className="pc-feedback__meta">
        <span className={`pc-feedback__kind is-${f.kind}`}>{FEEDBACK_KIND_LABEL[f.kind]}</span>
        {f.rating !== null && <span className="pc-feedback__stars" aria-label={`${f.rating} de 5`}>{"★".repeat(f.rating)}<span>{"★".repeat(5 - f.rating)}</span></span>}
        <button type="button" className="pc-th" style={{ color: "var(--accent-text)" }} onClick={() => onOpenOrg(f.orgId)}>
          {f.orgName}
        </button>
        <span className="pc-muted">{f.userName ?? f.userEmail ?? "—"}</span>
        <span className="pc-muted" title={f.createdAt}>{dateTime(f.createdAt)}</span>
        {f.pagePath && <code className="pc-feedback__page" title={f.userAgent ?? undefined}>{f.pagePath}</code>}
      </div>
      {f.message ? <p className="pc-feedback__msg">{f.message}</p> : <p className="pc-feedback__msg pc-muted">Sin comentario.</p>}
      {f.reply && (
        <p className="pc-feedback__reply" data-feedback-reply>
          <span className="pc-muted">Respondida {f.repliedAt ? dateTime(f.repliedAt) : ""}:</span> {f.reply}
        </p>
      )}
      {replying && (
        <form
          className="pc-feedback__reply-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) reply.mutate();
          }}
        >
          <textarea
            className="field"
            rows={3}
            autoFocus
            maxLength={SUPPORT_TEXT_MAX}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`Le llega a ${f.userName ?? f.userEmail ?? "esta persona"} en su chat de soporte, con su opinión citada.`}
            aria-label="Respuesta"
          />
          <div className="pc-feedback__actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReplying(false)}>Cancelar</button>
            <button type="submit" className="btn btn-primary btn-sm" disabled={!text.trim() || reply.isPending}>
              {reply.isPending ? "Enviando…" : "Enviar por su chat"}
            </button>
          </div>
        </form>
      )}
      <div className="pc-feedback__actions">
        <span className="pc-muted">{FEEDBACK_STATUS_LABEL[f.status]}</span>
        {!replying && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!f.userId}
            title={f.userId ? "La respuesta le llega por el chat de soporte de su panel" : "Esa persona ya no está en Driony"}
            onClick={() => setReplying(true)}
            data-feedback-reply-open
          >
            {f.reply ? "Responder otra vez" : "Responder"}
          </button>
        )}
        {f.status !== "seen" && f.status !== "done" && (
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onStatus("seen")}>Marcar visto</button>
        )}
        {f.status !== "done" ? (
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => onStatus("done")}>Resuelto</button>
        ) : (
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onStatus("new")}>Reabrir</button>
        )}
      </div>
    </li>
  );
}
