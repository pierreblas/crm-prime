"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import type { FlowNodeData } from "@crm/shared";
import { fetchBookingServices } from "@/lib/bff";

/**
 * «Agendar cita»: qué servicio, con quién, cuántos días mirar y cuántos
 * horarios ofrecer. Los servicios y las personas que los atienden salen de la
 * Agenda.
 */
export function FlowBookingFields({ data, patch }: { data: FlowNodeData; patch: (p: Partial<FlowNodeData>) => void }) {
  const { data: services, isPending } = useQuery({ queryKey: ["bookings", "services"], queryFn: fetchBookingServices });
  const active = (services ?? []).filter((s) => s.isActive);
  const service = (services ?? []).find((s) => s.id === data.serviceId);
  const lost = !!data.serviceId && !!services && (!service || !service.isActive);
  return (
    <>
      <label style={field}>
        <span style={lbl}>Servicio</span>
        <select style={input} value={data.serviceId ?? ""} onChange={(e) => patch({ serviceId: e.target.value, staffId: "" })}>
          <option value="">{isPending ? "Cargando…" : "Elige un servicio…"}</option>
          {active.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · {s.durationMin} min
            </option>
          ))}
          {lost && <option value={data.serviceId}>(servicio desactivado o eliminado)</option>}
        </select>
        {!isPending && active.length === 0 && (
          <span style={hint}>
            No hay servicios activos. Créalos en <Link href="/agenda">Agenda</Link>.
          </span>
        )}
      </label>
      <label style={field}>
        <span style={lbl}>Con quién</span>
        <select style={input} value={data.staffId ?? ""} onChange={(e) => patch({ staffId: e.target.value })} disabled={!service}>
          <option value="">Cualquiera que lo atienda</option>
          {(service?.staff ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <div style={{ display: "flex", gap: 8 }}>
        <label style={{ ...field, flex: 1 }}>
          <span style={lbl}>Mirar los próximos</span>
          <select style={input} value={data.bookingDays ?? 7} onChange={(e) => patch({ bookingDays: Number(e.target.value) })}>
            {[1, 2, 3, 5, 7, 14, 21, 31].map((d) => (
              <option key={d} value={d}>
                {d === 1 ? "1 día" : `${d} días`}
              </option>
            ))}
          </select>
        </label>
        <label style={{ ...field, flex: 1 }}>
          <span style={lbl}>Ofrecer hasta</span>
          <select style={input} value={data.bookingSlots ?? 6} onChange={(e) => patch({ bookingSlots: Number(e.target.value) })}>
            {[3, 4, 5, 6, 8, 10].map((n) => (
              <option key={n} value={n}>
                {n} horarios
              </option>
            ))}
          </select>
        </label>
      </div>
      <p style={hint}>
        Le llega una lista con los primeros horarios libres. Si elige uno, se reserva en la Agenda y el flujo sigue por
        abajo («reservó»), con {"{{cita}}"} para confirmárselo. Si no hay horarios, sigue por «sin horarios»; si escribe
        otra cosa, por «otra respuesta» (o la contesta la IA). Si alguien toma ese horario antes, se le ofrecen los que
        quedan.
      </p>
    </>
  );
}

const field: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 4 };
const lbl: React.CSSProperties = { fontSize: 12, fontWeight: 600, color: "var(--muted)" };
const input: React.CSSProperties = { padding: "8px 10px", borderRadius: "var(--r-sm)", border: "1px solid var(--border)", background: "var(--surface-2)", color: "var(--text)", fontSize: 13.5 };
const hint: React.CSSProperties = { fontSize: 12, color: "var(--muted)", lineHeight: 1.45, margin: 0 };
