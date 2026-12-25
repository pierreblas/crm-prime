"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { formatMoney, type DashboardDto, type DashboardKpi, type DashboardPeriod } from "@crm/shared";
import { NavIcon, type IconName } from "@/components/NavIcons";
import { fetchDashboard } from "@/lib/bff";
import { Funnel, Heatmap, HBars, StackedBars, TimeChart } from "./charts";
import { AdSales } from "./AdSales";
import { SourceMark } from "./SourceMark";
import { DiagnosisBanner } from "./DiagnosisBanner";
import {
  BLOCK,
  DEFAULT_LAYOUT,
  hiddenBlocks,
  isDefaultLayout,
  moveBlock,
  readLayout,
  toggleBlock,
  visibleBlocks,
  type BlockId,
  type PanelLayout,
} from "./panel-layout";

const PERIODS: { key: DashboardPeriod; label: string }[] = [
  { key: "7d", label: "7 días" },
  { key: "30d", label: "30 días" },
  { key: "90d", label: "90 días" },
];

/** Dónde se guarda el orden del Panel de cada persona (en su navegador). */
const LAYOUT_KEY = "driony.panel.orden";

const C = {
  blue: "var(--chart-1)",
  lemon: "var(--chart-2)",
  green: "var(--positive)",
  amber: "var(--warning)",
  muted: "rgb(var(--mist-rgb) / .55)",
};

/** "45 s", "4 min", "1,5 h", "2 d". */
export function duration(sec: number | null): string {
  if (sec === null) return "—";
  if (sec < 60) return `${Math.max(1, Math.round(sec))} s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  if (sec < 86400) return `${(sec / 3600).toLocaleString("es", { maximumFractionDigits: 1 })} h`;
  return `${(sec / 86400).toLocaleString("es", { maximumFractionDigits: 1 })} d`;
}

const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)} %`);

/** Importe corto para tarjetas y ejes: sin decimales y en miles si hace falta. */
function moneyShort(n: number, currency: string): string {
  try {
    return new Intl.NumberFormat("es", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
      notation: n >= 100_000 ? "compact" : "standard",
    }).format(n);
  } catch {
    return `${Math.round(n)} ${currency}`;
  }
}

const compactNum = (n: number) =>
  new Intl.NumberFormat("es", { notation: n >= 10_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(n);

/**
 * Panel: cómo va el negocio. Conversaciones, velocidad de respuesta, lo que
 * resuelve la IA, de dónde vienen los leads, el embudo, las ventas y el
 * equipo. Todo en la zona horaria de quien mira.
 *
 * Cada persona lo acomoda con «Organizar»: mueve los bloques antes o después y
 * oculta los que no usa. Las cifras de arriba se quedan donde están. Se guarda
 * en el navegador, no en la cuenta.
 */
/**
 * `diagnosis`: muestra la invitación al diagnóstico gratis (administrador del
 * SaaS), con el subdominio de la empresa en el mensaje.
 */
export function Dashboard({ diagnosis }: { diagnosis?: { orgSlug: string | null } }) {
  const [period, setPeriod] = useState<DashboardPeriod>("30d");
  const [pipelineId, setPipelineId] = useState<string | undefined>(undefined);
  const tz = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC";
  const { data, isPending, isError, refetch, isFetching } = useQuery({
    queryKey: ["dashboard", period, tz, pipelineId],
    queryFn: () => fetchDashboard(period, tz, pipelineId),
    placeholderData: keepPreviousData,
    refetchInterval: 120_000,
  });

  const [layout, setLayout] = useState<PanelLayout>(DEFAULT_LAYOUT);
  const [editing, setEditing] = useState(false);
  // Lo que se acaba de mover, para decirlo a quien usa lector de pantalla y
  // devolver el foco al mismo botón (al cambiar de sitio, el navegador lo suelta).
  const [said, setSaid] = useState("");
  const refocus = useRef<{ id: BlockId; move: -1 | 1 } | null>(null);
  const blocksRef = useRef<HTMLDivElement | null>(null);
  // Lo guardado se lee tras montar: en el servidor no hay navegador.
  useEffect(() => {
    try {
      setLayout(readLayout(window.localStorage.getItem(LAYOUT_KEY)));
    } catch {
      /* navegación privada: el orden de fábrica */
    }
  }, []);
  const change = (next: PanelLayout) => {
    setLayout(next);
    try {
      if (isDefaultLayout(next)) window.localStorage.removeItem(LAYOUT_KEY);
      else window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
    } catch {
      /* sin almacenamiento: vale para esta visita */
    }
  };
  const move = (id: BlockId, delta: -1 | 1) => {
    const next = moveBlock(layout, id, delta);
    if (next === layout) return;
    refocus.current = { id, move: delta };
    const shown = visibleBlocks(next);
    setSaid(`${BLOCK[id].title}: puesto ${shown.indexOf(id) + 1} de ${shown.length}`);
    change(next);
  };
  useEffect(() => {
    const target = refocus.current;
    if (!target) return;
    refocus.current = null;
    const bar = blocksRef.current?.querySelector(`[data-block="${target.id}"]`);
    // Si llegó a un extremo, ese botón queda apagado: el foco pasa al otro.
    const same = bar?.querySelector<HTMLButtonElement>(`[data-move="${target.move}"]:not(:disabled)`);
    (same ?? bar?.querySelector<HTMLButtonElement>("[data-move]:not(:disabled)"))?.focus();
  }, [layout]);
  const shown = visibleBlocks(layout);
  const hidden = hiddenBlocks(layout);

  return (
    <div className={`dash${editing ? " is-editing" : ""}`}>
      <header className="dash__head">
        <div>
          <h1>Panel</h1>
          <p>
            {data
              ? `Últimos ${period.replace("d", "")} días, comparado con los ${period.replace("d", "")} anteriores.`
              : "Cómo va tu negocio."}
          </p>
        </div>
        <div className="dash__controls">
          {data && data.kpis.awaitingNow > 0 && (
            <Link href="/" className="dash__alert">
              <span className="dash__pulse" />
              {data.kpis.awaitingNow === 1 ? "1 cliente esperando respuesta" : `${data.kpis.awaitingNow} clientes esperando respuesta`}
            </Link>
          )}
          <div className="seg" role="tablist" aria-label="Periodo">
            {PERIODS.map((p) => (
              <button key={p.key} role="tab" aria-selected={period === p.key} onClick={() => setPeriod(p.key)}>
                {p.label}
              </button>
            ))}
          </div>
          {editing ? (
            <>
              {!isDefaultLayout(layout) && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => change(DEFAULT_LAYOUT)} data-panel-reset>
                  Restablecer
                </button>
              )}
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setEditing(false)} data-panel-done>
                <NavIcon name="check" size={13} />
                Listo
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(true)} data-panel-organize>
              <NavIcon name="grid" size={13} />
              Organizar
            </button>
          )}
        </div>
      </header>

      {editing && (
        <p className="dash__editnote" data-panel-editnote>
          Mueve cada bloque antes o después con las flechas, u ocúltalo. Queda guardado en este navegador.
        </p>
      )}
      <p className="dash__sr" aria-live="polite">
        {said}
      </p>

      {diagnosis && <DiagnosisBanner orgSlug={diagnosis.orgSlug} />}

      {isError && (
        <p style={{ color: "var(--danger)" }}>
          No se pudo cargar el panel.{" "}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refetch()}>
            Reintentar
          </button>
        </p>
      )}
      {isPending && <Skeleton />}
      {data && (
        <div className={`dash__body${isFetching ? " is-loading" : ""}`}>
          <Kpis data={data} />

          <PanelBlocks
            data={data}
            period={period}
            setPipelineId={setPipelineId}
            shown={shown}
            editing={editing}
            onMove={move}
            onHide={(id) => change(toggleBlock(layout, id))}
            innerRef={blocksRef}
          />

          {editing && hidden.length > 0 && (
            <div className="dash__hidden" data-panel-hidden>
              <span>Ocultos</span>
              {hidden.map((id) => (
                <button key={id} type="button" className="btn btn-ghost btn-sm" onClick={() => change(toggleBlock(layout, id))} data-panel-show={id}>
                  <NavIcon name="plus" size={13} />
                  {BLOCK[id].title}
                </button>
              ))}
            </div>
          )}
          {!editing && hidden.length > 0 && (
            <p className="dash__hiddennote" data-panel-hiddennote>
              {hidden.length === 1 ? "Hay 1 bloque oculto." : `Hay ${hidden.length} bloques ocultos.`}{" "}
              <button type="button" onClick={() => setEditing(true)}>
                Organizar
              </button>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Los bloques del Panel en el orden de cada persona. Los anchos ocupan la fila
 * entera; los demás la comparten. Al organizar, cada uno lleva encima su barra:
 * antes, después y ocultar.
 */
function PanelBlocks({
  data,
  period,
  setPipelineId,
  shown,
  editing,
  onMove,
  onHide,
  innerRef,
}: {
  data: DashboardDto;
  period: DashboardPeriod;
  setPipelineId: (id: string) => void;
  shown: BlockId[];
  editing: boolean;
  onMove: (id: BlockId, delta: -1 | 1) => void;
  onHide: (id: BlockId) => void;
  innerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const blocks: Record<BlockId, ReactNode> = {
    activity: (
      <section className="dash__card dash__wide">
        <CardHead icon="inbox" title="Actividad" hint="Conversaciones nuevas y mensajes de clientes por día" />
        <TimeChart
          days={data.daily.map((d) => d.day)}
          series={[
            { key: "inbound", label: "Mensajes de clientes", color: C.blue, values: data.daily.map((d) => d.inbound) },
            { key: "conv", label: "Conversaciones nuevas", color: C.lemon, values: data.daily.map((d) => d.conversations), kind: "line" },
          ]}
        />
      </section>
    ),
    ads: <AdSales period={period} />,
    responders: (
      <section className="dash__card">
        <CardHead
          icon="bot"
          title="Quién responde"
          hint={`La IA dio el ${pct(data.kpis.aiShare.value)} de las respuestas`}
        />
        <StackedBars
          days={data.daily.map((d) => d.day)}
          series={[
            { key: "ai", label: "IA", color: C.lemon, values: data.daily.map((d) => d.outboundAi) },
            { key: "human", label: "Equipo", color: C.blue, values: data.daily.map((d) => d.outboundHuman) },
          ]}
        />
      </section>
    ),
    sources: (
      <section className="dash__card">
        <CardHead icon="target" title="De dónde vienen los leads" hint={`${data.kpis.leads.value ?? 0} contactos nuevos`} />
        {data.sources.length ? (
          <HBars items={data.sources.map((s) => ({ label: s.name, value: s.count, mark: <SourceMark source={s} /> }))} />
        ) : (
          <Empty text="Sin contactos nuevos en este periodo." />
        )}
      </section>
    ),
    loss: (
      <section className="dash__card" data-dash-loss>
        <CardHead icon="x" title="Por qué se pierden" hint={`${data.lossReasons.reduce((a, r) => a + r.count, 0)} perdidas en el periodo`} />
        {data.lossReasons.length ? (
          <HBars items={data.lossReasons.map((r) => ({ label: r.reason, value: r.count }))} />
        ) : (
          <Empty text="Sin oportunidades perdidas en este periodo." />
        )}
      </section>
    ),
    funnel: (
      <section className="dash__card">
        <div className="dash__cardhead">
          <CardHead icon="pipeline" title="Embudo" hint="Oportunidades abiertas por etapa" />
          {data.funnel.pipelines.length > 1 && (
            <select
              className="field field-sm"
              style={{ width: "auto" }}
              value={data.funnel.pipelineId ?? ""}
              onChange={(e) => setPipelineId(e.target.value)}
              aria-label="Embudo"
            >
              {data.funnel.pipelines.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </div>
        {data.funnel.stages.some((s) => s.count > 0) ? (
          <Funnel stages={data.funnel.stages} money={(n) => moneyShort(n, data.currency)} />
        ) : (
          <Empty text="No hay oportunidades en este embudo." />
        )}
      </section>
    ),
    won: (
      <section className="dash__card">
        <CardHead
          icon="trophy"
          title="Ventas ganadas"
          hint={`${data.kpis.wonCount.value ?? 0} ${data.kpis.wonCount.value === 1 ? "cerrada" : "cerradas"} · ${moneyShort(data.kpis.wonValue.value ?? 0, data.currency)}`}
        />
        {data.daily.some((d) => d.wonValue > 0) ? (
          <StackedBars
            days={data.daily.map((d) => d.day)}
            series={[{ key: "won", label: "Ganado", color: C.green, values: data.daily.map((d) => d.wonValue) }]}
            format={(n) => formatMoney(n, data.currency)}
            axisFormat={compactNum}
          />
        ) : (
          <Empty
            text={
              (data.kpis.wonCount.value ?? 0) > 0
                ? "Hay ventas cerradas, pero sin valor. Pon el valor en cada oportunidad para verlo aquí."
                : "Sin ventas cerradas en este periodo."
            }
          />
        )}
      </section>
    ),
    heatmap: (
      <section className="dash__card">
        <CardHead icon="clock" title="Cuándo escriben tus clientes" hint="Mensajes por día y hora" />
        {data.heatmap.flat().some((v) => v > 0) ? <Heatmap data={data.heatmap} /> : <Empty text="Sin mensajes en este periodo." />}
      </section>
    ),
    team: (
      <section className="dash__card">
        <CardHead icon="user" title="Equipo" hint="Conversaciones con actividad en el periodo" />
        {data.team.length ? <Team rows={data.team} /> : <Empty text="Sin conversaciones en este periodo." />}
      </section>
    ),
  };

  return (
    <div className="dash__grid" ref={innerRef} data-panel-blocks>
      {shown.map((id, i) => {
        const { title, wide } = BLOCK[id];
        return (
          <div key={id} className={`dash__block${wide ? " dash__block--wide" : ""}`} data-block={id}>
            {editing && (
              <div className="dash__blockbar">
                {/* El título ya está en la tarjeta de debajo: aquí, su puesto. */}
                <span>
                  Puesto {i + 1} de {shown.length}
                </span>
                <div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    aria-label={`Mover «${title}» antes`}
                    title="Mover antes"
                    disabled={i === 0}
                    onClick={() => onMove(id, -1)}
                    data-move="-1"
                  >
                    <NavIcon name="arrow-up" size={14} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    aria-label={`Mover «${title}» después`}
                    title="Mover después"
                    disabled={i === shown.length - 1}
                    onClick={() => onMove(id, 1)}
                    data-move="1"
                  >
                    <NavIcon name="arrow-down" size={14} />
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={shown.length <= 1} onClick={() => onHide(id)} data-hide>
                    Ocultar
                  </button>
                </div>
              </div>
            )}
            {blocks[id]}
          </div>
        );
      })}
    </div>
  );
}

function Kpis({ data }: { data: DashboardDto }) {
  const k = data.kpis;
  const money = (n: number) => moneyShort(n, data.currency);
  const won = k.wonCount.value ?? 0;
  return (
    <section className="dash__kpis">
      <Kpi tone="blue" icon="inbox" label="Conversaciones" kpi={k.conversations} format={(n) => n.toLocaleString("es")} hint="nuevas" />
      <Kpi tone="lemon" icon="trophy" label="Ventas ganadas" kpi={k.wonValue} format={money} hint={won === 1 ? "1 oportunidad" : `${won} oportunidades`} />
      <Kpi tone="sea" icon="clock" label="Primera respuesta" kpi={k.firstResponseSec} format={duration} lowerIsBetter hint="mediana" />
      <Kpi icon="user" label="Leads nuevos" kpi={k.leads} format={(n) => n.toLocaleString("es")} />
      <Kpi icon="bot" label="Respondido por IA" kpi={k.aiShare} format={(n) => pct(n)} ratio />
      <Kpi icon="target" label="Tasa de cierre" kpi={k.winRate} format={(n) => pct(n)} ratio hint="ganadas / cerradas" />
    </section>
  );
}

function Kpi({
  tone,
  icon,
  label,
  kpi,
  format,
  hint,
  lowerIsBetter,
  ratio,
}: {
  tone?: "blue" | "lemon" | "sea";
  icon: IconName;
  label: string;
  kpi: DashboardKpi;
  format: (n: number) => string;
  hint?: string;
  lowerIsBetter?: boolean;
  ratio?: boolean;
}) {
  const { value, prev } = kpi;
  let delta: { text: string; good: boolean } | null = null;
  if (value !== null && prev !== null) {
    if (ratio) {
      const pp = Math.round((value - prev) * 100);
      if (pp !== 0) delta = { text: `${pp > 0 ? "+" : ""}${pp} pts`, good: pp > 0 };
    } else if (prev > 0) {
      const ch = Math.round(((value - prev) / prev) * 100);
      if (ch !== 0) delta = { text: `${ch > 0 ? "+" : ""}${ch} %`, good: lowerIsBetter ? ch < 0 : ch > 0 };
    } else if (value > 0 && !lowerIsBetter) {
      delta = { text: "antes 0", good: true };
    }
  }
  return (
    <div className="dash__kpi" data-tone={tone}>
      <span className="dash__kpilabel">
        <NavIcon name={icon} size={14} />
        {label}
      </span>
      <strong>{value === null ? "—" : format(value)}</strong>
      <span className="dash__kpifoot">
        {delta && <span className={`dash__delta ${delta.good ? "is-good" : "is-bad"}`}>{delta.text}</span>}
        {hint && <small>{hint}</small>}
      </span>
    </div>
  );
}

function Team({ rows }: { rows: DashboardDto["team"] }) {
  return (
    <table className="dash__table">
      <thead>
        <tr>
          <th>Vendedor</th>
          <th className="num">Chats</th>
          <th className="num">Cerrados</th>
          <th className="num">Esperando</th>
          <th className="num">1ª respuesta</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.userId ?? "none"}>
            <td className={r.userId ? "" : "dash__muted"}>{r.name}</td>
            <td className="num">{r.conversations}</td>
            <td className="num">{r.closed}</td>
            <td className="num">{r.awaiting > 0 ? <span className="dash__waiting">{r.awaiting}</span> : 0}</td>
            <td className="num">{duration(r.firstResponseSec)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CardHead({ icon, title, hint }: { icon: IconName; title: string; hint?: string }) {
  return (
    <div className="dash__title">
      <h2>
        <NavIcon name={icon} size={15} />
        {title}
      </h2>
      {hint && <span>{hint}</span>}
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="dash__empty">{text}</p>;
}

function Skeleton() {
  return (
    <div className="dash__body">
      <section className="dash__kpis">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="skeleton" style={{ height: 104, borderRadius: "var(--r-lg)" }} />
        ))}
      </section>
      <div className="skeleton" style={{ height: 300, borderRadius: "var(--r-lg)" }} />
    </div>
  );
}
