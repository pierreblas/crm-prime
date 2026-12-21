"use client";

import { isValidElement, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AdminCopilotReply, CopilotChoice, CopilotProposal } from "@crm/shared";
import { askAdminCopilot } from "@/lib/bff";
import { NavIcon } from "@/components/NavIcons";
import { useRealtimeCtx } from "@/components/RealtimeProvider";
import { useT } from "@/i18n/I18nProvider";
import type { MessageKey } from "@/i18n/translate";
import { CopilotActionsCard, CopilotChoices, cardNote, newCard, type CardState } from "./CopilotActions";
import { COPILOT_DRAFT_EVENT } from "./draftEvent";
import { useAiStatus } from "./useAiStatus";

type Turn = {
  role: "user" | "assistant";
  content: string;
  /** Lo que se ve en vez de `content`: al elegir una opción se enseña el nombre y viaja también su chat. */
  shown?: string;
  /** Lo que consultó para responder (documentos, datos de la cuenta). */
  consulted?: string[];
  /** Lo que propone hacer y cómo va su tarjeta (confirmada, cancelada, deshecha). */
  actions?: CopilotProposal[];
  card?: CardState;
  /** Cuando duda entre varios: las opciones, para responder con un toque. */
  choices?: CopilotChoice[];
  simulated?: boolean;
  /** Un error al preguntar: se enseña, pero no viaja como historial. */
  failed?: boolean;
};

// AppShell se monta de nuevo con cada pantalla: el hilo y si estaba abierto
// se guardan en la pestaña para que navegar desde un enlace no lo borre.
const STORE = "driony.adminCopilot";
const MAX_TURNS = 40;
/** Los bloques ```mensaje de una respuesta son mensajes para el cliente, listos para enviar. */
const DRAFT_LANG = "language-mensaje";

/** Con qué empezar, según quién pregunta: un vendedor vende; un administrador, además, configura. */
const EXAMPLES: Record<"admin" | "seller", readonly MessageKey[]> = {
  seller: ["adminCopilot.exToday", "adminCopilot.exDrafts", "adminCopilot.exStalled", "adminCopilot.exMonth", "adminCopilot.exWindow"],
  admin: ["adminCopilot.exTeamToday", "adminCopilot.exDrafts", "adminCopilot.exTeamMonth", "adminCopilot.exProblems", "adminCopilot.exSetup"],
};

function load(): { open: boolean; turns: Turn[] } | null {
  try {
    const raw = sessionStorage.getItem(STORE);
    if (!raw) return null;
    const s = JSON.parse(raw) as { open?: unknown; turns?: unknown };
    return {
      open: s.open === true,
      turns: Array.isArray(s.turns) ? (s.turns as Turn[]).slice(-MAX_TURNS) : [],
    };
  } catch {
    return null;
  }
}

function save(state: { open: boolean; turns: Turn[] }) {
  try {
    sessionStorage.setItem(STORE, JSON.stringify(state));
  } catch {
    /* sin almacenamiento (modo privado): el hilo dura lo que la pantalla */
  }
}

function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/**
 * El Copiloto: el botón de la cabecera y su panel lateral, para todo el
 * equipo. Ayuda a vender (a quién atender, qué responder, cómo va el mes) y a
 * usar Driony; al administrador, además, a configurarlo. No cambia nada por su
 * cuenta: lo que propone hacer sale en una tarjeta que la persona confirma, y
 * lo que escribe para el cliente va como borrador que envía la persona.
 *
 * El panel va en un portal: la cabecera lleva backdrop-filter, que haría de
 * contenedor de un `position: fixed` y lo recortaría a su altura.
 */
export function AdminCopilot({ role }: { role?: string }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: ai } = useAiStatus();
  // El chat abierto en la bandeja: «este cliente» para el copiloto, y adonde va un borrador.
  const { openConversation } = useRealtimeCtx();
  const kind = role === "ADMIN" ? "admin" : "seller";
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const thread = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // La tarjeta que espera confirmación (la de la última respuesta): Enter, con el cuadro vacío, la confirma.
  const confirmCard = useRef<(() => void) | null>(null);

  useEffect(() => {
    const saved = load();
    if (saved) {
      setOpen(saved.open);
      setTurns(saved.turns);
    }
    setMounted(true);
  }, []);

  useEffect(() => {
    if (mounted) save({ open, turns });
  }, [mounted, open, turns]);

  const ask = useMutation({
    mutationFn: (history: Turn[]) =>
      askAdminCopilot({
        messages: history
          .filter((h) => !h.failed)
          .slice(-MAX_TURNS)
          // Con cada respuesta va lo que pasó con su tarjeta: que no vuelva a proponer lo ya hecho.
          .map((h) => ({ role: h.role, content: `${h.content.slice(0, 7800)}${h.role === "assistant" && h.actions?.length ? cardNote(h.card) : ""}` })),
        path: `${window.location.pathname}${window.location.search}`,
        ...(openConversation ? { conversationId: openConversation } : {}),
        timeZone: browserTimeZone(),
      }),
    onSuccess: (r: AdminCopilotReply) => {
      setTurns((prev) => [
        ...prev,
        {
          role: "assistant",
          content: r.reply,
          consulted: r.consulted,
          simulated: r.provider === "fake",
          ...(r.actions?.length ? { actions: r.actions, card: newCard(r.actions.length) } : {}),
          ...(r.choices?.length ? { choices: r.choices } : {}),
        },
      ]);
      // Cada pregunta gasta tokens: el medidor de la cabecera cambió.
      void queryClient.invalidateQueries({ queryKey: ["ai-status"] });
    },
    onError: (e) => setTurns((prev) => [...prev, { role: "assistant", content: (e as Error).message, failed: true }]),
  });

  useEffect(() => {
    const el = thread.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [turns, ask.isPending, open]);

  useEffect(() => {
    if (open && mounted) input.current?.focus();
  }, [open, mounted]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  function send(text: string, shown?: string) {
    const q = text.trim();
    if (!q || ask.isPending) return;
    const next: Turn[] = [...turns.filter((h) => !h.failed), { role: "user", content: q, ...(shown ? { shown } : {}) }];
    setTurns(next);
    setDraft("");
    if (input.current) input.current.style.height = "";
    ask.mutate(next);
  }

  // Reintentar: la última pregunta sin respuesta (falló, o se navegó antes de que llegara).
  function retry() {
    const next = turns.filter((h) => !h.failed);
    setTurns(next);
    ask.mutate(next);
  }

  // En el móvil el panel tapa la pantalla: al seguir un enlace se cierra para verla.
  function onNavigate() {
    if (window.matchMedia("(max-width: 640px)").matches) setOpen(false);
  }

  // El borrador pasa al cuadro de mensaje del chat abierto; enviarlo es cosa de la persona.
  function sendToChat(text: string) {
    window.dispatchEvent(new CustomEvent(COPILOT_DRAFT_EVENT, { detail: { text } }));
    onNavigate();
  }

  const last = turns[turns.length - 1];
  const unanswered = !ask.isPending && last?.role === "user";
  // Con un chat abierto, lo primero que se ofrece es ayudar con ese cliente.
  const examples: readonly MessageKey[] = openConversation
    ? ["adminCopilot.exThisChat", "adminCopilot.exThisChatNote", ...EXAMPLES[kind].slice(0, 3)]
    : EXAMPLES[kind];
  const usesKey = ai?.source === "own" || ai?.source === "platform";

  const panel = (
    <aside
      id="admin-copilot"
      className="admin-copilot"
      role="dialog"
      aria-modal="false"
      aria-label={t("adminCopilot.title")}
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
    >
      <header className="admin-copilot__head">
        <span className="admin-copilot__title">
          <NavIcon name="sparkles" size={16} />
          {t("adminCopilot.title")}
        </span>
        <span className="admin-copilot__actions">
          {turns.length > 0 && (
            <button
              type="button"
              className="icon-btn"
              title={t("adminCopilot.newChat")}
              aria-label={t("adminCopilot.newChat")}
              disabled={ask.isPending}
              onClick={() => {
                setTurns([]);
                input.current?.focus();
              }}
            >
              <NavIcon name="pencil" size={15} />
            </button>
          )}
          <button type="button" className="icon-btn" title={t("adminCopilot.close")} aria-label={t("adminCopilot.close")} onClick={close}>
            <NavIcon name="x" size={15} />
          </button>
        </span>
      </header>

      <div ref={thread} className="admin-copilot__thread" aria-live="polite">
        {turns.length === 0 ? (
          <div className="admin-copilot__empty">
            <p>{t(kind === "admin" ? "adminCopilot.introAdmin" : "adminCopilot.introSeller")}</p>
            <span className="admin-copilot__try">{t("adminCopilot.tryWith")}</span>
            <div className="admin-copilot__examples">
              {examples.map((k) => (
                <button key={k} type="button" className="admin-copilot__example" onClick={() => send(t(k))}>
                  {t(k)}
                </button>
              ))}
            </div>
            <p className="admin-copilot__note">
              <NavIcon name="check" size={12} />
              {t("adminCopilot.confirmNote")}
            </p>
            {ai?.ready && (
              <p className="admin-copilot__note">
                <NavIcon name="sparkles" size={12} />
                {t(usesKey ? "adminCopilot.costKey" : "adminCopilot.costTokens")}
              </p>
            )}
          </div>
        ) : (
          turns.map((turn, i) =>
            turn.role === "user" ? (
              <div key={i} className="admin-copilot__q">
                {turn.shown ?? turn.content}
              </div>
            ) : turn.failed ? (
              <div key={i} className="admin-copilot__error" role="alert">
                <span>{turn.content}</span>
                {i === turns.length - 1 && (
                  <button type="button" className="admin-copilot__retry" onClick={retry} disabled={ask.isPending}>
                    {t("adminCopilot.retry")}
                  </button>
                )}
              </div>
            ) : (
              <div key={i} className="admin-copilot__a">
                <Markdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    a: ({ href, children }) => <CopilotLink href={href} onNavigate={onNavigate}>{children}</CopilotLink>,
                    pre: ({ children }) =>
                      isDraft(children) ? (
                        <DraftMessage text={textOf(children)} onUse={openConversation ? sendToChat : undefined} />
                      ) : (
                        <pre>{children}</pre>
                      ),
                  }}
                >
                  {turn.content}
                </Markdown>
                {turn.actions?.length && turn.card ? (
                  <CopilotActionsCard
                    proposals={turn.actions}
                    card={turn.card}
                    onChange={(card) => setTurns((prev) => prev.map((x, k) => (k === i ? { ...x, card } : x)))}
                    onNavigate={onNavigate}
                    confirmRef={i === turns.length - 1 && !ask.isPending ? confirmCard : undefined}
                  />
                ) : null}
                {turn.choices?.length && i === turns.length - 1 ? (
                  <CopilotChoices choices={turn.choices} disabled={ask.isPending} onPick={(c) => send(c.send, c.label)} />
                ) : null}
                {!!turn.consulted?.length && (
                  <div className="admin-copilot__consulted">
                    <span>{t("adminCopilot.consulted")}</span>
                    {turn.consulted.map((c) => (
                      <span key={c} className="admin-copilot__chip">
                        {c}
                      </span>
                    ))}
                  </div>
                )}
                {turn.simulated && <p className="admin-copilot__simulated">{t("adminCopilot.simulated")}</p>}
              </div>
            ),
          )
        )}
        {ask.isPending && (
          <div className="admin-copilot__thinking">
            <span className="admin-copilot__dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            {t("adminCopilot.thinking")}
          </div>
        )}
        {unanswered && (
          <button type="button" className="admin-copilot__retry" onClick={retry}>
            {t("adminCopilot.retry")}
          </button>
        )}
      </div>

      <form
        className="admin-copilot__composer"
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
      >
        <textarea
          ref={input}
          rows={1}
          value={draft}
          maxLength={4000}
          placeholder={t("adminCopilot.placeholder")}
          aria-label={t("adminCopilot.placeholder")}
          onChange={(e) => {
            setDraft(e.target.value);
            e.target.style.height = "auto";
            e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              // Sin nada escrito y con una tarjeta esperando, Enter es «hazlo».
              if (!draft.trim() && confirmCard.current) confirmCard.current();
              else send(draft);
            }
          }}
        />
        <button
          type="submit"
          className="admin-copilot__send"
          style={{ background: "var(--accent)" }}
          disabled={!draft.trim() || ask.isPending}
          title={t("adminCopilot.send")}
          aria-label={t("adminCopilot.send")}
        >
          <NavIcon name="send" size={15} />
        </button>
      </form>
      <p className="admin-copilot__hint">{t("adminCopilot.hint")}</p>
    </aside>
  );

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="btn btn-soft admin-copilot-trigger"
        aria-expanded={open}
        aria-controls="admin-copilot"
        title={t("adminCopilot.open")}
        aria-label={t("adminCopilot.open")}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <NavIcon name="sparkles" size={16} />
        <span className="admin-copilot-trigger__label">{t("adminCopilot.open")}</span>
      </button>
      {mounted && open && createPortal(panel, document.body)}
    </>
  );
}

/** El texto de lo que hay dentro de un bloque de código de la respuesta. */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return "";
}

/** ¿Es un mensaje para el cliente (```mensaje) y no un bloque de código cualquiera? */
function isDraft(children: ReactNode): boolean {
  const code = Array.isArray(children) ? children[0] : children;
  if (!isValidElement(code)) return false;
  const cls = (code.props as { className?: string }).className ?? "";
  return cls.split(" ").includes(DRAFT_LANG);
}

/**
 * Un mensaje que el copiloto propone para el cliente: se ve como saldrá (con
 * el color de lo que envía el equipo) y se lleva al chat abierto o se copia.
 * Nunca se envía solo.
 */
function DraftMessage({ text: raw, onUse }: { text: string; onUse?: (text: string) => void }) {
  const t = useT();
  const text = raw.replace(/\n+$/, "");
  const [done, setDone] = useState<"used" | "copied" | null>(null);

  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => setDone(null), 2200);
    return () => clearTimeout(id);
  }, [done]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setDone("copied");
    } catch {
      /* sin permiso para el portapapeles: el texto sigue ahí para seleccionarlo */
    }
  }

  return (
    <div className="admin-copilot__draft">
      <span className="admin-copilot__draft-label">{t("adminCopilot.draftLabel")}</span>
      <p className="admin-copilot__draft-text">{text}</p>
      <div className="admin-copilot__draft-actions">
        {onUse && (
          <button
            type="button"
            className="btn btn-soft btn-sm"
            onClick={() => {
              onUse(text);
              setDone("used");
            }}
          >
            <NavIcon name={done === "used" ? "check" : "reply"} size={13} />
            {t(done === "used" ? "adminCopilot.draftUsed" : "adminCopilot.draftUse")}
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={copy}>
          <NavIcon name={done === "copied" ? "check" : "copy"} size={13} />
          {t(done === "copied" ? "adminCopilot.draftCopied" : "adminCopilot.draftCopy")}
        </button>
        <span className="admin-copilot__sr" role="status">
          {done === "used" ? t("adminCopilot.draftUsed") : done === "copied" ? t("adminCopilot.draftCopied") : ""}
        </span>
      </div>
    </div>
  );
}

/**
 * Un enlace a Driony con dominio (el modelo a veces lo añade) se queda en la
 * ruta: cada empresa tiene su subdominio y el dominio inventado sacaría de él.
 */
function appPath(href: string): string {
  try {
    const u = new URL(href);
    if (u.protocol === "https:" && (u.host === window.location.host || /(^|\.)driony\.com$/.test(u.hostname))) {
      return `${u.pathname}${u.search}${u.hash}`;
    }
  } catch {
    /* ya es una ruta */
  }
  return href;
}

/**
 * Enlaces de las respuestas: las pantallas de la app navegan sin recargar,
 * la documentación y lo externo se abren aparte, y lo demás queda en texto.
 */
function CopilotLink({ href: raw, children, onNavigate }: { href?: string; children: ReactNode; onNavigate: () => void }) {
  const href = raw && appPath(raw);
  if (!href) return <>{children}</>;
  if (href.startsWith("/docs")) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  }
  if (href.startsWith("/") && !href.startsWith("//")) {
    return (
      <Link href={href} onClick={onNavigate}>
        {children}
      </Link>
    );
  }
  if (/^https:\/\//.test(href)) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  }
  return <>{children}</>;
}
