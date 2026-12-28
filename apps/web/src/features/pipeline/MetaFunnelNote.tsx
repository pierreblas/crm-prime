"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { StageDto } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { ghostBtn, smBtn } from "@/components/ui";
import { fetchConversions, updateStage } from "@/lib/bff";
import { toast } from "@/lib/toast";
import { funnelSentence, metaActivation, metaFunnel, withGap, type MetaActivation, type MetaGap } from "./metaFunnel";

/**
 * ¿Están encendidas las conversiones? Lo configurado en las etapas no llega a
 * Meta hasta que se activan en Integraciones, así que se dice aquí mismo. Solo
 * lo sabe un administrador: a los demás la consulta les falla y no se les dice nada.
 */
export function useMetaActivation(): MetaActivation {
  const { data } = useQuery({ queryKey: ["conversions"], queryFn: fetchConversions, retry: false, staleTime: 60_000 });
  return metaActivation(data);
}

/**
 * El resumen de un embudo frente a Meta, bajo sus etapas: qué avisa y al llegar
 * a cuál, qué etapa con rol se quedó sin su evento (con un botón para ponerlo)
 * y si las conversiones están encendidas. Antes todo esto había que deducirlo
 * abriendo el engranaje de cada etapa y yendo a Integraciones.
 */
export function MetaFunnelNote({ stages, onChanged }: { stages: StageDto[]; onChanged: () => void }) {
  const funnel = metaFunnel(stages);
  const activation = useMetaActivation();
  const add = useMutation({
    mutationFn: async (gaps: MetaGap[]) => {
      for (const g of gaps) {
        const stage = stages.find((s) => s.id === g.stageId);
        if (stage) await updateStage(stage.id, { conversionEvents: withGap(stage, g) });
      }
    },
    onSuccess: (_r, gaps) => {
      onChanged();
      toast.success(gaps.length === 1 ? `«${gaps[0]!.stageName}» ya avisa a Meta ${gaps[0]!.missing}` : "Listo: este embudo ya avisa a Meta de lo recomendado");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const off = funnel.reports && activation.state === "off";

  return (
    <div style={box} data-meta-funnel={funnel.reports ? "on" : "off"}>
      <div style={title}>
        <NavIcon name="target" size={14} /> Lo que este embudo le avisa a Meta
      </div>
      {funnel.reports ? (
        <p style={text} data-meta-funnel-sends>
          {funnelSentence(funnel)}. Solo de las oportunidades que vinieron de un anuncio.
        </p>
      ) : (
        <p style={text} data-meta-funnel-sends>
          Nada: ninguna de sus etapas avisa a Meta. Está bien para soporte o posventa. Si es un embudo de ventas, tus campañas no
          sabrán cuáles de sus clientes compran.
        </p>
      )}

      {funnel.reports &&
        funnel.gaps.map((g) => (
          <p key={`${g.stageId}-${g.role}`} style={warn} data-meta-funnel-gap={g.stageId}>
            <span>
              «{g.stageName}» es la etapa {g.roleName} y no avisa {g.missing}.
            </span>
            <button type="button" style={{ ...ghostBtn, ...smBtn }} disabled={add.isPending} onClick={() => add.mutate([g])}>
              Añadir
            </button>
          </p>
        ))}

      {!funnel.reports &&
        (funnel.gaps.length > 0 ? (
          <p style={{ ...text, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" style={{ ...ghostBtn, ...smBtn }} disabled={add.isPending} onClick={() => add.mutate(funnel.gaps)} data-meta-funnel-recommended>
              Usar lo recomendado
            </button>
            <span style={{ color: "var(--muted)" }}>
              Pone {funnel.gaps.map((g) => `${g.label.toLowerCase()} en «${g.stageName}»`).join(" y ")}.
            </span>
          </p>
        ) : (
          <p style={{ ...text, color: "var(--muted)" }}>
            Para usar lo recomendado, marca antes qué etapa es «Potencial» y cuál «Ganada» en la columna «Rol».
          </p>
        ))}

      {funnel.reports && activation.state !== "unknown" && (
        <p style={off ? warn : { ...text, color: "var(--muted)" }} data-meta-funnel-activation={activation.state}>
          <span>{activation.text}</span>
          <a href="/settings?tab=integrations" style={{ color: "var(--accent-text)", whiteSpace: "nowrap" }}>
            {activation.state === "on" ? "Ver en Integraciones" : "Activarlas en Integraciones"}
          </a>
        </p>
      )}
    </div>
  );
}

const box: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
  marginTop: 10,
  padding: "10px 12px",
  borderRadius: "var(--r-md)",
  border: "1px solid var(--border)",
};
const title: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 700, color: "var(--muted)" };
const text: React.CSSProperties = { margin: 0, fontSize: 13, lineHeight: 1.5 };
const warn: React.CSSProperties = { ...text, color: "var(--warning)", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" };
