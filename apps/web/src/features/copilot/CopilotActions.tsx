"use client";

import { useEffect, useRef, useState, type MutableRefObject } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import type { CopilotActionType, CopilotChoice, CopilotProposal } from "@crm/shared";
import { runCopilotAction, undoCopilotAction } from "@/lib/bff";
import { NavIcon, type IconName } from "@/components/NavIcons";
import { useT } from "@/i18n/I18nProvider";
import type { MessageKey } from "@/i18n/translate";

/** Qué pasó con una acción de la tarjeta. */
export type RowState =
  | { status: "ok"; undo: string | null; undoUntil: string | null; undoError?: string }
  | { status: "error"; error: string }
  | { status: "undone" };

/** El estado de una tarjeta. Viaja con el hilo (se guarda en la pestaña): navegar no lo pierde. */
export interface CardState {
  /** Las que la persona dejó marcadas; al principio, todas. */
  picked: boolean[];
  /** Lo que pasó con cada una; null = todavía nada. */
  rows: (RowState | null)[];
  cancelled?: boolean;
}

export function newCard(count: number): CardState {
  return { picked: Array<boolean>(count).fill(true), rows: Array<RowState | null>(count).fill(null) };
}

/** ¿La tarjeta ya no espera nada de la persona? Cancelada, o con todo lo que dejó marcado ya hecho (bien o mal). */
export function cardSettled(card: CardState): boolean {
  if (card.cancelled) return true;
  return card.rows.some((r) => r !== null) && card.rows.every((r, i) => r !== null || card.picked[i] === false);
}

/** Lo que pasó con la tarjeta, dicho al modelo en la siguiente pregunta: que no vuelva a proponer lo ya hecho. */
export function cardNote(card: CardState | undefined): string {
  if (!card) return "";
  if (card.cancelled) return "\n\n(Tarjeta: la persona canceló, no se cambió nada.)";
  const ok = card.rows.filter((r) => r?.status === "ok").length;
  const undone = card.rows.filter((r) => r?.status === "undone").length;
  const failed = card.rows.filter((r) => r?.status === "error").length;
  if (!ok && !undone && !failed) return "\n\n(Tarjeta: todavía sin confirmar; no se ha cambiado nada.)";
  const parts = [
    ok ? `${ok} ${ok === 1 ? "acción hecha" : "acciones hechas"}` : "",
    undone ? `${undone} ${undone === 1 ? "deshecha" : "deshechas"}` : "",
    failed ? `${failed} que no se ${failed === 1 ? "pudo" : "pudieron"} hacer` : "",
  ].filter(Boolean);
  return `\n\n(Tarjeta: la persona confirmó. Resultado: ${parts.join(", ")}.)`;
}

const KIND: Record<CopilotActionType, { label: MessageKey; icon: IconName }> = {
  move_deal: { label: "adminCopilot.actMoveDeal", icon: "pipeline" },
  create_deal: { label: "adminCopilot.actCreateDeal", icon: "plus" },
  assign_chat: { label: "adminCopilot.actAssign", icon: "user" },
  tag_contact: { label: "adminCopilot.actTags", icon: "tag" },
  add_note: { label: "adminCopilot.actNote", icon: "note" },
  save_draft: { label: "adminCopilot.actDraft", icon: "reply" },
  book: { label: "adminCopilot.actBook", icon: "calendar" },
};

/** Un Enter recién llegada la tarjeta suele ser el de la pregunta anterior: no cuenta como confirmación. */
const ENTER_GRACE_MS = 600;

/**
 * La tarjeta de lo que el Copiloto propone hacer: cada cambio con su antes y
 * su después, un botón para hacerlos (se marcan uno por uno según terminan) y
 * «Deshacer» durante un par de minutos. El Copiloto nunca cambia nada: esto es
 * lo que la persona confirma, y el servidor lo vuelve a comprobar al hacerlo.
 */
export function CopilotActionsCard({
  proposals,
  card,
  onChange,
  onNavigate,
  confirmRef,
}: {
  proposals: CopilotProposal[];
  card: CardState;
  onChange: (next: CardState) => void;
  onNavigate: () => void;
  /** Solo en la última respuesta: el Enter del cuadro de escribir, vacío, confirma esta tarjeta. */
  confirmRef?: MutableRefObject<(() => void) | null>;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [running, setRunning] = useState<number | null>(null);
  const [busy, setBusy] = useState<"run" | "undo" | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const alive = useRef(true);
  const shownAt = useRef(Date.now());

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const many = proposals.length > 1;
  const touched = card.rows.some((r) => r !== null);
  const pending = !card.cancelled && !touched;
  const pickedIdx = proposals.map((_, i) => i).filter((i) => card.picked[i] !== false);
  const failedIdx = proposals.map((_, i) => i).filter((i) => card.rows[i]?.status === "error");
  const undoable = proposals
    .map((_, i) => i)
    .filter((i) => {
      const r = card.rows[i];
      return r?.status === "ok" && !!r.undo && !!r.undoUntil && Date.parse(r.undoUntil) > now;
    });
  const okCount = card.rows.filter((r) => r?.status === "ok").length;
  const undoneCount = card.rows.filter((r) => r?.status === "undone").length;

  // «Deshacer» desaparece solo cuando deja de valer.
  const nextExpiry = Math.min(
    ...card.rows.map((r) => (r?.status === "ok" && r.undo && r.undoUntil ? Date.parse(r.undoUntil) : Infinity)).filter((x) => x > now),
    Infinity,
  );
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const id = setTimeout(() => setNow(Date.now()), Math.max(0, nextExpiry - Date.now()) + 50);
    return () => clearTimeout(id);
  }, [nextExpiry]);

  async function run(indexes: number[]) {
    if (busy || !indexes.length) return;
    setBusy("run");
    let state = card;
    for (const i of indexes) {
      // La pantalla cambió a mitad: lo que falta se queda sin hacer y a la vista.
      if (!alive.current) return;
      setRunning(i);
      let row: RowState;
      try {
        const r = await runCopilotAction(proposals[i]!.action);
        row = { status: "ok", undo: r.undo, undoUntil: r.undoUntil };
      } catch (e) {
        row = { status: "error", error: (e as Error).message };
      }
      state = { ...state, rows: state.rows.map((x, k) => (k === i ? row : x)) };
      onChange(state);
      // Lo que está detrás (la bandeja, el embudo, el chat) se pone al día al momento.
      void queryClient.invalidateQueries();
    }
    if (!alive.current) return;
    setRunning(null);
    setBusy(null);
    setNow(Date.now());
  }

  async function undoAll() {
    if (busy || !undoable.length) return;
    setBusy("undo");
    let state = card;
    // Al revés de como se hicieron.
    for (const i of [...undoable].reverse()) {
      if (!alive.current) return;
      const r = state.rows[i];
      if (r?.status !== "ok" || !r.undo) continue;
      setRunning(i);
      let row: RowState;
      try {
        await undoCopilotAction(r.undo);
        row = { status: "undone" };
      } catch (e) {
        row = { status: "ok", undo: null, undoUntil: null, undoError: (e as Error).message };
      }
      state = { ...state, rows: state.rows.map((x, k) => (k === i ? row : x)) };
      onChange(state);
      void queryClient.invalidateQueries();
    }
    if (!alive.current) return;
    setRunning(null);
    setBusy(null);
  }

  const confirm = () => void run(pickedIdx);

  // El Enter del cuadro de escribir (vacío) confirma la tarjeta que está esperando.
  const canConfirm = pending && !busy && pickedIdx.length > 0;
  useEffect(() => {
    if (!confirmRef) return;
    confirmRef.current = canConfirm
      ? () => {
          if (Date.now() - shownAt.current >= ENTER_GRACE_MS) confirm();
        }
      : null;
    return () => {
      confirmRef.current = null;
    };
  });

  const doLabel = !many
    ? t("adminCopilot.actDo")
    : pickedIdx.length === proposals.length
      ? t("adminCopilot.actDoAll", { n: proposals.length })
      : t("adminCopilot.actDoSome", { n: pickedIdx.length, total: proposals.length });

  const title = card.cancelled
    ? t("adminCopilot.actCancelled")
    : busy === "run"
      ? t("adminCopilot.actRunning")
      : busy === "undo"
        ? t("adminCopilot.actUndoing")
        : pending
          ? t(many ? "adminCopilot.actTitle" : "adminCopilot.actTitleOne")
          : okCount === 0 && undoneCount > 0
            ? t("adminCopilot.actUndone")
            : failedIdx.length && !okCount
              ? t("adminCopilot.actFailed")
              : failedIdx.length
                ? t("adminCopilot.actPartial")
                : t("adminCopilot.actDone");

  return (
    <section
      className="copilot-card"
      data-copilot-card={card.cancelled ? "cancelled" : busy ? busy : pending ? "pending" : "done"}
      aria-label={t("adminCopilot.actTitle")}
    >
      <h3 className="copilot-card__title">{title}</h3>
      <ul className="copilot-card__list">
        {proposals.map((p, i) => {
          const row = card.rows[i] ?? null;
          const isRunning = running === i;
          const unpicked = card.picked[i] === false;
          // Sin hacer: se canceló, se terminó sin ella, o la persona la desmarcó.
          const skipped = !row && !isRunning && (!!card.cancelled || (touched && !busy) || ((touched || busy === "run") && unpicked));
          const status = isRunning ? "running" : row ? row.status : skipped ? "skipped" : "idle";
          const kind = KIND[p.action.type];
          const body = (
            <>
              <span className="copilot-card__kind">
                <NavIcon name={kind.icon} size={12} />
                {t(kind.label)}
              </span>
              <span className="copilot-card__subject">{p.subject}</span>
              <Change p={p} unassigned={t("adminCopilot.actUnassigned")} />
              {p.text && <span className="copilot-card__text">{p.text}</span>}
              {p.detail && <span className="copilot-card__detail">{p.detail}</span>}
              {p.warning && (
                <span className="copilot-card__warning">
                  <NavIcon name="alert" size={13} />
                  <span>{p.warning}</span>
                </span>
              )}
            </>
          );
          return (
            <li key={i} className="copilot-card__row" data-status={status} data-copilot-action={p.action.type}>
              <span className="copilot-card__mark" aria-hidden={status !== "idle" || !many}>
                {status === "running" ? (
                  <span className="copilot-card__spin" />
                ) : status === "ok" ? (
                  <NavIcon name="check" size={14} />
                ) : status === "error" ? (
                  <NavIcon name="x" size={14} />
                ) : status === "undone" ? (
                  <NavIcon name="arrow-left" size={13} />
                ) : many && pending ? (
                  <input
                    id={`copilot-act-${shownAt.current}-${i}`}
                    type="checkbox"
                    checked={card.picked[i] !== false}
                    disabled={!!busy}
                    aria-label={`${t(kind.label)}: ${p.subject}`}
                    onChange={(e) => onChange({ ...card, picked: card.picked.map((x, k) => (k === i ? e.target.checked : x)) })}
                  />
                ) : (
                  <span className="copilot-card__dot" />
                )}
              </span>
              <div className="copilot-card__body">
                {many && pending ? <label htmlFor={`copilot-act-${shownAt.current}-${i}`}>{body}</label> : body}
                {row?.status === "error" && <span className="copilot-card__error">{row.error}</span>}
                {row?.status === "ok" && row.undoError && <span className="copilot-card__error">{row.undoError}</span>}
                {row?.status === "undone" && <span className="copilot-card__detail">{t("adminCopilot.actRowUndone")}</span>}
                {skipped && !card.cancelled && <span className="copilot-card__detail">{t("adminCopilot.actRowSkipped")}</span>}
                {/* Solo donde el resultado vive en el chat: la nota y el borrador. */}
                {p.link && row?.status === "ok" && (p.action.type === "save_draft" || p.action.type === "add_note") && (
                  <Link className="copilot-card__link" href={p.link} onClick={onNavigate}>
                    {t("adminCopilot.actOpenChat")}
                  </Link>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {pending && (
        <div className="copilot-card__foot">
          <button type="button" className="btn btn-primary btn-sm" data-copilot-confirm disabled={!canConfirm} onClick={confirm}>
            {busy === "run" ? <span className="copilot-card__spin" /> : <NavIcon name="check" size={13} />}
            {doLabel}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" data-copilot-cancel disabled={!!busy} onClick={() => onChange({ ...card, cancelled: true })}>
            {t("adminCopilot.actCancel")}
          </button>
          {confirmRef && <span className="copilot-card__enter">{t("adminCopilot.actEnter")}</span>}
        </div>
      )}
      {!pending && !card.cancelled && (
        <div className="copilot-card__foot" role="status">
          <span className="copilot-card__summary">
            {[
              okCount ? t(okCount === 1 ? "adminCopilot.actOkOne" : "adminCopilot.actOkMany", { n: okCount }) : "",
              undoneCount ? t(undoneCount === 1 ? "adminCopilot.actUndoneOne" : "adminCopilot.actUndoneMany", { n: undoneCount }) : "",
              failedIdx.length ? t(failedIdx.length === 1 ? "adminCopilot.actFailOne" : "adminCopilot.actFailMany", { n: failedIdx.length }) : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {undoable.length > 0 && (
            <button type="button" className="btn btn-ghost btn-sm" data-copilot-undo disabled={!!busy} onClick={() => void undoAll()}>
              {t("adminCopilot.actUndo")}
            </button>
          )}
          {failedIdx.length > 0 && !busy && (
            <button type="button" className="btn btn-ghost btn-sm" data-copilot-retry onClick={() => void run(failedIdx)}>
              {t("adminCopilot.retry")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** El cambio a la vista: antes → después, o lo que se crea, o las etiquetas que entran y salen. */
function Change({ p, unassigned }: { p: CopilotProposal; unassigned: string }) {
  const a = p.action;
  if (a.type === "tag_contact") {
    return (
      <span className="copilot-card__tags">
        {a.add.map((n) => (
          <span key={`+${n}`} className="copilot-card__tag" data-op="add">
            + {n}
          </span>
        ))}
        {a.remove.map((n) => (
          <span key={`-${n}`} className="copilot-card__tag" data-op="remove">
            − {n}
          </span>
        ))}
      </span>
    );
  }
  if (a.type === "move_deal" || a.type === "assign_chat") {
    return (
      <span className="copilot-card__change">
        <span className="copilot-card__from">{p.from ?? unassigned}</span>
        <NavIcon name="arrow-right" size={13} />
        <span className="copilot-card__to">{p.to ?? unassigned}</span>
      </span>
    );
  }
  return p.to ? (
    <span className="copilot-card__change">
      <span className="copilot-card__to">{p.to}</span>
    </span>
  ) : null;
}

/** Cuando el Copiloto duda entre varios: las opciones, para responder con un toque. */
export function CopilotChoices({ choices, onPick, disabled }: { choices: CopilotChoice[]; onPick: (c: CopilotChoice) => void; disabled?: boolean }) {
  // Opciones cortas y sin detalle (horas, etapas): en fila, no una debajo de otra.
  const compact = choices.every((c) => !c.hint && c.label.length <= 22);
  return (
    <div className="copilot-choices" data-copilot-choices={compact ? "compact" : "list"}>
      {choices.map((c) => (
        <button key={c.send} type="button" className="copilot-choices__item" disabled={disabled} onClick={() => onPick(c)}>
          <span>{c.label}</span>
          {c.hint && <small>{c.hint}</small>}
        </button>
      ))}
    </div>
  );
}
