"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import type { Node } from "@xyflow/react";
import type { FlowNodeData, FlowRunDto, FlowRunStatus } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { fetchFlowRuns } from "@/lib/bff";
import { NODE_META } from "./flowShared";

/** Cómo se dice cada estado de un arranque, y su color. */
export const RUN_STATUS: Record<FlowRunStatus, { label: string; color: string }> = {
  running: { label: "En curso", color: "var(--muted)" },
  waiting: { label: "Esperando", color: "light-dark(#6b5a12, #f0d98a)" },
  completed: { label: "Terminó", color: "var(--positive)" },
  silent: { label: "Terminó sin responder", color: "var(--warning)" },
  handed_off: { label: "Pasó a otro", color: "light-dark(#3c5a8a, #a9c4f0)" },
  stopped: { label: "Se detuvo", color: "var(--danger)" },
};

/** «Condición», «Enviar mensaje · Hola, ¿en qué…»: un bloque reconocible en una línea. */
export function nodeLabel(nodes: Node[], id: string | null): string | null {
  if (!id) return null;
  const n = nodes.find((x) => x.id === id);
  if (!n) return "un bloque que ya no existe";
  const meta = NODE_META[n.type ?? ""];
  const text = ((n.data as FlowNodeData).text ?? "").trim();
  return `${meta?.label ?? n.type}${text ? ` · ${text.length > 28 ? `${text.slice(0, 28)}…` : text}` : ""}`;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString("es", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Registro del flujo: los últimos arranques (quién entró, cómo terminó y en
 * qué bloque se quedó) y, arriba, dónde se quedan más. Lo que antes no se veía
 * y obligaba a adivinar por qué un flujo «no mandaba».
 */
export function FlowRuns({ flowId, nodes, onFocusNode, onClose }: { flowId: string | null; nodes: Node[]; onFocusNode: (id: string) => void; onClose: () => void }) {
  const { data: runs = [], isPending, isError } = useQuery({
    queryKey: ["flow-runs", flowId],
    queryFn: () => fetchFlowRuns(flowId!),
    enabled: !!flowId,
    refetchInterval: 20_000,
  });
  // Dónde se quedan los que no terminaron bien (esperando, sin responder o detenidos).
  const stuck = new Map<string, { count: number; status: FlowRunStatus }>();
  for (const r of runs) {
    if (!r.lastNodeId || (r.status !== "waiting" && r.status !== "silent" && r.status !== "stopped")) continue;
    const prev = stuck.get(r.lastNodeId);
    stuck.set(r.lastNodeId, { count: (prev?.count ?? 0) + 1, status: prev?.status ?? r.status });
  }
  const tops = [...stuck.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 5);

  return (
    <aside style={panel} data-flow-runs>
      <header style={header}>
        <span style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
          <NavIcon name="rows" size={16} />
          Registro
        </span>
        <button onClick={onClose} style={closeBtn} title="Cerrar" aria-label="Cerrar">
          <NavIcon name="x" size={15} />
        </button>
      </header>
      <div style={{ overflowY: "auto", padding: "10px 14px", display: "flex", flexDirection: "column", gap: 10 }}>
        {!flowId && <p style={muted}>Guarda el flujo para ver su registro.</p>}
        {flowId && isPending && <p style={muted}>Cargando…</p>}
        {flowId && isError && <p style={{ ...muted, color: "var(--danger)" }}>No se pudo cargar el registro.</p>}
        {flowId && !isPending && !isError && runs.length === 0 && (
          <p style={muted}>Todavía no arrancó en ninguna conversación. Cuando lo haga, aquí verás quién entró y cómo terminó.</p>
        )}
        {tops.length > 0 && (
          <section>
            <div style={sectionTitle}>Dónde se quedan</div>
            {tops.map(([id, v]) => (
              <button key={id} type="button" style={stuckRow} onClick={() => onFocusNode(id)} title="Ver el bloque">
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{nodeLabel(nodes, id)}</span>
                <span style={{ color: RUN_STATUS[v.status].color, fontWeight: 600 }}>{v.count}</span>
              </button>
            ))}
          </section>
        )}
        {runs.length > 0 && <div style={sectionTitle}>Últimos {runs.length}</div>}
        {runs.map((r) => (
          <RunRow key={r.id} run={r} nodes={nodes} onFocusNode={onFocusNode} />
        ))}
      </div>
    </aside>
  );
}

function RunRow({ run: r, nodes, onFocusNode }: { run: FlowRunDto; nodes: Node[]; onFocusNode: (id: string) => void }) {
  const st = RUN_STATUS[r.status];
  const at = nodeLabel(nodes, r.lastNodeId);
  return (
    <div style={runRow} data-run-status={r.status}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <Link href={`/?c=${r.conversationId}`} style={{ fontWeight: 600, color: "var(--text)", flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title="Abrir el chat">
          {r.contactName}
        </Link>
        <span style={{ fontSize: 11.5, color: "var(--muted)", flexShrink: 0 }}>{when(r.startedAt)}</span>
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: 12 }}>
        <span style={{ color: st.color, fontWeight: 600 }}>{st.label}</span>
        {at && r.lastNodeId && (
          <button type="button" style={linkBtn} onClick={() => onFocusNode(r.lastNodeId!)} title="Ver el bloque">
            en «{at}»
          </button>
        )}
        {r.origin === "event" && <span style={{ color: "var(--muted)" }}>· por un evento</span>}
      </div>
      {r.note && <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.4 }}>{r.note}</div>}
    </div>
  );
}

const panel: React.CSSProperties = { width: 330, flexShrink: 0, borderLeft: "1px solid var(--border)", display: "flex", flexDirection: "column", minHeight: 0, background: "var(--panel)" };
const header: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 14px", borderBottom: "1px solid var(--border)", fontSize: 13.5 };
const closeBtn: React.CSSProperties = { display: "inline-flex", alignItems: "center", justifyContent: "center", padding: 4, borderRadius: 6, border: "none", background: "transparent", color: "var(--muted)", cursor: "pointer" };
const muted: React.CSSProperties = { color: "var(--muted)", fontSize: 13, margin: 0, lineHeight: 1.45 };
const sectionTitle: React.CSSProperties = { fontSize: 11, fontWeight: 700, letterSpacing: 0.4, textTransform: "uppercase", color: "var(--muted)", margin: "4px 0 6px" };
const stuckRow: React.CSSProperties = { display: "flex", gap: 8, alignItems: "center", width: "100%", padding: "6px 8px", border: "1px solid var(--border)", borderRadius: "var(--r-sm)", background: "transparent", color: "var(--text)", fontSize: 12.5, cursor: "pointer", marginBottom: 6, textAlign: "left" };
const runRow: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 3, padding: "8px 10px", border: "1px solid var(--border)", borderRadius: "var(--r-sm)" };
const linkBtn: React.CSSProperties = { border: "none", background: "transparent", padding: 0, color: "var(--accent-text)", cursor: "pointer", fontSize: 12, textAlign: "left" };
