"use client";

import { readableInk } from "@/lib/readable-ink";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { setCampaignPreset } from "@/features/campaigns/preset";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { confirmDialog } from "@/lib/confirm";
import { toast } from "@/lib/toast";
import { NavIcon } from "@/components/NavIcons";
import { contactCurrency, CURRENCIES, formatMoney, humanizeFieldKey, isDialable, phoneLabel, waitingMs } from "@crm/shared";
import { contactFieldsOnly, leadFieldsOnly } from "@/lib/custom-fields";
import type { DealDto, PipelineDto, PipelineSummaryDto, PipelineView, StageDto } from "@crm/shared";
import {
  createDeal,
  createStage,
  deleteDeal,
  deleteStage,
  discardDeal,
  fetchAgents,
  fetchContacts,
  fetchCustomFields,
  fetchPipeline,
  fetchSources,
  fetchTags,
  bulkDeals,
  bulkFlow,
  moveDeal,
  reorderStages,
  restoreDeal,
  updateContact,
  updateDeal,
  updateStage,
} from "@/lib/bff";
import { useRealtimeCtx } from "@/components/RealtimeProvider";
import { useCan } from "@/lib/use-can";
import { BroadcastMenu, BulkBar, DealHistory, DropZones, daysInStage, type BulkRequest, type DropTarget } from "./BoardExtras";
import { LostReasonDialog } from "./LossReasons";
import { asksValue, WonValueDialog } from "./WonValue";
import { dangerBtn, ghostBtn, primaryBtn, smBtn } from "@/components/ui";
import { TagEditor, tagColor } from "@/features/contacts/TagEditor";
import { useCalls } from "@/features/calls/CallProvider";
import { EVENT_LABEL, gearBtn, StageConfigDialog } from "./StageEditors";
import {
  DateFilter,
  EMPTY_DATE,
  FilterGroup,
  FiltersToggle,
  TagPicker,
  dateMatches,
  isDateActive,
  tagsMatch,
  type DateFilterValue,
} from "@/components/Filters";

function money(value: number | null, currency: string): string {
  if (value === null) return "";
  return formatMoney(value, currency);
}

function fecha(iso: string): string {
  return new Date(iso).toLocaleDateString("es", { day: "numeric", month: "short" });
}

/** «hace 5 min», «hace 2 h», «hace 3 d». */
function hace(iso: string): string {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 1) return "ahora";
  if (m < 60) return `hace ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `hace ${h} h`;
  return `hace ${Math.floor(h / 24)} d`;
}

/** Cuánto lleva el cliente esperando respuesta (null si no espera). */
function esperaDesde(deal: DealDto): number | null {
  return deal.conversation ? waitingMs(deal.conversation) : null;
}

function esperaLabel(ms: number): string {
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${Math.max(1, m)} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h`;
  return `${Math.floor(h / 24)} d`;
}

function iniciales(name: string | null, phone: string): string {
  const v = (name ?? "").trim();
  const parts = v.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  if (v) return v.slice(0, 2).toUpperCase();
  return phone.replace(/\D/g, "").slice(-2);
}

/** Estado de la conversación de una tarjeta: espera (y cuánto) o último mensaje. */
function EstadoChat({ deal, style }: { deal: DealDto; style?: React.CSSProperties }) {
  const c = deal.conversation;
  if (!c) return null;
  const espera = esperaDesde(deal);
  const urgente = espera !== null && espera > 60 * 60_000;
  const color = espera !== null ? (urgente ? "var(--danger)" : "var(--warning)") : "var(--muted)";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, color, ...style }}>
      {espera !== null ? (
        <>
          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "currentColor", flexShrink: 0 }} />
          Espera respuesta · {esperaLabel(espera)}
        </>
      ) : c.lastMessageAt ? (
        <>Último mensaje {hace(c.lastMessageAt)}</>
      ) : null}
    </span>
  );
}

export function KanbanBoard() {
  const queryClient = useQueryClient();
  const router = useRouter();
  /** Abre el asistente de difusiones con estos contactos o esta etapa. */
  const broadcastTo = (p: Omit<Parameters<typeof setCampaignPreset>[0], "returnTo">) => {
    // Al enviarla, guardarla o cancelar, el asistente devuelve a este tablero.
    setCampaignPreset({ ...p, returnTo: "/pipeline" });
    router.push("/difusiones");
  };
  const [pipelineId, setPipelineId] = useState<string | null>(null);
  const [view, setView] = useState<PipelineView>("open");
  // Clave con el embudo y la vista: cambiar de embudo es otra consulta, y
  // `["pipeline"]` como prefijo invalida todas a la vez.
  const qk = ["pipeline", pipelineId ?? "default", view] as const;

  // La conexión es global (RealtimeProvider): ya refresca el embudo al cambiar.
  const { connected } = useRealtimeCtx();

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: qk,
    queryFn: () => fetchPipeline(pipelineId ?? undefined, view),
  });

  const [selectedDealId, setSelectedDealId] = useState<string | null>(null);
  const [showStages, setShowStages] = useState(false);
  // Etapa con el diálogo «Configurar etapa» abierto (engranaje de la columna).
  const [configStageId, setConfigStageId] = useState<string | null>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["pipeline"] });

  // Selección múltiple (acciones en bloque), arrastre (zonas Ganada / Perdida /
  // Descartar) y el motivo de pérdida que se pregunta antes de cerrar como perdida.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const canDelete = useCan("delete");
  const [dragging, setDragging] = useState(false);
  const [lostAsk, setLostAsk] = useState<{ ids: string[]; stageId: string; bulk: boolean } | null>(null);
  // Ganada sin valor: antes, «¿Cuánto fue la venta?».
  const [wonAsk, setWonAsk] = useState<{ deal: DealDto; stageId: string } | null>(null);
  const exitSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };
  useEffect(() => {
    if (!selecting) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !lostAsk && exitSelecting();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selecting, lostAsk]);
  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // Llegar desde la bandeja: /pipeline?id=<embudo>&deal=<id> abre esa tarjeta.
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const id = sp.get("id");
    const deal = sp.get("deal");
    if (id) setPipelineId(id);
    if (deal) setSelectedDealId(deal);
    if (id || deal) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  // Filtros del tablero: se aplican sobre lo ya cargado, sin ir al servidor.
  const [search, setSearch] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [sourceFilter, setSourceFilter] = useState("");
  const [ownerFilter, setOwnerFilter] = useState("");
  const [onlyWaiting, setOnlyWaiting] = useState(false);
  const [dateField, setDateField] = useState<"created" | "lastMessage">("created");
  const [date, setDate] = useState<DateFilterValue>(EMPTY_DATE);
  const [valueMin, setValueMin] = useState("");
  const [valueMax, setValueMax] = useState("");
  const { data: tagList = [] } = useQuery({ queryKey: ["tags"], queryFn: fetchTags });
  const { data: sourceList = [] } = useQuery({ queryKey: ["sources"], queryFn: fetchSources });
  const { data: agentList = [] } = useQuery({ queryKey: ["agents"], queryFn: fetchAgents });
  const advCount =
    (tagFilter.length ? 1 : 0) +
    (sourceFilter ? 1 : 0) +
    (ownerFilter ? 1 : 0) +
    (isDateActive(date) ? 1 : 0) +
    (valueMin || valueMax ? 1 : 0);
  const filtering = !!(search.trim() || onlyWaiting || advCount > 0);
  const clearFilters = () => {
    setSearch("");
    setTagFilter([]);
    setSourceFilter("");
    setOwnerFilter("");
    setOnlyWaiting(false);
    setDate(EMPTY_DATE);
    setValueMin("");
    setValueMax("");
  };

  const move = useMutation({
    mutationFn: ({ dealId, stageId, lostReason }: { dealId: string; stageId: string; lostReason?: string | null }) =>
      moveDeal(dealId, stageId, lostReason),
    // Actualización optimista: mover la tarjeta de inmediato.
    onMutate: async ({ dealId, stageId }) => {
      await queryClient.cancelQueries({ queryKey: qk });
      const prev = queryClient.getQueryData<PipelineDto>(qk);
      if (prev) {
        queryClient.setQueryData<PipelineDto>(qk, {
          ...prev,
          deals: prev.deals.map((d) => (d.id === dealId ? { ...d, stageId } : d)),
        });
      }
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(qk, ctx.prev);
    },
    onSettled: invalidate,
  });

  /** Mover una oportunidad: a perdida pregunta el motivo; a ganada sin valor, cuánto fue la venta. */
  const moveTo = (deal: DealDto, stage: StageDto) => {
    if (stage.isLost) setLostAsk({ ids: [deal.id], stageId: stage.id, bulk: false });
    else if (asksValue(deal, stage)) setWonAsk({ deal, stageId: stage.id });
    else move.mutate({ dealId: deal.id, stageId: stage.id });
  };

  const discard = useMutation({
    mutationFn: (dealId: string) => discardDeal(dealId, "manual"),
    onSuccess: () => {
      invalidate();
      setSelectedDealId(null);
      toast.success("Oportunidad descartada. Volverá sola si el contacto escribe.");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const bulk = useMutation({
    mutationFn: async (r: Exclude<BulkRequest, { action: "broadcast" }> & { ids: string[]; lostReason?: string | null }) => {
      if (r.action === "flow") {
        const res = await bulkFlow(r.ids, r.flowId);
        return `«${r.flowName}» en marcha para ${res.queued} contacto${res.queued === 1 ? "" : "s"}, uno cada ${res.gapSeconds} s.`;
      }
      const res = await bulkDeals({
        ids: r.ids,
        action: r.action,
        ...(r.action === "move" ? { stageId: r.stageId, ...(r.lostReason !== undefined ? { lostReason: r.lostReason } : {}) } : {}),
        ...(r.action === "owner" ? { ownerId: r.ownerId } : {}),
        ...(r.action === "tag" ? { tag: r.tag } : {}),
      });
      const verb =
        r.action === "move" ? "movida" : r.action === "owner" ? "reasignada" : r.action === "tag" ? "etiquetada" : r.action === "delete" ? "eliminada" : "descartada";
      return `${res.updated} ${verb}${res.updated === 1 ? "" : "s"}${res.skipped ? ` · ${res.skipped} sin cambios` : ""}.`;
    },
    onSuccess: (msg) => {
      toast.success(msg);
      invalidate();
      setSelected(new Set());
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const restore = useMutation({
    mutationFn: restoreDeal,
    onSuccess: () => {
      invalidate();
      toast.success("Oportunidad restaurada");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.deals ?? []).filter((d) => {
      if (
        q &&
        !d.title.toLowerCase().includes(q) &&
        !(d.contact.name ?? "").toLowerCase().includes(q) &&
        !d.contact.phone.includes(q)
      ) {
        return false;
      }
      if (!tagsMatch(d.tags, tagFilter)) return false;
      if (sourceFilter === "none" ? d.source !== null : sourceFilter && d.source?.id !== sourceFilter) return false;
      if (ownerFilter === "none" ? d.owner !== null : ownerFilter && d.owner?.id !== ownerFilter) return false;
      if (onlyWaiting && !d.conversation?.awaitingReply) return false;
      if (!dateMatches(dateField === "created" ? d.createdAt : (d.conversation?.lastMessageAt ?? null), date)) return false;
      const min = valueMin === "" ? null : Number(valueMin);
      const max = valueMax === "" ? null : Number(valueMax);
      if (min !== null && (d.value === null || d.value < min)) return false;
      if (max !== null && (d.value === null || d.value > max)) return false;
      return true;
    });
  }, [data, search, tagFilter, sourceFilter, ownerFilter, onlyWaiting, dateField, date, valueMin, valueMax]);

  const dealsByStage = useMemo(() => {
    const map = new Map<string, DealDto[]>();
    for (const d of filtered) {
      const list = map.get(d.stageId) ?? [];
      list.push(d);
      map.set(d.stageId, list);
    }
    return map;
  }, [filtered]);

  if (isPending) return <PipelineSkeleton />;
  if (isError) return <PipelineError message={(error as Error).message} onRetry={() => refetch()} />;
  if (!data) return <PipelineSkeleton />;

  const current = data.pipelines.find((p) => p.id === data.pipelineId);
  // Etapa de entrada: sus tarjetas llevan el atajo "Descartar".
  const entryStageId = current?.inboundEnabled
    ? (current.inboundStageId ?? data.stages[0]?.id ?? null)
    : null;

  return (
    <div style={{ padding: 20 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16, flexWrap: "wrap" }} data-tour="pipeline-header">
        <h2 style={{ margin: 0 }}>Embudo</h2>
        <span
          title={connected ? "En tiempo real" : "Desconectado"}
          style={{ width: 8, height: 8, borderRadius: "50%", background: connected ? "var(--accent)" : "var(--muted)" }}
        />
        {data.pipelines.length > 1 ? (
          <div className="seg" role="tablist" aria-label="Embudos">
            {data.pipelines.map((p) => (
              <button
                key={p.id}
                role="tab"
                aria-selected={p.id === data.pipelineId}
                onClick={() => {
                  setPipelineId(p.id);
                  setView("open");
                  setSelectedDealId(null);
                }}
              >
                {p.name}
                <span style={{ marginLeft: 6, color: "var(--muted)", fontWeight: 500 }}>{p.openDeals}</span>
              </button>
            ))}
          </div>
        ) : (
          <span style={{ color: "var(--muted)", fontSize: 14 }}>{current?.name}</span>
        )}
        <div style={{ flex: 1 }} />
        {view === "open" && (
          <BroadcastMenu
            stages={data.stages.map((s) => ({ id: s.id, name: s.name, count: data.deals.filter((d) => d.stageId === s.id).length }))}
            visibleCount={filtered.length}
            onVisible={() => {
              const contactIds = [...new Set(filtered.map((d) => d.contact.id))];
              broadcastTo({
                name: `Difusión a ${contactIds.length} contacto${contactIds.length === 1 ? "" : "s"}`,
                label: `${filtered.length} del tablero`,
                audience: { contactIds, skipRecentDays: null },
              });
            }}
            onPick={() => {
              setSelecting(true);
              toast.info("Marca las tarjetas y pulsa «Difusión» en la barra de abajo", { ms: 6000 });
            }}
            onStage={(stageId) => {
              const stage = data.stages.find((s) => s.id === stageId);
              if (stage) broadcastTo({ name: `Difusión a ${stage.name}`, label: `Etapa ${stage.name}`, audience: { stageIds: [stage.id] } });
            }}
          />
        )}
        {view === "open" && (
          <button
            onClick={() => (selecting ? exitSelecting() : setSelecting(true))}
            style={{ ...ghostBtn, ...smBtn, ...(selecting ? { color: "var(--accent-text)", border: "1px solid var(--accent-edge)" } : {}) }}
            aria-pressed={selecting}
            title="Elegir varias para moverlas, reasignarlas, etiquetarlas, lanzarles un flujo, enviarles una difusión o descartarlas"
            data-select-mode
          >
            <NavIcon name="check" size={14} />
            {selecting ? "Seleccionando" : "Seleccionar"}
          </button>
        )}
        <button
          onClick={() => setView((v) => (v === "open" ? "discarded" : "open"))}
          style={{ ...ghostBtn, ...smBtn, color: view === "discarded" ? "var(--text)" : "var(--muted)" }}
          title="Oportunidades que no eran venta o que nadie atendió a tiempo"
        >
          {view === "open" ? `Descartadas (${data.discardedCount})` : "Volver al tablero"}
        </button>
        <button onClick={() => setShowStages(true)} style={{ ...ghostBtn, ...smBtn }} data-tour="pipeline-stages">
          <NavIcon name="settings" size={14} />
          Etapas
        </button>
        <NewDealForm pipelineId={data.pipelineId} onCreated={invalidate} />
      </div>

      {view === "open" && (
        <div className="kb-filters" data-tour="pipeline-filters">
          <label className="kb-search">
            <NavIcon name="search" size={14} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por título, nombre o teléfono"
              aria-label="Buscar en el embudo"
            />
            {search && (
              <button type="button" onClick={() => setSearch("")} style={clearMini} aria-label="Limpiar búsqueda">
                <NavIcon name="x" size={12} />
              </button>
            )}
          </label>
          <FiltersToggle open={filtersOpen} count={advCount} onClick={() => setFiltersOpen((v) => !v)} />
          <label className="kb-check">
            <input type="checkbox" checked={onlyWaiting} onChange={(e) => setOnlyWaiting(e.target.checked)} />
            Esperando respuesta
          </label>
          {filtering && (
            <span style={{ fontSize: 12.5, color: "var(--muted)" }}>
              {filtered.length} de {data.deals.length} ·{" "}
              <button type="button" onClick={clearFilters} style={linkBtn}>
                Limpiar
              </button>
            </span>
          )}
        </div>
      )}

      {view === "open" && filtersOpen && (
        <div className="flt-panel flt-panel--wide" style={{ marginBottom: 14 }}>
          <FilterGroup label="Etiquetas">
            <TagPicker tags={tagList} selected={tagFilter} onChange={setTagFilter} />
          </FilterGroup>
          <FilterGroup label="Fuente">
            <select className="field field-sm" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)} aria-label="Filtrar por fuente">
              <option value="">Cualquier fuente</option>
              <option value="none">Sin fuente</option>
              {sourceList.map((src) => (
                <option key={src.id} value={src.id}>
                  {src.name}
                </option>
              ))}
            </select>
          </FilterGroup>
          <FilterGroup label="Vendedor">
            <select className="field field-sm" value={ownerFilter} onChange={(e) => setOwnerFilter(e.target.value)} aria-label="Filtrar por vendedor">
              <option value="">Cualquier vendedor</option>
              <option value="none">Sin asignar</option>
              {agentList.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name ?? a.email}
                </option>
              ))}
            </select>
          </FilterGroup>
          <FilterGroup label="Fecha">
            <div className="seg" role="tablist" aria-label="Qué fecha" style={{ alignSelf: "flex-start" }}>
              <button type="button" role="tab" aria-selected={dateField === "created"} onClick={() => setDateField("created")}>
                Creada
              </button>
              <button type="button" role="tab" aria-selected={dateField === "lastMessage"} onClick={() => setDateField("lastMessage")}>
                Último mensaje
              </button>
            </div>
            <DateFilter value={date} onChange={setDate} />
          </FilterGroup>
          <FilterGroup label="Valor">
            <div className="flt-range">
              <label>
                <span>Mín.</span>
                <input className="field field-sm" type="number" min={0} step="any" inputMode="decimal" value={valueMin} onChange={(e) => setValueMin(e.target.value)} />
              </label>
              <label>
                <span>Máx.</span>
                <input className="field field-sm" type="number" min={0} step="any" inputMode="decimal" value={valueMax} onChange={(e) => setValueMax(e.target.value)} />
              </label>
            </div>
          </FilterGroup>
        </div>
      )}

      {view === "discarded" ? (
        <DiscardedList
          deals={data.deals}
          pipeline={current}
          onRestore={(id) => restore.mutate(id)}
          onOpen={setSelectedDealId}
        />
      ) : (
        <div style={{ display: "flex", gap: 12, overflowX: "auto", paddingBottom: 12 }} data-tour="pipeline-columns">
          {data.stages.map((stage) => {
            const deals = dealsByStage.get(stage.id) ?? [];
            // Un total por moneda: sumar MXN con USD no significa nada.
            const totals = new Map<string, number>();
            for (const d of deals) {
              if (d.value === null) continue;
              totals.set(d.currency, (totals.get(d.currency) ?? 0) + d.value);
            }
            const total = [...totals.values()].reduce((a, b) => a + b, 0);
            const isEntry = stage.id === entryStageId;
            return (
              <div
                key={stage.id}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const dealId = e.dataTransfer.getData("text/plain");
                  const deal = data.deals.find((d) => d.id === dealId);
                  setDragging(false);
                  if (dealId && deal && deal.stageId !== stage.id) moveTo(deal, stage);
                }}
                style={column}
              >
                <div style={columnHeader}>
                  <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {stage.isWon && <NavIcon name="trophy" size={14} />}
                    {stage.isLost && <NavIcon name="x" size={14} />}
                    {stage.isQualified && (
                      <span title="Potenciales: aquí manda el agente a quien muestra interés real" style={{ color: "var(--warning)", display: "inline-flex" }}>
                        <NavIcon name="target" size={14} />
                      </span>
                    )}
                    {isEntry && (
                      <span title="Etapa de entrada: aquí aparecen las conversaciones nuevas de WhatsApp" style={{ color: "var(--accent-text)", display: "inline-flex" }}>
                        <NavIcon name="inbox" size={14} />
                      </span>
                    )}
                    {stage.name}
                    {stage.automations.length > 0 && (
                      <span
                        title={stage.automations.map((a) => `${AUTO_TRIGGER[a.trigger] ?? a.trigger} → ${a.flowName}${a.enabled ? "" : " (pausada)"}`).join("\n")}
                        style={{ color: "var(--accent-text)", display: "inline-flex", alignItems: "center", gap: 2, fontSize: 11, fontWeight: 600 }}
                      >
                        <NavIcon name="zap" size={12} />
                        {stage.automations.length}
                      </span>
                    )}
                    {stage.conversionEvents.length > 0 && (
                      <span
                        title={`Conversiones de Meta: ${stage.conversionEvents.map((e) => EVENT_LABEL[e.eventName] ?? e.eventName).join(", ")}`}
                        style={{ color: "var(--accent-text)", display: "inline-flex", alignItems: "center", gap: 2, fontSize: 11, fontWeight: 600 }}
                      >
                        <NavIcon name="target" size={12} />
                        {stage.conversionEvents.length}
                      </span>
                    )}
                  </span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--muted)" }}>
                    {deals.length}
                    {view === "open" && deals.length > 0 && (
                      <button
                        onClick={() =>
                          broadcastTo({
                            name: `Difusión a ${stage.name}`,
                            label: `Etapa ${stage.name}`,
                            audience: { stageIds: [stage.id] },
                          })
                        }
                        style={gearBtn}
                        title="Difusión: enviar una plantilla de WhatsApp a los contactos de esta etapa"
                        aria-label={`Difusión a la etapa ${stage.name}`}
                        data-stage-broadcast={stage.id}
                      >
                        <NavIcon name="megaphone" size={13} />
                      </button>
                    )}
                    <button
                      onClick={() => setConfigStageId(stage.id)}
                      style={gearBtn}
                      title="Configurar etapa: rol, conversiones de Meta y automatizaciones"
                      aria-label={`Configurar etapa ${stage.name}`}
                    >
                      <NavIcon name="settings" size={13} />
                    </button>
                  </span>
                </div>
                {total > 0 && (
                  <div style={{ color: "var(--positive)", fontSize: 12, marginBottom: 10, fontWeight: 600 }}>
                    {[...totals].map(([c, v]) => money(v, c)).join(" · ")}
                  </div>
                )}
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {deals.map((deal) => (
                    <DealCard
                      key={deal.id}
                      deal={deal}
                      entry={isEntry}
                      closed={stage.isWon || stage.isLost}
                      selecting={selecting}
                      selected={selected.has(deal.id)}
                      onOpen={() => (selecting ? toggleSelected(deal.id) : setSelectedDealId(deal.id))}
                      onDiscard={() => discard.mutate(deal.id)}
                      onDragState={setDragging}
                    />
                  ))}
                  {isEntry && deals.length === 0 && !filtering && (
                    <div style={emptyEntry}>
                      Las conversaciones nuevas de WhatsApp aparecerán aquí.
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {selecting && view === "open" && (
        <BulkBar
          count={selected.size}
          visibleCount={filtered.length}
          stages={data.stages}
          busy={bulk.isPending}
          canDelete={canDelete}
          onSelectAll={() => setSelected(new Set(filtered.map((d) => d.id)))}
          onClear={() => setSelected(new Set())}
          onExit={exitSelecting}
          onRun={(r) => {
            const ids = [...selected];
            if (r.action === "broadcast") {
              const pick = data.deals.filter((d) => selected.has(d.id));
              const contactIds = [...new Set(pick.map((d) => d.contact.id))];
              broadcastTo({
                name: `Difusión a ${contactIds.length} contacto${contactIds.length === 1 ? "" : "s"}`,
                label: `${ids.length} seleccionadas`,
                // Elegidos a mano: sin «no repetir» (el recuento avisa si alguno no dio permiso).
                audience: { contactIds, skipRecentDays: null },
              });
              return;
            }
            if (r.action === "move" && data.stages.find((s) => s.id === r.stageId)?.isLost) {
              setLostAsk({ ids, stageId: r.stageId, bulk: true });
              return;
            }
            if (r.action === "delete") {
              const one = ids.length === 1;
              void confirmDialog({
                title: one ? "Eliminar la oportunidad" : `Eliminar ${ids.length} oportunidades`,
                message: `Se ${one ? "eliminará 1 oportunidad" : `eliminarán ${ids.length} oportunidades`} con su historial. Los contactos y sus chats se quedan. No se puede deshacer: si solo ya no siguen, mejor «Descartar».`,
                confirmLabel: "Eliminar",
                danger: true,
              }).then((ok) => ok && bulk.mutate({ ...r, ids }));
              return;
            }
            if (r.action === "discard" || r.action === "flow") {
              void confirmDialog({
                title: r.action === "discard" ? "Descartar las seleccionadas" : "Lanzar un flujo",
                message:
                  r.action === "discard"
                    ? `${ids.length} oportunidades pasarán a «Descartadas». No se borran y vuelven solas si el contacto escribe.`
                    : `«${r.flowName}» se lanzará a los contactos de ${ids.length} oportunidades, uno cada pocos segundos. Si alguno lleva más de 24 h sin escribir, el flujo tiene que empezar con una plantilla.`,
                confirmLabel: r.action === "discard" ? "Descartar" : "Lanzar",
                danger: r.action === "discard",
              }).then((ok) => ok && bulk.mutate({ ...r, ids }));
              return;
            }
            bulk.mutate({ ...r, ids });
          }}
        />
      )}

      {dragging && !selecting && view === "open" && (
        <DropZones
          hasWon={data.stages.some((s) => s.isWon)}
          hasLost={data.stages.some((s) => s.isLost)}
          onDrop={(t: DropTarget, dealId: string) => {
            setDragging(false);
            const won = data.stages.find((s) => s.isWon);
            const lost = data.stages.find((s) => s.isLost);
            const deal = data.deals.find((d) => d.id === dealId);
            if (t === "won" && won && deal) moveTo(deal, won);
            else if (t === "lost" && lost) setLostAsk({ ids: [dealId], stageId: lost.id, bulk: false });
            else if (t === "discard") discard.mutate(dealId);
          }}
        />
      )}

      {wonAsk && (
        <WonValueDialog
          currency={wonAsk.deal.currency}
          onCancel={() => setWonAsk(null)}
          onSkip={() => {
            const ask = wonAsk;
            setWonAsk(null);
            move.mutate({ dealId: ask.deal.id, stageId: ask.stageId });
          }}
          onSave={(value, currency) => {
            const ask = wonAsk;
            setWonAsk(null);
            // Primero el valor: así la compra sale a Meta con él al cambiar de etapa.
            updateDeal(ask.deal.id, { value, currency }).then(
              () => move.mutate({ dealId: ask.deal.id, stageId: ask.stageId }),
              (e: Error) => toast.error(e.message),
            );
          }}
        />
      )}

      {lostAsk && (
        <LostReasonDialog
          count={lostAsk.ids.length}
          onCancel={() => setLostAsk(null)}
          onPick={(reason) => {
            const ask = lostAsk;
            setLostAsk(null);
            if (ask.bulk) bulk.mutate({ action: "move", stageId: ask.stageId, ids: ask.ids, lostReason: reason });
            else move.mutate({ dealId: ask.ids[0]!, stageId: ask.stageId, lostReason: reason });
          }}
        />
      )}

      {(() => {
        const d = selectedDealId ? data.deals.find((x) => x.id === selectedDealId) : null;
        return d ? (
          <DealDetail
            key={d.id}
            deal={d}
            stages={data.stages}
            onAskLost={(stageId) => setLostAsk({ ids: [d.id], stageId, bulk: false })}
            onAskWon={(stageId) => setWonAsk({ deal: d, stageId })}
            onClose={() => setSelectedDealId(null)}
            onChanged={invalidate}
            onDiscard={() => discard.mutate(d.id)}
            onRestore={() => {
              restore.mutate(d.id);
              setSelectedDealId(null);
            }}
            onDeleted={() => {
              setSelectedDealId(null);
              invalidate();
            }}
          />
        ) : null;
      })()}

      {showStages && (
        <StageManager
          pipelineId={data.pipelineId}
          stages={data.stages}
          onClose={() => setShowStages(false)}
          onChanged={invalidate}
          onConfigure={(id) => {
            setShowStages(false);
            setConfigStageId(id);
          }}
        />
      )}
      {(() => {
        const s = configStageId ? data.stages.find((x) => x.id === configStageId) : undefined;
        return s ? <StageConfigDialog stage={s} onClose={() => setConfigStageId(null)} onChanged={invalidate} /> : null;
      })()}
    </div>
  );
}

function DealCard({
  deal,
  entry,
  closed,
  selecting,
  selected,
  onOpen,
  onDiscard,
  onDragState,
}: {
  deal: DealDto;
  entry: boolean;
  /** Está en una etapa de ganado o perdido: no se cuentan los días. */
  closed: boolean;
  selecting: boolean;
  selected: boolean;
  onOpen: () => void;
  onDiscard: () => void;
  onDragState: (dragging: boolean) => void;
}) {
  const convo = deal.conversation;
  const shownTags = deal.tags.slice(0, 3);
  const days = closed ? null : daysInStage(deal.stageEnteredAt);
  return (
    <div
      draggable={!selecting}
      role="button"
      tabIndex={0}
      aria-pressed={selecting ? selected : undefined}
      className={`kb-card${selecting ? " is-selecting" : ""}${selected ? " is-selected" : ""}`}
      data-deal-card={deal.id}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", deal.id);
        onDragState(true);
      }}
      onDragEnd={() => onDragState(false)}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      style={card}
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <strong style={{ fontSize: 14, display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {deal.title}
          </strong>
          <div style={{ color: "var(--muted)", fontSize: 12, marginTop: 3 }}>
            {deal.contact.name ?? phoneLabel(deal.contact.phone)}
          </div>
        </div>
        {/* Al chat de un toque, sin pasar por el panel. */}
        {convo && (
          <Link
            href={`/?c=${convo.id}`}
            className="kb-chat"
            onClick={(e) => e.stopPropagation()}
            draggable={false}
            title="Abrir chat"
            aria-label="Abrir chat"
          >
            <NavIcon name="message" size={14} />
            {convo.unreadCount > 0 && <span className="kb-chat__n">{convo.unreadCount}</span>}
          </Link>
        )}
      </div>
      {deal.tags.length > 0 && (
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 7 }}>
          {shownTags.map((tg) => (
            <span key={tg.name} style={{ ...cardTag, background: tagColor(tg.color), color: readableInk(tagColor(tg.color)) }}>
              {tg.name}
            </span>
          ))}
          {deal.tags.length > 3 && (
            <span style={{ ...cardTag, background: "var(--surface-3)", color: "var(--muted)" }}>
              +{deal.tags.length - 3}
            </span>
          )}
        </div>
      )}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8, gap: 6 }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          {deal.source && (
            <span style={sourceChip} title={`Fuente: ${deal.source.name}`}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: deal.source.color ?? "var(--muted)", flexShrink: 0 }} />
              {deal.source.name}
            </span>
          )}
          {deal.value !== null && (
            <span style={{ color: "var(--accent-text)", fontSize: 13 }}>{money(deal.value, deal.currency)}</span>
          )}
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          {days !== null && (
            <span className={`kb-age${days >= 7 ? " is-old" : ""}`} title={`${days} día${days === 1 ? "" : "s"} en esta etapa`} data-days={days}>
              <NavIcon name="clock" size={11} />
              {days} d
            </span>
          )}
          {entry && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onDiscard();
              }}
              style={discardMini}
              title="No es una venta: descartar (vuelve sola si el contacto escribe)"
            >
              Descartar
            </button>
          )}
          {deal.owner && (
            <span style={ownerAvatar} title={deal.owner.name ?? "Vendedor"}>
              {(deal.owner.name ?? "?")[0]?.toUpperCase()}
            </span>
          )}
        </span>
      </div>
      {deal.lostReason && <div className="kb-card__lost" title="Motivo de pérdida">{deal.lostReason}</div>}
      <EstadoChat deal={deal} style={{ marginTop: 6 }} />
      {selecting && (
        <span className={`kb-card__check${selected ? " is-on" : ""}`} aria-hidden="true">
          {selected && <NavIcon name="check" size={12} />}
        </span>
      )}
    </div>
  );
}

function DiscardedList({
  deals,
  pipeline,
  onRestore,
  onOpen,
}: {
  deals: DealDto[];
  pipeline: PipelineSummaryDto | undefined;
  onRestore: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  const motivo = (d: DealDto) =>
    d.discardReason === "auto"
      ? `Sin respuesta en ${pipeline?.inboundDiscardDays ?? "—"} días`
      : d.discardReason === "manual" || !d.discardReason
        ? "Descartada a mano"
        : d.discardReason;

  if (!deals.length) {
    return (
      <div style={{ ...column, width: "100%", maxWidth: 640, color: "var(--muted)", fontSize: 14 }}>
        No hay oportunidades descartadas en este embudo.
      </div>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, maxWidth: 820 }}>
      {deals.map((d) => (
        <div key={d.id} style={{ ...card, cursor: "default", display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <strong style={{ fontSize: 14 }}>{d.title}</strong>
            <div style={{ color: "var(--muted)", fontSize: 12, marginTop: 3 }}>
              {d.contact.name ?? phoneLabel(d.contact.phone)}
              {d.source ? ` · ${d.source.name}` : ""}
              {d.discardedAt ? ` · ${fecha(d.discardedAt)}` : ""}
            </div>
          </div>
          <span style={{ fontSize: 12, color: "var(--warning)", whiteSpace: "nowrap" }}>{motivo(d)}</span>
          <button onClick={() => onOpen(d.id)} style={{ ...ghostBtn, ...smBtn }}>
            Ver
          </button>
          <button onClick={() => onRestore(d.id)} style={{ ...primaryBtn, ...smBtn }}>
            Restaurar
          </button>
        </div>
      ))}
    </div>
  );
}

function DealDetail({
  deal,
  stages,
  onAskLost,
  onAskWon,
  onClose,
  onChanged,
  onDiscard,
  onRestore,
  onDeleted,
}: {
  deal: DealDto;
  stages: StageDto[];
  /** Cerrar como perdida: el tablero pregunta antes el motivo. */
  onAskLost: (stageId: string) => void;
  /** Ganar sin valor: el tablero pregunta antes cuánto fue la venta. */
  onAskWon: (stageId: string) => void;
  onClose: () => void;
  onChanged: () => void;
  onDiscard: () => void;
  onRestore: () => void;
  onDeleted: () => void;
}) {
  const { data: agents = [] } = useQuery({ queryKey: ["agents"], queryFn: fetchAgents });
  const canDelete = useCan("delete");
  const { data: customFields = [] } = useQuery({ queryKey: ["custom-fields"], queryFn: fetchCustomFields });
  const [title, setTitle] = useState(deal.title);
  const [value, setValue] = useState(deal.value != null ? String(deal.value) : "");
  const [currency, setCurrency] = useState(deal.currency);
  const [fields, setFields] = useState<Record<string, string>>(deal.contact.fields ?? {});
  // Lo de la persona y lo de este interés van aparte.
  const contactDefs = contactFieldsOnly(customFields);
  const leadDefs = leadFieldsOnly(customFields);
  const [leadFields, setLeadFields] = useState<Record<string, string>>(deal.fields ?? {});
  // Respuestas guardadas en el lead que aún no tienen campo definido: se ven, no se editan.
  const looseAnswers = Object.entries(deal.fields ?? {}).filter(([k]) => !leadDefs.some((f) => f.key === k));
  const origin = deal.origin;
  const originUtm = Object.entries(origin?.utm ?? {});

  const saveFields = useMutation({
    mutationFn: () => updateContact(deal.contact.id, { fields }),
    onSuccess: onChanged,
  });
  const saveLeadFields = useMutation({
    // Solo los campos definidos: una clave vacía borra ese dato del lead.
    mutationFn: () => updateDeal(deal.id, { fields: Object.fromEntries(leadDefs.map((f) => [f.key, leadFields[f.key] ?? ""])) }),
    onSuccess: onChanged,
  });
  const save = useMutation({
    mutationFn: () =>
      updateDeal(deal.id, { title: title.trim(), value: value ? Number(value) : null, currency }),
    onSuccess: onChanged,
  });
  const setOwner = useMutation({
    mutationFn: (ownerId: string | null) => updateDeal(deal.id, { ownerId }),
    onSuccess: onChanged,
  });
  const setStage = useMutation({
    mutationFn: (stageId: string) => moveDeal(deal.id, stageId),
    onSuccess: onChanged,
  });
  const remove = useMutation({
    mutationFn: () => deleteDeal(deal.id),
    onSuccess: onDeleted,
    onError: (e) => toast.error((e as Error).message),
  });

  // Esc cierra el panel, como la ficha de contacto.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const phone = useCalls();
  const won = stages.find((s) => s.isWon);
  const lost = stages.find((s) => s.isLost);
  const discarded = !!deal.discardedAt;

  return (
    <>
      <div style={backdrop} onClick={onClose} />
      <aside style={drawer}>
        <header style={drawerHeader}>
          <strong>Oportunidad</strong>
          <button onClick={onClose} style={closeBtn} title="Cerrar">
            <NavIcon name="x" size={16} />
          </button>
        </header>
        <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14, overflowY: "auto" }}>
          {discarded && (
            <div style={discardedNote}>
              Descartada
              {deal.discardReason === "auto" ? " por falta de respuesta" : ""}
              {deal.discardedAt ? ` el ${fecha(deal.discardedAt)}` : ""}.
              <button onClick={onRestore} style={{ ...primaryBtn, ...smBtn, marginLeft: 10 }}>
                Restaurar
              </button>
            </div>
          )}
          {/* Quién es y el atajo que más se usa: abrir su chat. */}
          <div style={contactBlock}>
            <span style={contactAvatar} aria-hidden>
              {iniciales(deal.contact.name, deal.contact.phone)}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {deal.contact.name ?? phoneLabel(deal.contact.phone)}
              </div>
              <div style={{ color: "var(--muted)", fontSize: 12.5 }}>
                {phoneLabel(deal.contact.phone)}
                {deal.source ? ` · ${deal.source.name}` : ""}
              </div>
              <EstadoChat deal={deal} style={{ marginTop: 3 }} />
            </div>
            {/* Con usuario de WhatsApp y sin número no hay a dónde llamar. */}
            {isDialable(deal.contact.phone) && (
              <button
                type="button"
                style={{ ...ghostBtn, ...smBtn }}
                title="Llamar al contacto"
                onClick={() =>
                  phone.call(deal.contact.phone, {
                    name: deal.contact.name,
                    contactId: deal.contact.id,
                    conversationId: deal.conversation?.id ?? null,
                  })
                }
              >
                <NavIcon name="phone" size={14} />
                Llamar
              </button>
            )}
            {deal.conversation ? (
              <Link href={`/?c=${deal.conversation.id}`} style={{ ...primaryBtn, ...smBtn, textDecoration: "none" }}>
                <NavIcon name="message" size={14} />
                Abrir chat
                {deal.conversation.unreadCount > 0 && (
                  <span style={unreadPill}>{deal.conversation.unreadCount}</span>
                )}
              </Link>
            ) : (
              <span style={{ fontSize: 12, color: "var(--muted)" }}>Sin conversación</span>
            )}
          </div>
          <Field label="Título">
            <input style={field} value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => save.mutate()} />
          </Field>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Field label="Valor" style={{ flex: "1 1 190px" }}>
              <div style={{ display: "flex", gap: 6 }}>
                <input style={{ ...field, flex: 1, minWidth: 0 }} type="number" min="0" value={value} onChange={(e) => setValue(e.target.value)} onBlur={() => save.mutate()} />
                <select
                  style={{ ...field, width: 92, flex: "0 0 auto" }}
                  value={currency}
                  aria-label="Moneda"
                  onChange={(e) => {
                    setCurrency(e.target.value);
                    updateDeal(deal.id, { currency: e.target.value }).then(onChanged, () => undefined);
                  }}
                >
                  {!CURRENCIES.some((c) => c.code === currency) && <option value={currency}>{currency}</option>}
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code}
                    </option>
                  ))}
                </select>
              </div>
            </Field>
            <Field label="Etapa" style={{ flex: "1 1 140px" }}>
              <select
                style={field}
                value={deal.stageId}
                onChange={(e) => {
                  const to = stages.find((s) => s.id === e.target.value);
                  if (to && asksValue(deal, to)) onAskWon(to.id);
                  else setStage.mutate(e.target.value);
                }}
              >
                {stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Vendedor (owner)">
            <select style={field} value={deal.owner?.id ?? ""} onChange={(e) => setOwner.mutate(e.target.value || null)}>
              <option value="">— Sin asignar —</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name ?? a.email}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Etiquetas">
            <TagEditor contactId={deal.contact.id} applied={deal.tags} />
          </Field>
          <div style={{ display: "flex", gap: 8 }}>
            {won && (
              <button
                onClick={() => (asksValue(deal, won) ? onAskWon(won.id) : setStage.mutate(won.id))}
                style={{ ...primaryBtn, flex: 1, background: "#0a6b42", boxShadow: "none" }}
              >
                <NavIcon name="trophy" size={15} />
                Ganado
              </button>
            )}
            {lost && (
              <button onClick={() => onAskLost(lost.id)} style={{ ...dangerBtn, flex: 1 }}>
                <NavIcon name="x" size={15} />
                Perdido
              </button>
            )}
          </div>
          {!discarded && (
            <button
              onClick={() => {
                void confirmDialog({
                  title: "Descartar oportunidad",
                  message:
                    "No era una venta (soporte, spam, equivocación…). No se borra: queda en «Descartadas» y vuelve sola si el contacto escribe.",
                  confirmLabel: "Descartar",
                }).then((ok) => ok && onDiscard());
              }}
              style={ghostBtn}
            >
              Descartar: no es una venta
            </button>
          )}
          {(origin || leadDefs.length > 0 || looseAnswers.length > 0) && (
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 10 }} data-lead-data>
              <span style={{ fontSize: 12, color: "var(--muted)", fontWeight: 600 }}>Datos de este lead</span>
              {origin && (
                <dl className="kb-lead-origin" data-lead-origin>
                  {origin.form && (
                    <div>
                      <dt>Formulario</dt>
                      <dd>{origin.form}</dd>
                    </div>
                  )}
                  {origin.campaign && (
                    <div>
                      <dt>Campaña</dt>
                      <dd>{origin.campaign}</dd>
                    </div>
                  )}
                  {origin.ad && (
                    <div>
                      <dt>Anuncio</dt>
                      <dd>{origin.ad}</dd>
                    </div>
                  )}
                  {originUtm.map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {leadDefs.map((f) => (
                <Field key={f.id} label={f.label}>
                  {f.type === "select" ? (
                    <select style={field} value={leadFields[f.key] ?? ""} onChange={(e) => setLeadFields((v) => ({ ...v, [f.key]: e.target.value }))}>
                      <option value="">—</option>
                      {/* Lo que respondió puede no estar entre las opciones: se conserva. */}
                      {leadFields[f.key] && !f.options.includes(leadFields[f.key]!) && <option value={leadFields[f.key]}>{leadFields[f.key]}</option>}
                      {f.options.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"}
                      style={field}
                      value={leadFields[f.key] ?? ""}
                      onChange={(e) => setLeadFields((v) => ({ ...v, [f.key]: e.target.value }))}
                    />
                  )}
                </Field>
              ))}
              {looseAnswers.length > 0 && (
                <dl className="kb-lead-origin" data-lead-answers>
                  {looseAnswers.map(([k, v]) => (
                    <div key={k}>
                      <dt>{humanizeFieldKey(k)}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {leadDefs.length > 0 && (
                <button onClick={() => saveLeadFields.mutate()} disabled={saveLeadFields.isPending} style={primaryBtn}>
                  {saveLeadFields.isPending ? "Guardando…" : "Guardar datos del lead"}
                </button>
              )}
            </div>
          )}
          {contactDefs.length > 0 && (
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 10 }}>
              <span style={{ fontSize: 12, color: "var(--muted)", fontWeight: 600 }}>Datos del contacto</span>
              {contactDefs.map((f) => (
                <Field key={f.id} label={f.label}>
                  {f.type === "select" ? (
                    <select style={field} value={fields[f.key] ?? ""} onChange={(e) => setFields((v) => ({ ...v, [f.key]: e.target.value }))}>
                      <option value="">—</option>
                      {f.options.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"}
                      style={field}
                      value={fields[f.key] ?? ""}
                      onChange={(e) => setFields((v) => ({ ...v, [f.key]: e.target.value }))}
                    />
                  )}
                </Field>
              ))}
              <button onClick={() => saveFields.mutate()} disabled={saveFields.isPending} style={primaryBtn}>
                {saveFields.isPending ? "Guardando…" : "Guardar datos del contacto"}
              </button>
            </div>
          )}

          {deal.lostReason && (
            <div className="kb-lost-note">
              <NavIcon name="x" size={13} />
              <span>
                <strong>Motivo de pérdida:</strong> {deal.lostReason}
              </span>
              <button type="button" className="kb-bulk__link" onClick={() => onAskLost(deal.stageId)}>
                Cambiar
              </button>
            </div>
          )}

          <section className="kb-hist-wrap">
            <h4>Historial</h4>
            <DealHistory dealId={deal.id} />
          </section>

          {canDelete && (
            <button
              onClick={() => {
                void confirmDialog({
                  title: "Eliminar la oportunidad",
                  message: "Se eliminará con su historial. El contacto y su chat se quedan. No se puede deshacer: si solo ya no sigue, mejor «Descartar».",
                  confirmLabel: "Eliminar",
                  danger: true,
                }).then((ok) => ok && remove.mutate());
              }}
              style={dangerBtn}
              data-delete-deal
            >
              <NavIcon name="trash" size={14} />
              Eliminar oportunidad
            </button>
          )}
        </div>
      </aside>
    </>
  );
}

function StageManager({
  pipelineId,
  stages,
  onClose,
  onChanged,
  onConfigure,
}: {
  pipelineId: string;
  stages: StageDto[];
  onClose: () => void;
  onChanged: () => void;
  onConfigure: (stageId: string) => void;
}) {
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: () => createStage({ name: name.trim(), isWon: false, isLost: false, pipelineId }),
    onSuccess: () => {
      setName("");
      onChanged();
    },
  });
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => updateStage(id, { name }),
    onSuccess: onChanged,
  });
  const remove = useMutation({ mutationFn: deleteStage, onSuccess: onChanged });
  const reorder = useMutation({ mutationFn: reorderStages, onSuccess: onChanged });

  function moveStage(i: number, dir: -1 | 1) {
    const ids = stages.map((s) => s.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    reorder.mutate(ids);
  }

  return (
    <>
      <div style={backdrop} onClick={onClose} />
      <aside style={drawer}>
        <header style={drawerHeader}>
          <strong>Etapas del embudo</strong>
          <button onClick={onClose} style={closeBtn} title="Cerrar">
            <NavIcon name="x" size={16} />
          </button>
        </header>
        <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 8, overflowY: "auto" }}>
          {stages.map((s, i) => (
            <div key={s.id} style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input
                style={{ ...field, flex: 1 }}
                defaultValue={s.name}
                onBlur={(e) => {
                  if (e.target.value.trim() && e.target.value !== s.name)
                    rename.mutate({ id: s.id, name: e.target.value.trim() });
                }}
              />
              <button onClick={() => onConfigure(s.id)} style={miniBtn} title="Configurar etapa: rol, conversiones de Meta y automatizaciones" aria-label={`Configurar etapa ${s.name}`}>
                <NavIcon name="settings" size={13} />
              </button>
              <button onClick={() => moveStage(i, -1)} disabled={i === 0} style={miniBtn} title="Subir">
                <NavIcon name="arrow-up" size={13} />
              </button>
              <button onClick={() => moveStage(i, 1)} disabled={i === stages.length - 1} style={miniBtn} title="Bajar">
                <NavIcon name="arrow-down" size={13} />
              </button>
              <button
                onClick={() => {
                  void confirmDialog({ message: `¿Eliminar la etapa "${s.name}"?`, danger: true }).then(
                    (ok) => ok && remove.mutate(s.id),
                  );
                }}
                style={{ ...miniBtn, color: "var(--danger)" }}
                title="Eliminar etapa"
              >
                <NavIcon name="x" size={13} />
              </button>
            </div>
          ))}
          {remove.isError && (
            <span style={{ color: "var(--danger)", fontSize: 13 }}>{(remove.error as Error).message}</span>
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <input style={{ ...field, flex: 1 }} value={name} placeholder="Nueva etapa" onChange={(e) => setName(e.target.value)} />
            <button onClick={() => create.mutate()} disabled={!name.trim() || create.isPending} style={primaryBtn}>
              Añadir
            </button>
          </div>
          <p style={{ color: "var(--muted)", fontSize: 12.5, margin: "6px 0 0" }}>
            Para crear otros embudos o configurar la entrada automática: Ajustes › Embudos y etapas.
          </p>
        </div>
      </aside>
    </>
  );
}

function Field({ label, children, style }: { label: string; children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 5, ...style }}>
      <span style={{ fontSize: 12, color: "var(--muted)" }}>{label}</span>
      {children}
    </label>
  );
}

function PipelineError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div style={{ padding: 24, display: "flex", flexDirection: "column", gap: 12, alignItems: "flex-start" }}>
      <h2 style={{ margin: 0 }}>Embudo</h2>
      <div style={{ padding: "12px 16px", borderRadius: "var(--r-md)", background: "var(--warning-soft)", border: "1px solid var(--warning-border)", color: "var(--warning)", fontSize: 14 }}>
        No se pudo cargar el tablero: {message}
      </div>
      <button onClick={onRetry} style={primaryBtn}>
        Reintentar
      </button>
    </div>
  );
}

function PipelineSkeleton() {
  return (
    <div style={{ padding: 20 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
        <h2 style={{ margin: 0 }}>Embudo</h2>
        <div className="spinner" aria-label="Cargando" />
        <span style={{ color: "var(--muted)", fontSize: 14 }}>Cargando tablero…</span>
      </div>
      <div style={{ display: "flex", gap: 12, overflowX: "hidden" }}>
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} style={column}>
            <div className="skeleton" style={{ height: 16, width: "55%", marginBottom: 12 }} />
            {Array.from({ length: (i % 3) + 1 }).map((__, j) => (
              <div key={j} className="skeleton" style={{ height: 62, marginBottom: 8, opacity: 0.85 }} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function NewDealForm({ pipelineId, onCreated }: { pipelineId: string; onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [contactId, setContactId] = useState("");
  const [title, setTitle] = useState("");
  const [value, setValue] = useState("");

  const { data: contacts = [] } = useQuery({
    queryKey: ["contacts"],
    queryFn: () => fetchContacts(),
    enabled: open,
  });

  // Pista para el campo; el servidor decide (también mira la moneda fijada en la ficha).
  const picked = contacts.find((c) => c.id === contactId);
  const contactCur = picked ? contactCurrency(picked) : null;

  const create = useMutation({
    mutationFn: () =>
      createDeal({
        contactId,
        title: title.trim(),
        value: value ? Number(value) : undefined,
        // Sin moneda: el servidor usa la del contacto (su país o su ficha).
        pipelineId,
      }),
    onSuccess: () => {
      setOpen(false);
      setTitle("");
      setValue("");
      setContactId("");
      onCreated();
    },
    onError: (e) => toast.error((e as Error).message),
  });

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} style={primaryBtn} data-tour="pipeline-new">
        + Nueva oportunidad
      </button>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (contactId && title.trim()) create.mutate();
      }}
      style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}
    >
      <select value={contactId} onChange={(e) => setContactId(e.target.value)} required style={field}>
        <option value="">Contacto…</option>
        {contacts.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name ?? phoneLabel(c.phone)}
          </option>
        ))}
      </select>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Título" required style={field} />
      <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={`Valor${contactCur ? ` (${contactCur})` : ""}`} type="number" min="0" style={{ ...field, width: 120 }} />
      <button type="submit" disabled={create.isPending} style={primaryBtn}>
        Crear
      </button>
      <button type="button" onClick={() => setOpen(false)} style={ghostBtn}>
        Cancelar
      </button>
      {contacts.length === 0 && (
        <span style={{ color: "var(--muted)", fontSize: 12 }}>(sin contactos: recibe un mensaje primero)</span>
      )}
    </form>
  );
}

// ── Estilos ───────────────────────────────────────────────────

const column: React.CSSProperties = {
  width: 260,
  flexShrink: 0,
  background: "var(--panel)",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-lg)",
  padding: 12,
  minHeight: 200,
};

// Etiquetas de los disparadores de las automatizaciones de etapa (tooltip de la columna).
const AUTO_TRIGGER: Record<string, string> = {
  enters_stage: "Entra a la etapa",
  inbound_message: "Llega un mensaje",
  webhook: "Llega un webhook",
  no_reply: "Sin respuesta",
};

const columnHeader: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  fontWeight: 600,
  fontSize: 14,
  marginBottom: 10,
};

const card: React.CSSProperties = {
  background: "var(--surface-2)",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-sm)",
  padding: "10px 12px",
  cursor: "grab",
  boxShadow: "var(--shadow-card)",
};

const emptyEntry: React.CSSProperties = {
  padding: "12px 10px",
  borderRadius: "var(--r-sm)",
  border: "1px dashed var(--border)",
  color: "var(--muted)",
  fontSize: 12.5,
  textAlign: "center",
  lineHeight: 1.4,
};

const sourceChip: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 5,
  fontSize: 11,
  color: "var(--muted)",
  maxWidth: 120,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const discardMini: React.CSSProperties = {
  border: "none",
  background: "transparent",
  color: "var(--muted)",
  fontSize: 11.5,
  cursor: "pointer",
  padding: "2px 4px",
  borderRadius: 5,
};

const discardedNote: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  padding: "8px 10px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--warning-border)",
  background: "rgb(var(--amber-rgb) / 0.08)",
  color: "var(--warning)",
  fontSize: 13,
};

const field: React.CSSProperties = {
  padding: "8px 10px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "var(--field)",
  color: "var(--text)",
};

const cardTag: React.CSSProperties = {
  fontSize: 10.5,
  fontWeight: 500,
  padding: "1px 7px",
  borderRadius: 999,
  color: "#ffffff",
  maxWidth: 110,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const contactBlock: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  padding: "10px 12px",
  borderRadius: "var(--r-md)",
  border: "1px solid var(--border)",
  background: "var(--surface-2)",
};

const contactAvatar: React.CSSProperties = {
  display: "inline-grid",
  placeItems: "center",
  width: 38,
  height: 38,
  flexShrink: 0,
  borderRadius: "50%",
  background: "var(--accent-soft)",
  color: "var(--accent-text)",
  fontSize: 13,
  fontWeight: 700,
};

const unreadPill: React.CSSProperties = {
  minWidth: 17,
  height: 17,
  padding: "0 5px",
  borderRadius: 999,
  background: "var(--surface-2)",
  fontSize: 10.5,
  fontWeight: 700,
  display: "inline-grid",
  placeItems: "center",
};

const clearMini: React.CSSProperties = {
  display: "inline-grid",
  placeItems: "center",
  width: 20,
  height: 20,
  border: "none",
  borderRadius: 5,
  background: "transparent",
  color: "var(--muted)",
  cursor: "pointer",
  padding: 0,
};

const linkBtn: React.CSSProperties = {
  border: "none",
  background: "transparent",
  color: "var(--accent-text)",
  cursor: "pointer",
  padding: 0,
  font: "inherit",
  fontSize: 12.5,
};

const ownerAvatar: React.CSSProperties = {
  width: 22,
  height: 22,
  borderRadius: "50%",
  background: "var(--surface-3)",
  color: "var(--accent-text)",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: 11,
  fontWeight: 700,
  flexShrink: 0,
};

const backdrop: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "var(--scrim)",
  zIndex: 40,
};

const drawer: React.CSSProperties = {
  position: "fixed",
  top: 0,
  right: 0,
  height: "100vh",
  width: 380,
  maxWidth: "92vw",
  background: "var(--panel-2)",
  borderLeft: "1px solid var(--border)",
  zIndex: 41,
  display: "flex",
  flexDirection: "column",
  boxShadow: "-8px 0 24px rgb(var(--shadow-rgb) / 0.4)",
};

const drawerHeader: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  padding: 16,
  borderBottom: "1px solid var(--border)",
  fontSize: 16,
};

const closeBtn: React.CSSProperties = {
  background: "transparent",
  border: "none",
  color: "var(--muted)",
  fontSize: 18,
  cursor: "pointer",
};

const miniBtn: React.CSSProperties = {
  padding: "6px 9px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "transparent",
  color: "var(--text)",
  cursor: "pointer",
  fontSize: 13,
};
