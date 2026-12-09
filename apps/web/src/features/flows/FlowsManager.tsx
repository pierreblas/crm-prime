"use client";

import { readableInk } from "@/lib/readable-ink";
import { NavIcon } from "@/components/NavIcons";
import { useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { triggersShort } from "./flowShared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { confirmDialog } from "@/lib/confirm";
import type { FlowSummary } from "@crm/shared";
import { createFlow, deleteFlow, fetchFlow, fetchFlows, fetchPipeline } from "@/lib/bff";
import { FlowBuilder } from "./FlowBuilder";
import { duplicateFlowInput, flowExportFile, parseFlowImport } from "./flowTransfer";

type View = { kind: "list" } | { kind: "edit"; id: string | null };

export function FlowsManager() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>({ kind: "list" });

  const { data, isPending, isError, error } = useQuery({
    queryKey: ["flows"],
    queryFn: fetchFlows,
  });
  const { data: pipeline } = useQuery({
    queryKey: ["pipeline", "default", "open"],
    queryFn: () => fetchPipeline(),
  });

  const remove = useMutation({
    mutationFn: deleteFlow,
    onSuccess: () => {
      toast.success("Flujo eliminado");
      queryClient.invalidateQueries({ queryKey: ["flows"] });
    },
  });

  // Duplicar e importar crean un flujo nuevo, inactivo: dos flujos con la misma
  // palabra clave competirían por los mismos mensajes.
  const duplicate = useMutation({
    mutationFn: async (id: string) => createFlow(duplicateFlowInput(await fetchFlow(id))),
    onSuccess: (f) => {
      toast.success(`Creada «${f.name}», inactiva. Edítala y actívala cuando esté lista.`);
      queryClient.invalidateQueries({ queryKey: ["flows"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const exportFlow = useMutation({
    mutationFn: async (id: string) => {
      const file = flowExportFile(await fetchFlow(id));
      const url = URL.createObjectURL(new Blob([file.content], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = file.fileName;
      a.click();
      URL.revokeObjectURL(url);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const importFlow = useMutation({
    mutationFn: async (file: File) => {
      const parsed = parseFlowImport(await file.text());
      if (!parsed.ok) throw new Error(parsed.error);
      return createFlow(parsed.input);
    },
    onSuccess: (f) => {
      toast.success(`Importado «${f.name}», inactivo y para cualquier número. Revísalo antes de activarlo.`);
      queryClient.invalidateQueries({ queryKey: ["flows"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const importInput = useRef<HTMLInputElement>(null);

  if (view.kind === "edit") {
    return (
      <FlowBuilder
        flowId={view.id}
        channels={data?.channels ?? []}
        bots={data?.bots ?? []}
        // Todas las etapas de todos los embudos; con más de uno, el nombre
        // lleva el embudo delante para distinguirlas.
        stages={(pipeline?.stagesAll ?? []).map((s) => ({
          id: s.id,
          name: (pipeline?.pipelines.length ?? 0) > 1 ? `${s.pipelineName} › ${s.name}` : s.name,
        }))}
        agents={data?.agents ?? []}
        flows={data?.flows ?? []}
        onBack={() => setView({ kind: "list" })}
      />
    );
  }

  const flows = data?.flows ?? [];

  return (
    <div style={{ maxWidth: 900, margin: "0 auto", padding: 24 }}>
      <div style={header}>
        <div>
          <h2 style={{ margin: 0 }}>Flujos de conversación</h2>
          <p style={{ color: "var(--muted)", marginTop: 6, marginBottom: 0 }}>
            Automatiza conversaciones con un constructor visual: arrastra bloques,
            conéctalos y define qué responde el bot en cada paso.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
          <button onClick={() => importInput.current?.click()} style={ghost} disabled={importFlow.isPending} title="Crear un flujo desde un archivo descargado con «Exportar»">
            {importFlow.isPending ? "Importando…" : "Importar"}
          </button>
          <input
            ref={importInput}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) importFlow.mutate(file);
            }}
          />
          <button onClick={() => setView({ kind: "edit", id: null })} style={primary}>
            + Nuevo flujo
          </button>
        </div>
      </div>

      {isPending && <p style={muted}>Cargando…</p>}
      {isError && <p style={{ color: "var(--danger)" }}>{(error as Error).message}</p>}

      <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 20 }}>
        {flows.map((f) => (
          <FlowRow
            key={f.id}
            flow={f}
            onEdit={() => setView({ kind: "edit", id: f.id })}
            onDuplicate={() => duplicate.mutate(f.id)}
            onExport={() => exportFlow.mutate(f.id)}
            busy={(duplicate.isPending && duplicate.variables === f.id) || (exportFlow.isPending && exportFlow.variables === f.id)}
            onDelete={() => {
              void confirmDialog({
                message: `¿Eliminar el flujo "${f.name}"?`,
                danger: true,
              }).then((ok) => ok && remove.mutate(f.id));
            }}
          />
        ))}
        {!isPending && flows.length === 0 && (
          <div style={empty}>
            <div style={{ color: "var(--muted)", opacity: 0.6 }}>
              <NavIcon name="flow" size={34} />
            </div>
            <p style={muted}>
              Aún no hay flujos. Crea el primero y arrástralo a tu gusto.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function FlowRow({
  flow,
  onEdit,
  onDuplicate,
  onExport,
  busy,
  onDelete,
}: {
  flow: FlowSummary;
  onEdit: () => void;
  onDuplicate: () => void;
  onExport: () => void;
  busy: boolean;
  onDelete: () => void;
}) {
  return (
    <div style={row}>
      <span style={dot(flow.isActive ? "var(--accent)" : "var(--muted)")} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <strong style={{ fontSize: 15 }}>{flow.name}</strong>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
          <span style={badge("#3f5b6b")}>
            {triggersShort(flow.triggerTypes)}
          </span>
          <span
            style={{
              ...badge(flow.channel ? "#1f5a6f" : "#3f5b6b"),
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
            }}
          >
            {flow.channel ? (
              <>
                <NavIcon name="whatsapp" size={11} />
                {flow.channel.label ?? flow.channel.displayPhoneNumber}
              </>
            ) : (
              "cualquier número"
            )}
          </span>
          <span style={badge("#3f5b6b")}>{flow.nodeCount} bloques</span>
          {!flow.isActive && <span style={badge("#8a5300")}>inactivo</span>}
        </div>
        {flow.stats && flow.stats.started > 0 && <FlowStatsLine stats={flow.stats} />}
      </div>
      <button onClick={onEdit} style={ghost}>
        Editar
      </button>
      <button onClick={onDuplicate} style={ghost} disabled={busy} title="Crear una copia inactiva para editarla aparte">
        Duplicar
      </button>
      <button onClick={onExport} style={ghost} disabled={busy} title="Descargar el flujo en un archivo para importarlo en otra cuenta">
        Exportar
      </button>
      <button
        onClick={onDelete}
        style={{ ...ghost, color: "var(--danger)", borderColor: "var(--danger-border)" }}
      >
        Eliminar
      </button>
    </div>
  );
}

/** «Últimos 7 días: 20 entraron · 9 terminaron · 2 sin responder…»: solo lo que no es cero. */
function FlowStatsLine({ stats: s }: { stats: NonNullable<FlowSummary["stats"]> }) {
  const parts: Array<{ text: string; warn?: boolean }> = [
    { text: `${s.started} ${s.started === 1 ? "entró" : "entraron"}` },
    ...(s.completed ? [{ text: `${s.completed} ${s.completed === 1 ? "terminó" : "terminaron"}` }] : []),
    ...(s.handedOff ? [{ text: `${s.handedOff} a una persona o a la IA` }] : []),
    ...(s.waiting ? [{ text: `${s.waiting} esperando` }] : []),
    ...(s.silent ? [{ text: `${s.silent} sin responder`, warn: true }] : []),
    ...(s.stopped ? [{ text: `${s.stopped} con error`, warn: true }] : []),
  ];
  return (
    <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 6 }} data-flow-stats>
      Últimos 7 días:{" "}
      {parts.map((p, i) => (
        <span key={p.text} style={p.warn ? { color: "var(--warning)", fontWeight: 600 } : undefined}>
          {i > 0 ? " · " : ""}
          {p.text}
        </span>
      ))}
    </div>
  );
}

const header: React.CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  justifyContent: "space-between",
  gap: 16,
};

const row: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  padding: "14px 16px",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-md)",
  background: "var(--panel)",
  boxShadow: "var(--shadow-card)",
};

const empty: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 12,
  textAlign: "center",
  padding: "70px 24px",
  border: "1px dashed var(--border)",
  borderRadius: "var(--r-lg)",
};

const muted: React.CSSProperties = { color: "var(--muted)", fontSize: 14 };

const primary: React.CSSProperties = {
  padding: "10px 18px",
  borderRadius: "var(--r-sm)",
  border: "none",
  background: "var(--accent)",
  color: "var(--accent-ink)",
  fontWeight: 600,
  cursor: "pointer",
};

const ghost: React.CSSProperties = {
  padding: "8px 14px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "transparent",
  color: "var(--muted)",
  cursor: "pointer",
  fontSize: 13,
};

function dot(color: string): React.CSSProperties {
  return { width: 9, height: 9, borderRadius: "50%", background: color, flexShrink: 0 };
}

function badge(bg: string): React.CSSProperties {
  return {
    fontSize: 11,
    padding: "2px 8px",
    borderRadius: 999,
    background: bg,
    color: readableInk(bg),
  };
}
