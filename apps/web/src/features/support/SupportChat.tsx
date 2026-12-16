"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SUPPORT_TEXT_MAX, type SupportMessageDto, type SupportThreadDto, type SupportUnreadDto } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { useLocale, useT } from "@/i18n/I18nProvider";
import { fetchSupportThread, markSupportRead, sendSupportMessage } from "@/lib/bff";

const THREAD_KEY = ["support", "thread"] as const;

/**
 * El chat de soporte de la app: la persona escribe y una persona del equipo de
 * Driony le responde aquí mismo (desde la Bandeja de la cuenta de soporte).
 * Se abre desde el «?» de la cabecera. Llega en vivo por «support.changed»;
 * mientras está abierto, además, se vuelve a pedir cada 30 s por si la
 * conexión en vivo se cortó.
 */
export function SupportChat({ onClose }: { onClose: () => void }) {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const thread = useQuery({ queryKey: THREAD_KEY, queryFn: () => fetchSupportThread(), refetchInterval: 30_000 });
  const [older, setOlder] = useState<SupportMessageDto[]>([]);
  const [olderMore, setOlderMore] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [text, setText] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  /** Altura antes de añadir mensajes antiguos: para no mover lo que se está leyendo. */
  const keepFrom = useRef<number | null>(null);

  const messages = useMemo(() => {
    const byId = new Map<string, SupportMessageDto>();
    for (const m of [...older, ...(thread.data?.messages ?? [])]) byId.set(m.id, m);
    return [...byId.values()];
  }, [older, thread.data]);
  const hasMore = olderMore ?? thread.data?.hasMore ?? false;
  const lastId = messages[messages.length - 1]?.id;
  const lastInId = [...messages].reverse().find((m) => m.direction === "in")?.id;

  // Lo nuevo del equipo queda leído al verlo (y se apaga el número del «?»).
  const unread = thread.data?.unread ?? 0;
  useEffect(() => {
    if (unread <= 0) return;
    // El número se apaga al instante; si el servidor falla, vuelve con la próxima consulta.
    qc.setQueryData<SupportUnreadDto>(["support", "unread"], { unread: 0 });
    markSupportRead()
      .then(() => {
        qc.setQueryData<SupportThreadDto>(THREAD_KEY, (prev) => (prev ? { ...prev, unread: 0 } : prev));
        void qc.invalidateQueries({ queryKey: ["support", "unread"] });
      })
      .catch(() => void qc.invalidateQueries({ queryKey: ["support", "unread"] }));
  }, [unread, qc]);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Un mensaje nuevo abajo: bajar hasta él.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastId]);

  // Mensajes antiguos arriba: quedarse donde se estaba leyendo.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || keepFrom.current === null) return;
    el.scrollTop = el.scrollHeight - keepFrom.current;
    keepFrom.current = null;
  }, [older.length]);

  const send = useMutation({
    mutationFn: (body: string) => sendSupportMessage(body),
    onSuccess: (m) => {
      setText("");
      setSendError(null);
      qc.setQueryData<SupportThreadDto>(THREAD_KEY, (prev) => (prev ? { ...prev, messages: [...prev.messages, m] } : prev));
      void qc.invalidateQueries({ queryKey: THREAD_KEY });
      inputRef.current?.focus();
    },
    onError: (e: Error) => setSendError(e.message),
  });

  function submit() {
    const body = text.trim();
    if (!body || send.isPending) return;
    send.mutate(body);
  }

  async function loadOlder() {
    const first = messages[0];
    if (!first || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await fetchSupportThread(first.id);
      keepFrom.current = listRef.current?.scrollHeight ?? null;
      setOlder((prev) => [...page.messages, ...prev]);
      setOlderMore(page.hasMore);
    } catch {
      /* se puede volver a pulsar */
    } finally {
      setLoadingOlder(false);
    }
  }

  const dayOf = (iso: string) => new Date(iso).toDateString();
  const dayLabel = (iso: string) => {
    const d = new Date(iso);
    const today = new Date();
    const yesterday = new Date(today.getTime() - 86_400_000);
    if (d.toDateString() === today.toDateString()) return t("support.today");
    if (d.toDateString() === yesterday.toDateString()) return t("support.yesterday");
    return d.toLocaleDateString(locale, { day: "numeric", month: "long" });
  };
  const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  const statusOf = (m: SupportMessageDto) =>
    m.status === "read" ? t("support.statusRead") : m.status === "delivered" ? t("support.statusDelivered") : t("support.statusPending");

  const data = thread.data;
  return (
    <section className="support-chat" role="dialog" aria-label={t("support.title")} data-support-chat>
      <header className="support-chat__head">
        <span className="support-chat__mark" aria-hidden="true">
          <NavIcon name="question" size={16} />
        </span>
        <div className="support-chat__titles">
          <h2>{t("support.title")}</h2>
          <p>{t("support.subtitle")}</p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t("common.close")}>
          <NavIcon name="x" size={16} />
        </button>
      </header>

      {data?.desk ? (
        <div className="support-chat__empty" data-support-desk>
          <strong>{t("support.deskTitle")}</strong>
          <p>{t("support.deskBody")}</p>
          <Link className="btn btn-primary btn-sm" href="/" onClick={onClose}>
            {t("support.deskLink")}
          </Link>
        </div>
      ) : (
        <>
          <div className="support-chat__list" ref={listRef} aria-live="polite">
            {thread.isLoading && <p className="support-chat__note">{t("common.loading")}</p>}
            {thread.isError && !data && (
              <div className="support-chat__note">
                {t("support.loadError")}{" "}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => void thread.refetch()}>
                  {t("support.retry")}
                </button>
              </div>
            )}
            {hasMore && (
              <button type="button" className="support-chat__earlier" onClick={() => void loadOlder()} disabled={loadingOlder}>
                {loadingOlder ? t("support.loadingEarlier") : t("support.earlier")}
              </button>
            )}
            {data && messages.length === 0 && !send.isPending && (
              <div className="support-chat__empty">
                <strong>{t("support.emptyTitle")}</strong>
                <p>{t("support.emptyBody")}</p>
              </div>
            )}
            {messages.map((m, i) => {
              const newDay = i === 0 || dayOf(messages[i - 1]!.createdAt) !== dayOf(m.createdAt);
              return (
                <div key={m.id} className="support-chat__row">
                  {newDay && <div className="support-chat__day">{dayLabel(m.createdAt)}</div>}
                  <div className={`support-msg is-${m.direction === "in" ? "mine" : "team"}`} data-support-msg={m.direction} data-status={m.status}>
                    {m.direction === "out" && <span className="support-msg__who">{t("support.team")}</span>}
                    <p>{m.text}</p>
                    <span className="support-msg__meta">
                      {timeOf(m.createdAt)}
                      {m.id === lastInId && <> · {statusOf(m)}</>}
                    </span>
                  </div>
                </div>
              );
            })}
            {send.isPending && send.variables && (
              <div className="support-chat__row">
                <div className="support-msg is-mine is-sending">
                  <p>{send.variables}</p>
                  <span className="support-msg__meta">{t("support.sending")}</span>
                </div>
              </div>
            )}
          </div>

          {data && !data.available && <p className="support-chat__banner">{t("support.notReady")}</p>}

          <form
            className="support-chat__composer"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            {sendError && (
              <p className="support-chat__error" role="alert">
                {sendError}
              </p>
            )}
            <div className="support-chat__field">
              <textarea
                ref={inputRef}
                value={text}
                rows={2}
                maxLength={SUPPORT_TEXT_MAX}
                placeholder={t("support.placeholder")}
                aria-label={t("support.placeholder")}
                onChange={(e) => {
                  setText(e.target.value);
                  if (sendError) setSendError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    submit();
                  }
                }}
              />
              <button
                type="submit"
                className="btn btn-primary support-chat__send"
                disabled={!text.trim() || send.isPending}
                aria-label={t("support.send")}
                title={t("support.send")}
              >
                <NavIcon name="send" size={16} />
              </button>
            </div>
            <small className="support-chat__hint">{t("support.enterHint")}</small>
          </form>
        </>
      )}
    </section>
  );
}
