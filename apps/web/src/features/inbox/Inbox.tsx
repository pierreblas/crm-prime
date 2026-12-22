"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CONVERSATION_PAGE,
  ConversationStatus,
  conversationCursor,
  phoneLabel,
  type ConversationDto,
  type ConversationFilter,
  type ReplyFilter,
  lastInboundMs,
} from "@crm/shared";
import { fetchAgents, fetchConversations, fetchHandoffCount, fetchMe, fetchSources, fetchStages, fetchTags, setConversationStatus } from "@/lib/bff";
import {
  DateFilter,
  EMPTY_DATE,
  FilterGroup,
  FiltersToggle,
  TagPicker,
  dateBounds,
  isDateActive,
  type DateFilterValue,
} from "@/components/Filters";
import { FILTER_NONE } from "@crm/shared";
import { useInboxSocket } from "@/hooks/useInboxSocket";
import { useRealtimeCtx } from "@/components/RealtimeProvider";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { NavIcon } from "@/components/NavIcons";
import { useT } from "@/i18n/I18nProvider";
import type { MessageKey } from "@/i18n/translate";
import { toast } from "@/lib/toast";
import { confirmDialog } from "@/lib/confirm";
import { ConversationList, ConversationListSkeleton, LoadMoreChats, previewOf } from "./ConversationList";
import { ChatWindow } from "./ChatWindow";

const FILTERS: { key: ConversationFilter; labelKey: MessageKey }[] = [
  { key: "all", labelKey: "inbox.filterAll" },
  { key: "unassigned", labelKey: "inbox.filterUnassigned" },
  { key: "mine", labelKey: "inbox.filterMine" },
];

// "Cualquiera" y no "Todas": el filtro de arriba ya usa esa palabra y dos
// "Todas" seguidas no dejan claro qué apaga cada una.
const REPLY_FILTERS: { key: ReplyFilter; labelKey: MessageKey; dot?: string }[] = [
  { key: "all", labelKey: "inbox.replyAny" },
  { key: "pending", labelKey: "inbox.replyPending", dot: "var(--warning)" },
  { key: "replied", labelKey: "inbox.replyReplied", dot: "var(--accent)" },
];

/** Margen para deshacer un «Cerrar y siguiente» antes de que el cierre se guarde. */
const CLOSE_UNDO_MS = 6000;

type StatusFilter = ConversationStatus | "";
type Sort = "recent" | "waiting";

export function Inbox() {
  const t = useT();
  const queryClient = useQueryClient();
  const { connected } = useInboxSocket();
  const { setOpenConversation } = useRealtimeCtx();
  const isMobile = useMediaQuery("(max-width: 900px)");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // En móvil solo cabe un panel: la lista o el chat.
  const [mobilePane, setMobilePane] = useState<"list" | "chat">("list");
  const [filter, setFilter] = useState<ConversationFilter>("all");
  const [reply, setReply] = useState<ReplyFilter>("all");
  const [status, setStatus] = useState<StatusFilter>("");
  const [channelId, setChannelId] = useState<string>("");
  const [sort, setSort] = useState<Sort>("recent");
  const [search, setSearch] = useState("");

  // Filtros avanzados: se resuelven en el servidor (la lista viene acotada a
  // las 100 más recientes; filtrar después de cortar perdería conversaciones).
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const [sourceId, setSourceId] = useState("");
  const [agentId, setAgentId] = useState("");
  const [stageId, setStageId] = useState("");
  const [date, setDate] = useState<DateFilterValue>(EMPTY_DATE);
  // «Ver sus chats» desde Equipo: la bandeja llega filtrada por esa persona.
  useEffect(() => {
    const a = new URLSearchParams(window.location.search).get("agent");
    if (a) {
      setAgentId(a);
      setFiltersOpen(true);
    }
  }, []);
  const { data: tagList = [] } = useQuery({ queryKey: ["tags"], queryFn: fetchTags });
  const { data: sources = [] } = useQuery({ queryKey: ["sources"], queryFn: fetchSources });
  const { data: agents = [] } = useQuery({ queryKey: ["agents"], queryFn: fetchAgents });
  // Etapas de todos los embudos, en su orden; con más de un embudo, agrupadas por él.
  const { data: stages = [] } = useQuery({ queryKey: ["stages-ref"], queryFn: fetchStages });
  const stageGroups = useMemo(() => {
    const groups: { id: string; name: string; stages: typeof stages }[] = [];
    for (const s of stages) {
      const g = groups.find((x) => x.id === s.pipelineId);
      if (g) g.stages.push(s);
      else groups.push({ id: s.pipelineId, name: s.pipelineName, stages: [s] });
    }
    return groups;
  }, [stages]);
  // Quien solo ve los chats que tiene asignados: «Todas», «Sin asignar», «Mías»
  // y el filtro por vendedor le darían siempre lo mismo (o nada), así que no se le enseñan.
  const { data: me } = useQuery({ queryKey: ["me"], queryFn: fetchMe, staleTime: 60_000 });
  const onlyMine = !!me && me.role !== "ADMIN" && me.permissions?.scope === "assigned";
  const advCount = (tags.length ? 1 : 0) + (sourceId ? 1 : 0) + (agentId ? 1 : 0) + (stageId ? 1 : 0) + (isDateActive(date) ? 1 : 0);
  const clearAdvanced = () => {
    setTags([]);
    setSourceId("");
    setAgentId("");
    setStageId("");
    setDate(EMPTY_DATE);
  };
  // La búsqueda también va al servidor, con un respiro para no pedir por tecla.
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setDebouncedQ(search.trim()), 250);
    return () => clearTimeout(id);
  }, [search]);
  const bounds = dateBounds(date);
  const fromIso = bounds.from === null ? undefined : new Date(bounds.from).toISOString();
  const toIso = bounds.to === null ? undefined : new Date(bounds.to).toISOString();

  // Por tandas de 100: al llegar al final de la lista se piden las siguientes.
  const {
    data: convPages,
    isLoading,
    isPlaceholderData: listIsStale,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
  } = useInfiniteQuery({
    queryKey: ["conversations", filter, reply, status, tags, sourceId, agentId, fromIso, toIso, debouncedQ, stageId],
    queryFn: ({ pageParam }) =>
      fetchConversations({
        filter,
        status: status || undefined,
        reply,
        tags,
        sourceId: sourceId || undefined,
        agentId: agentId || undefined,
        from: fromIso,
        to: toIso,
        q: debouncedQ || undefined,
        stageId: stageId || undefined,
        before: pageParam ?? undefined,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.length < CONVERSATION_PAGE ? undefined : conversationCursor(last[last.length - 1]!)),
    // Al cambiar un filtro se mantiene la lista anterior hasta que llega la nueva.
    placeholderData: keepPreviousData,
    // Filtrada por etapa, la lista también cambia cuando se mueve una oportunidad (ver RealtimeProvider).
    meta: { byStage: !!stageId },
  });
  // Las tandas, una detrás de otra. Un chat que subió mientras se cargaba la
  // siguiente podría venir dos veces: cuenta la primera.
  const conversations = useMemo(() => {
    const seen = new Set<string>();
    const out: ConversationDto[] = [];
    for (const page of convPages?.pages ?? []) {
      for (const c of page) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        out.push(c);
      }
    }
    return out;
  }, [convPages]);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);

  // Números presentes en lo cargado, para el filtro por canal.
  const channels = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of conversations) {
      if (c.channel) map.set(c.channel.id, c.channel.label ?? c.channel.displayPhoneNumber ?? c.channel.id);
    }
    return [...map.entries()].map(([id, label]) => ({ id, label }));
  }, [conversations]);

  // Búsqueda, canal y orden se aplican sobre lo ya cargado: instantáneo y sin
  // una vuelta al servidor por cada tecla.
  const query = search.trim().toLowerCase();
  // Chats recién cerrados con «Cerrar y siguiente», durante el margen para
  // deshacer: salen de la lista al instante aunque el cierre aún no se guardó.
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set());

  const shown = useMemo(() => {
    let list = closing.size ? conversations.filter((c) => !closing.has(c.id)) : conversations;
    if (channelId) list = list.filter((c) => c.channel?.id === channelId);
    if (query) {
      list = list.filter(
        (c) =>
          (c.contact.name ?? "").toLowerCase().includes(query) ||
          c.contact.phone.toLowerCase().includes(query) ||
          (c.contact.waUsername ?? "").toLowerCase().includes(query.replace(/^@/, "")) ||
          (c.lastMessage?.text ?? "").toLowerCase().includes(query),
      );
    }
    if (filter === "handoff") {
      // Primero el que lleva más tiempo esperando a una persona. Se filtra
      // también aquí: mientras llega la lista nueva se ve la anterior, y sin
      // esto aparecería entera.
      const at = (c: ConversationDto) => (c.handoffAt ? new Date(c.handoffAt).getTime() : 0);
      return list.filter((c) => c.handoffAt).sort((a, b) => at(a) - at(b));
    }
    if (sort === "waiting") {
      // Primero quien más tiempo lleva esperando; después el resto, recientes.
      const ts = (c: ConversationDto) => (c.lastMessageAt ? new Date(c.lastMessageAt).getTime() : 0);
      list = [...list].sort((a, b) => {
        if (a.awaitingReply !== b.awaitingReply) return a.awaitingReply ? -1 : 1;
        return a.awaitingReply ? lastInboundMs(a) - lastInboundMs(b) : ts(b) - ts(a);
      });
    }
    return list;
  }, [conversations, channelId, query, sort, filter, closing]);

  // Chats que la IA pasó a una persona y nadie atendió (cuenta en el servidor:
  // la lista llega por tandas). Se refresca con la bandeja.
  const { data: handoff } = useQuery({ queryKey: ["conversations", "handoff-count"], queryFn: fetchHandoffCount });
  const handoffCount = handoff?.count ?? 0;

  const awaitingCount = useMemo(
    () => conversations.filter((c) => c.awaitingReply).length,
    [conversations],
  );

  // En escritorio se abre la primera; en móvil se espera a que el usuario elija.
  // La que se abrió sola se queda abierta aunque otra suba al primer puesto: si
  // no, el chat cambiaría solo mientras alguien escribe en él.
  const [autoId, setAutoId] = useState<string | null>(null);
  const selected = useMemo(() => {
    const auto = shown.find((c) => c.id === autoId) ?? shown[0] ?? null;
    const id = selectedId ?? (isMobile ? null : (auto?.id ?? null));
    return shown.find((c) => c.id === id) ?? null;
  }, [shown, selectedId, autoId, isMobile]);
  useEffect(() => {
    if (!selectedId && selected && selected.id !== autoId) setAutoId(selected.id);
  }, [selectedId, selected, autoId]);

  const nombreDe = useCallback((c: ConversationDto) => c.contact.name ?? phoneLabel(c.contact.phone, c.contact.waUsername), []);
  const previewDe = useCallback((c: ConversationDto) => previewOf(c, t).text, [t]);
  // Para que los avisos globales callen en el chat que se está viendo.
  useEffect(() => {
    setOpenConversation(selected?.id ?? null);
    return () => setOpenConversation(null);
  }, [selected?.id, setOpenConversation]);
  // Llegar desde un aviso o el copiloto: /?c=<id> abre ese chat (también
  // estando ya en la bandeja).
  const linkedChat = useSearchParams().get("c");
  useEffect(() => {
    if (!linkedChat) return;
    setSelectedId(linkedChat);
    setMobilePane("chat");
    window.history.replaceState(null, "", window.location.pathname);
  }, [linkedChat]);

  function select(c: ConversationDto) {
    setSelectedId(c.id);
    setMobilePane("chat");
  }

  // Cerrar y pasar a la siguiente de la lista: para triar de corrido.
  //
  // El chat sale de la lista al instante, pero el cierre se guarda pasados unos
  // segundos: cerrar dispara los flujos «al cerrar» (al cliente le llega la
  // encuesta o la despedida) y actualiza la memoria con IA, y nada de eso se
  // puede retirar. Con «Deshacer» dentro del margen no llega a pasar nada.
  const pendingClose = useRef(new Map<string, number>());
  const unhide = useCallback((id: string) => {
    setClosing((s) => {
      if (!s.has(id)) return s;
      const next = new Set(s);
      next.delete(id);
      return next;
    });
  }, []);
  const closeMut = useMutation({
    mutationFn: (id: string) => setConversationStatus(id, ConversationStatus.CLOSED),
    // Se deja de ocultar cuando la lista ya viene sin él: si no, reaparecería un instante.
    onSuccess: async (_c, id) => {
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      unhide(id);
    },
    onError: (e, id) => {
      unhide(id);
      toast.error((e as Error).message);
    },
  });
  const commitClose = (id: string) => {
    if (!pendingClose.current.delete(id)) return;
    closeMut.mutate(id);
  };
  function undoClose(id: string) {
    const timer = pendingClose.current.get(id);
    if (timer === undefined) return; // el margen ya pasó: está cerrado
    window.clearTimeout(timer);
    pendingClose.current.delete(id);
    unhide(id);
    setSelectedId(id);
    setMobilePane("chat");
  }
  async function closeAndNext() {
    if (!selected) return;
    const target = selected;
    // El cliente escribió último y nadie le respondió: que no se cierre sin querer.
    if (target.awaitingReply) {
      const ok = await confirmDialog({
        title: t("inbox.closeUnansweredTitle"),
        message: t("inbox.closeUnansweredBody", { name: nombreDe(target) }),
        confirmLabel: t("inbox.closeUnansweredConfirm"),
        danger: true,
      });
      if (!ok) return;
    }
    const i = shown.findIndex((c) => c.id === target.id);
    const next = shown[i + 1] ?? shown[i - 1] ?? null;
    setClosing((s) => new Set(s).add(target.id));
    if (next) setSelectedId(next.id);
    else {
      setSelectedId(null);
      setMobilePane("list");
    }
    pendingClose.current.set(
      target.id,
      window.setTimeout(() => commitClose(target.id), CLOSE_UNDO_MS),
    );
    toast.action(t("inbox.closedToast", { name: nombreDe(target) }), {
      label: t("inbox.closedUndo"),
      ms: CLOSE_UNDO_MS,
      onClick: () => undoClose(target.id),
    });
  }
  // Salir de la bandeja o cerrar la pestaña dentro del margen: lo pendiente se
  // cierra ya, que quien cerró el chat no se lo encuentre abierto al volver.
  useEffect(() => {
    const pending = pendingClose.current;
    const flush = () => {
      for (const [id, timer] of pending) {
        window.clearTimeout(timer);
        void setConversationStatus(id, ConversationStatus.CLOSED, { keepalive: true }).catch(() => undefined);
      }
      pending.clear();
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  // Atajos: ↑/↓ cambian de conversación, Esc vuelve a la lista en móvil.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!shown.length) return;
        e.preventDefault();
        const i = shown.findIndex((c) => c.id === selected?.id);
        const j = e.key === "ArrowDown" ? Math.min(shown.length - 1, i + 1) : Math.max(0, i - 1);
        const c = shown[j];
        if (c) {
          setSelectedId(c.id);
          document.querySelector(`[data-conversation-id="${c.id}"]`)?.scrollIntoView({ block: "nearest" });
        }
      } else if (e.key === "Escape" && isMobile) {
        setMobilePane("list");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shown, selected, isMobile]);

  const showList = !isMobile || mobilePane === "list";
  const showChat = !isMobile || mobilePane === "chat";

  return (
    <div className="inbox" style={{ display: "flex", height: "100%" }}>
      {showList && (
        <aside className="inbox-list" style={listPane} data-tour="inbox-list">
          <div style={paneHeader}>
            <span style={{ display: "flex", alignItems: "baseline", gap: 6, minWidth: 0 }}>
              {t("inbox.conversations")}
              {!isLoading && (
                <span style={{ color: "var(--muted)", fontWeight: 500, fontSize: 13 }}>
                  · {shown.length}
                  {/* Quedan más por cargar: «100+», no «100». */}
                  {hasNextPage && "+"}
                  {awaitingCount > 0 && (
                    <span style={{ color: "var(--warning)" }}> · {t("inbox.awaitingCount", { n: awaitingCount })}</span>
                  )}
                </span>
              )}
            </span>
            <span style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              {/* El estado no se comunica solo con color: punto + palabra. */}
              <span style={liveChip(connected)}>
                <span style={liveDot(connected)} />
                {connected ? t("inbox.live") : t("inbox.offline")}
              </span>
            </span>
          </div>

          <div style={filterBar}>
            <label style={searchField}>
              <NavIcon name="search" size={15} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("inbox.searchConversations")}
                style={searchInput}
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  title={t("common.close")}
                  aria-label={t("common.close")}
                  style={clearBtn}
                >
                  <NavIcon name="x" size={13} />
                </button>
              )}
            </label>

            <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
              {!onlyMine &&
                FILTERS.map((f) => (
                  <button
                    key={f.key}
                    onClick={() => {
                      setFilter(f.key);
                      setAgentId("");
                    }}
                    style={chip(filter === f.key)}
                    data-filter={f.key}
                  >
                    {t(f.labelKey)}
                  </button>
                ))}
              <span style={{ flex: 1 }} />
              <FiltersToggle compact open={filtersOpen} count={advCount} onClick={() => setFiltersOpen((v) => !v)} />
              <button
                type="button"
                onClick={() => setSort((s) => (s === "recent" ? "waiting" : "recent"))}
                title={sort === "recent" ? t("inbox.sortWaiting") : t("inbox.sortRecent")}
                style={chip(sort === "waiting")}
              >
                <NavIcon name="hourglass" size={11} />
                {sort === "waiting" ? t("inbox.sortWaitingShort") : t("inbox.sortRecentShort")}
              </button>
            </div>

            {/* La IA pasó estos chats a una persona y nadie respondió. No salen en
                «Sin responder»: el aviso de traspaso que recibe el cliente cuenta
                como respuesta. Solo se ve si hay alguno (o si se está filtrando). */}
            {(handoffCount > 0 || filter === "handoff") && (
              <button
                type="button"
                aria-pressed={filter === "handoff"}
                title={t("inbox.handoffStripTitle")}
                onClick={() => {
                  setFilter(filter === "handoff" ? "all" : "handoff");
                  setAgentId("");
                }}
                style={handoffStrip(filter === "handoff")}
              >
                <span style={{ color: "var(--warning)", display: "inline-flex" }}>
                  <NavIcon name="user" size={14} />
                </span>
                <span style={{ flex: 1, textAlign: "left" }}>{t("inbox.handoffStrip")}</span>
                <span style={handoffPill}>{handoffCount}</span>
                <span style={{ color: "var(--warning)", textDecoration: "underline", textUnderlineOffset: 2 }}>
                  {filter === "handoff" ? t("inbox.handoffStripAll") : t("inbox.handoffStripSee")}
                </span>
              </button>
            )}

            <ReplySwitch value={reply} onChange={setReply} />

            <div style={{ display: "flex", gap: 6 }}>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as StatusFilter)}
                aria-label={t("inbox.status")}
                style={{ ...statusSelect, flex: 1 }}
              >
                <option value="">{t("inbox.statusAll")}</option>
                <option value={ConversationStatus.OPEN}>{t("inbox.statusOpen")}</option>
                <option value={ConversationStatus.PENDING}>{t("inbox.statusPending")}</option>
                <option value={ConversationStatus.CLOSED}>{t("inbox.statusClosed")}</option>
              </select>
              {channels.length > 1 && (
                <select
                  value={channelId}
                  onChange={(e) => setChannelId(e.target.value)}
                  aria-label={t("inbox.channelFilter")}
                  style={{ ...statusSelect, flex: 1 }}
                >
                  <option value="">{t("inbox.allChannels")}</option>
                  {channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {filtersOpen && (
              <div className="flt-panel" data-tour="inbox-filters">
                <FilterGroup label={t("filters.tags")}>
                  <TagPicker tags={tagList} selected={tags} onChange={setTags} />
                </FilterGroup>
                <div className="flt-row">
                  <FilterGroup label={t("filters.source")}>
                    <select
                      className="field field-sm"
                      value={sourceId}
                      onChange={(e) => setSourceId(e.target.value)}
                      aria-label={t("filters.source")}
                    >
                      <option value="">{t("filters.anySource")}</option>
                      <option value={FILTER_NONE}>{t("filters.noSource")}</option>
                      {sources.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </FilterGroup>
                  {!onlyMine && (
                    <FilterGroup label={t("filters.agent")}>
                      <select
                        className="field field-sm"
                        value={agentId}
                        onChange={(e) => {
                          setAgentId(e.target.value);
                          if (e.target.value) setFilter("all");
                        }}
                        aria-label={t("filters.agent")}
                      >
                        <option value="">{t("filters.anyAgent")}</option>
                        <option value={FILTER_NONE}>{t("filters.unassigned")}</option>
                        {agents.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name ?? a.email}
                          </option>
                        ))}
                      </select>
                    </FilterGroup>
                  )}
                </div>
                {stages.length > 0 && (
                  <FilterGroup label={t("filters.stage")}>
                    <select
                      className="field field-sm"
                      value={stageId}
                      onChange={(e) => setStageId(e.target.value)}
                      aria-label={t("filters.stage")}
                      data-filter-stage
                    >
                      <option value="">{t("filters.anyStage")}</option>
                      <option value={FILTER_NONE}>{t("filters.noDeal")}</option>
                      {stageGroups.length === 1
                        ? stageGroups[0]!.stages.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))
                        : stageGroups.map((g) => (
                            <optgroup key={g.id} label={g.name}>
                              {g.stages.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                    </select>
                  </FilterGroup>
                )}
                <FilterGroup label={t("filters.lastMessage")}>
                  <DateFilter value={date} onChange={setDate} />
                </FilterGroup>
                {advCount > 0 && (
                  <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start" }} onClick={clearAdvanced}>
                    <NavIcon name="x" size={12} />
                    {t("filters.clear")}
                  </button>
                )}
              </div>
            )}
          </div>

          <div ref={listScrollRef} style={{ overflowY: "auto", flex: 1 }}>
            {isLoading ? (
              <ConversationListSkeleton />
            ) : (
              <ConversationList
                conversations={shown}
                selectedId={selected?.id ?? null}
                onSelect={select}
                emptyMessage={
                  query
                    ? t("inbox.noMatches", { query: search.trim() })
                    : advCount > 0
                      ? t("inbox.noFilterMatches")
                      : undefined
                }
              />
            )}
            {!isLoading && hasNextPage && !listIsStale && (
              <LoadMoreChats rootRef={listScrollRef} loading={isFetchingNextPage} failed={isFetchNextPageError} onLoad={loadMore} />
            )}
          </div>
        </aside>
      )}

      {showChat && (
        <main className="inbox-chat" style={{ flex: 1, minWidth: 0 }} data-tour="inbox-chat">
          {selected ? (
            <ChatWindow
              key={selected.id}
              conversation={selected}
              onBack={isMobile ? () => setMobilePane("list") : undefined}
              onCloseAndNext={closeAndNext}
            />
          ) : (
            <div style={emptyPane}>
              <NavIcon name="inbox" size={30} />
              <p style={{ margin: "12px 0 0", fontWeight: 600 }}>{t("inbox.selectConversation")}</p>
              <p style={{ margin: "4px 0 0", fontSize: 13 }}>{t("inbox.selectConversationHint")}</p>
            </div>
          )}
        </main>
      )}
    </div>
  );
}

// Switch segmentado para el filtro de respuesta (Cualquiera / Sin responder /
// Respondidas) con indicador deslizante.
function ReplySwitch({ value, onChange }: { value: ReplyFilter; onChange: (v: ReplyFilter) => void }) {
  const t = useT();
  const index = REPLY_FILTERS.findIndex((f) => f.key === value);

  return (
    <div style={switchTrack} role="tablist" aria-label={t("inbox.replyFilterLabel")}>
      <span aria-hidden style={{ ...switchThumb, transform: `translateX(${index * 100}%)` }} />
      {REPLY_FILTERS.map((f) => {
        const active = f.key === value;
        return (
          <button key={f.key} role="tab" aria-selected={active} onClick={() => onChange(f.key)} style={switchSeg(active)}>
            {f.dot && <span style={{ width: 6, height: 6, borderRadius: "50%", background: f.dot, flexShrink: 0 }} />}
            {t(f.labelKey)}
          </button>
        );
      })}
    </div>
  );
}

// ── Estilos ───────────────────────────────────────────────────

const switchTrack: React.CSSProperties = {
  position: "relative",
  display: "grid",
  gridTemplateColumns: `repeat(${REPLY_FILTERS.length}, 1fr)`,
  padding: 3,
  borderRadius: 999,
  background: "var(--field)",
  border: "1px solid var(--border)",
};

const switchThumb: React.CSSProperties = {
  position: "absolute",
  top: 3,
  left: 3,
  width: `calc((100% - 6px) / ${REPLY_FILTERS.length})`,
  height: "calc(100% - 6px)",
  borderRadius: 999,
  background: "var(--surface)",
  border: "1px solid var(--border)",
  boxShadow: "0 1px 3px rgb(var(--shadow-rgb) / 0.35)",
  transition: "transform 0.22s cubic-bezier(0.22,1,0.36,1)",
  pointerEvents: "none",
};

function switchSeg(active: boolean): React.CSSProperties {
  return {
    position: "relative",
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    padding: "6px 8px",
    borderRadius: 999,
    border: "none",
    background: "transparent",
    color: active ? "var(--text)" : "var(--muted)",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
    whiteSpace: "nowrap",
    transition: "color 0.18s ease",
  };
}

const listPane: React.CSSProperties = {
  width: 360,
  background: "var(--panel)",
  borderRight: "1px solid var(--border)",
  display: "flex",
  flexDirection: "column",
  flexShrink: 0,
  minWidth: 0,
};

const paneHeader: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  padding: "14px 14px 12px 16px",
  borderBottom: "1px solid var(--border)",
  fontWeight: 600,
};


function liveChip(connected: boolean): React.CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    padding: "2px 8px",
    borderRadius: 999,
    border: "1px solid var(--border)",
    color: connected ? "var(--positive)" : "var(--muted)",
    fontSize: 10.5,
    fontWeight: 600,
    letterSpacing: 0.4,
    flexShrink: 0,
  };
}

function liveDot(connected: boolean): React.CSSProperties {
  return {
    width: 7,
    height: 7,
    borderRadius: "50%",
    background: connected ? "var(--positive)" : "var(--muted)",
    flexShrink: 0,
  };
}

/** El aviso de los chats que esperan a una persona; filtrando, con borde lleno. */
function handoffStrip(active: boolean): React.CSSProperties {
  return {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
    padding: "7px 10px",
    borderRadius: 10,
    border: `1px solid ${active ? "var(--warning)" : "var(--warning-border)"}`,
    background: "var(--warning-soft)",
    color: "var(--text)",
    fontSize: 12.5,
    fontWeight: 600,
    cursor: "pointer",
  };
}

const handoffPill: React.CSSProperties = {
  minWidth: 20,
  padding: "1px 7px",
  borderRadius: 999,
  border: "1px solid var(--warning-border)",
  color: "var(--warning)",
  fontSize: 11.5,
  fontVariantNumeric: "tabular-nums",
  textAlign: "center",
};

const filterBar: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: "10px 12px",
  borderBottom: "1px solid var(--border)",
};

const searchField: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "6px 10px",
  borderRadius: 999,
  border: "1px solid var(--border)",
  background: "var(--field)",
  color: "var(--muted)",
};

const searchInput: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: "none",
  background: "transparent",
  color: "var(--text)",
  fontSize: 13,
  outline: "none",
};

const clearBtn: React.CSSProperties = {
  display: "inline-flex",
  border: "none",
  background: "transparent",
  color: "var(--muted)",
  cursor: "pointer",
  padding: 0,
};

function chip(active: boolean): React.CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    padding: "5px 10px",
    borderRadius: 999,
    border: `1px solid ${active ? "var(--accent-edge)" : "var(--border)"}`,
    background: active ? "var(--accent)" : "transparent",
    color: active ? "var(--accent-ink)" : "var(--muted)",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
    whiteSpace: "nowrap",
  };
}

const statusSelect: React.CSSProperties = {
  padding: "6px 8px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "var(--field)",
  color: "var(--text)",
  fontSize: 13,
  minWidth: 0,
};

const emptyPane: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  height: "100%",
  color: "var(--muted)",
  textAlign: "center",
  padding: 24,
};
