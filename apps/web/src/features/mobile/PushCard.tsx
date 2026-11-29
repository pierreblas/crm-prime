"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PushPrefs, PushState } from "@crm/shared";
import { fetchPushState, sendPushTest, updatePushPrefs } from "@/lib/bff";
import { toast } from "@/lib/toast";
import { askPushPermission, nativePlatform, pushAvailable, pushPermission, registerForPush, type NativePlatform, type PushPermission } from "./bridge";

const OPTIONS: Array<{ key: keyof PushPrefs; label: string; hint?: string }> = [
  { key: "newChat", label: "Entra un chat nuevo" },
  { key: "reply", label: "Un cliente responde" },
  { key: "handoff", label: "La IA te pasa un chat" },
  {
    key: "aiChats",
    label: "También los chats que la IA atiende sola",
    hint: "Apagado, el celular solo suena cuando hace falta una persona.",
  },
];

/**
 * Mi cuenta › Avisos en el celular: qué avisos quiere cada persona, en qué
 * celulares le llegan y un aviso de prueba. Se ve igual en el navegador y en
 * la app; activar los avisos de un celular solo se puede desde ese celular.
 */
export function PushCard() {
  const queryClient = useQueryClient();
  const { data: state } = useQuery({ queryKey: ["push"], queryFn: fetchPushState });
  const [platform, setPlatform] = useState<NativePlatform | null>(null);
  const [permission, setPermission] = useState<PushPermission | "none" | null>(null);

  useEffect(() => {
    const p = nativePlatform();
    setPlatform(p);
    if (!p) return;
    void (async () => setPermission((await pushAvailable()) ? await pushPermission() : "none"))().catch(() => undefined);
  }, []);

  const save = useMutation({
    mutationFn: updatePushPrefs,
    // Se marca al instante; si el guardado falla, vuelve a como estaba.
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: ["push"] });
      const before = queryClient.getQueryData<PushState>(["push"]);
      if (before) queryClient.setQueryData<PushState>(["push"], { ...before, prefs: { ...before.prefs, ...patch } });
      return { before };
    },
    onError: (e, _patch, ctx) => {
      if (ctx?.before) queryClient.setQueryData(["push"], ctx.before);
      toast.error((e as Error).message);
    },
    onSuccess: (next) => queryClient.setQueryData(["push"], next),
  });

  const test = useMutation({
    mutationFn: sendPushTest,
    onSuccess: (r) => {
      if (r.problem) toast.error(r.problem);
      else toast.success(r.sent === 1 ? "Aviso enviado a tu celular" : `Aviso enviado a tus ${r.sent} celulares`);
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const enableHere = async () => {
    if (!platform) return;
    try {
      const next = await askPushPermission();
      setPermission(next);
      if (next !== "granted") return;
      await registerForPush("Chats");
      // El teléfono tarda un momento en dar su dirección y guardarse.
      setTimeout(() => void queryClient.invalidateQueries({ queryKey: ["push"] }), 2500);
      toast.success("Avisos activados en este celular");
    } catch {
      toast.error("No se pudieron activar los avisos en este celular");
    }
  };

  const phones = state?.devices.length ?? 0;

  return (
    <section style={card}>
      <h3 style={cardTitle}>Avisos en el celular</h3>
      <p style={muted}>{status(platform, permission, phones)}</p>

      {platform && permission === "prompt" && (
        <button type="button" onClick={() => void enableHere()} style={{ ...primaryBtn, marginBottom: 14 }}>
          Activar en este celular
        </button>
      )}

      {state && !state.available && <p style={warn}>El servidor todavía no tiene configurados los avisos al celular: de momento no se envía ninguno.</p>}

      <div style={{ display: "flex", flexDirection: "column", gap: 10, opacity: state ? 1 : 0.5 }}>
        {OPTIONS.map((o) => (
          <label key={o.key} style={row}>
            <input
              type="checkbox"
              checked={state?.prefs[o.key] ?? false}
              disabled={!state}
              onChange={(e) => save.mutate({ [o.key]: e.target.checked })}
              style={{ marginTop: 3, accentColor: "var(--accent)" }}
            />
            <span>
              <span style={{ fontSize: 14 }}>{o.label}</span>
              {o.hint && <span style={hint}>{o.hint}</span>}
            </span>
          </label>
        ))}
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}>
        <button type="button" onClick={() => test.mutate()} disabled={test.isPending || !state?.available || phones === 0} style={ghostBtn(test.isPending || !state?.available || phones === 0)}>
          {test.isPending ? "Enviando…" : "Probar aviso"}
        </button>
      </div>
    </section>
  );
}

function status(platform: NativePlatform | null, permission: PushPermission | "none" | null, phones: number): string {
  if (platform && permission === "none") return "Esta versión de la app no puede recibir avisos. Aquí eliges los que recibirás cuando la actualices.";
  if (platform && permission === "denied") {
    return "Los avisos de Driony están bloqueados en este celular. Para recibirlos, permítelos en los ajustes del teléfono: Apps › Driony › Notificaciones.";
  }
  if (platform && permission === "prompt") return "Este celular todavía no recibe avisos.";
  if (phones === 0) return "Los avisos llegan a la app de Driony en tu celular. Todavía no la has abierto en ninguno; aquí eliges qué avisos recibirás.";
  const where = phones === 1 ? "1 celular" : `${phones} celulares`;
  return `Recibes avisos en ${where}. Elige cuáles quieres.`;
}

const card: React.CSSProperties = {
  background: "var(--panel)",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-lg)",
  padding: 20,
  boxShadow: "var(--shadow-card)",
};
const cardTitle: React.CSSProperties = { margin: "0 0 12px", fontSize: 16 };
const muted: React.CSSProperties = { color: "var(--muted)", fontSize: 13.5, marginTop: 0 };
const warn: React.CSSProperties = {
  fontSize: 13,
  marginTop: 0,
  padding: "8px 10px",
  borderRadius: "var(--r-sm)",
  background: "var(--warning-soft)",
  border: "1px solid var(--warning-border)",
};
const row: React.CSSProperties = { display: "flex", alignItems: "flex-start", gap: 10, cursor: "pointer" };
const hint: React.CSSProperties = { display: "block", fontSize: 12.5, color: "var(--muted)", marginTop: 2 };
const primaryBtn: React.CSSProperties = {
  padding: "9px 18px",
  borderRadius: "var(--r-sm)",
  border: "none",
  background: "var(--accent)",
  color: "var(--accent-ink)",
  fontWeight: 600,
  cursor: "pointer",
};
const ghostBtn = (disabled: boolean): React.CSSProperties => ({
  padding: "9px 16px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "transparent",
  color: "var(--text)",
  cursor: disabled ? "default" : "pointer",
  opacity: disabled ? 0.55 : 1,
});
