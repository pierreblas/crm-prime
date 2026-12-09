"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { NavIcon } from "@/components/NavIcons";
import { simChooseBranch, simNoReply, simReply, simStart, type SimGraph, type SimLine, type SimLookups, type SimState } from "./flowSimulator";

/**
 * «Probar»: escribe como el cliente y mira qué haría el flujo, con lo que hay
 * en el lienzo (también sin guardar). No manda nada por WhatsApp ni toca
 * datos: las acciones se cuentan. Dice además si ese mensaje arrancaría el
 * flujo y si termina sin responder, que es lo que más cuesta ver.
 */
export function FlowSimulator({ graph, lookups, onFocusNode, onClose }: { graph: SimGraph; lookups: SimLookups; onFocusNode: (id: string) => void; onClose: () => void }) {
  const firstKeyword = useMemo(() => graph.triggers.find((t) => t.type === "keyword")?.keywords[0] ?? "", [graph.triggers]);
  const [contactName, setContactName] = useState("Cliente de prueba");
  const [state, setState] = useState<SimState | null>(null);
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [state?.lines.length]);

  const contact = { name: contactName.trim(), phone: "+51 999 000 000" };
  const start = (text: string) => setState(simStart(graph, contact, text, lookups));
  const send = (text: string, payload: string | null = null) => {
    if (!text.trim()) return;
    if (!state) start(text);
    else setState(simReply(graph, state, text, payload, lookups));
    setDraft("");
  };
  const wait = state?.wait ?? null;
  // Las opciones solo se pulsan en el menú que está esperando.
  const waitingLine = wait?.kind === "choice" ? [...(state?.lines ?? [])].reverse().find((l) => l.from === "bot" && l.nodeId === wait.nodeId) : undefined;

  return (
    <aside style={panel} data-flow-sim>
      <header style={header}>
        <span style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
          <NavIcon name="play" size={15} />
          Probar
        </span>
        <span style={{ display: "flex", gap: 4 }}>
          {state && (
            <button type="button" style={ghostBtn} onClick={() => setState(null)} title="Empezar de nuevo">
              Reiniciar
            </button>
          )}
          <button onClick={onClose} style={closeBtn} title="Cerrar" aria-label="Cerrar">
            <NavIcon name="x" size={15} />
          </button>
        </span>
      </header>

      <div style={{ flex: 1, overflowY: "auto", padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
        {!state && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p style={muted}>
              Escribe abajo como si fueras el cliente y mira qué haría el flujo, con lo que hay en el lienzo (también sin
              guardar). No se manda nada por WhatsApp ni se toca ningún dato: las acciones solo se cuentan.
            </p>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5, color: "var(--muted)" }}>
              Nombre del cliente de prueba (para {"{{nombre}}"})
              <input style={input} value={contactName} onChange={(e) => setContactName(e.target.value)} />
            </label>
            {firstKeyword && (
              <button type="button" style={chip} onClick={() => start(firstKeyword)} title="Empezar con la primera palabra clave del flujo">
                Empezar con «{firstKeyword}»
              </button>
            )}
          </div>
        )}
        {state?.lines.map((l, i) => (
          <Line key={i} line={l} onFocusNode={onFocusNode} />
        ))}
        {waitingLine && waitingLine.from === "bot" && waitingLine.options && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {waitingLine.options.map((o) => (
              <button key={o.id} type="button" style={chip} onClick={() => send(o.title, o.id)} title={o.description}>
                {o.title}
              </button>
            ))}
          </div>
        )}
        {wait?.kind === "branch" && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {wait.branches?.map((b) => (
              <button key={b.id} type="button" style={chip} onClick={() => setState(simChooseBranch(graph, state!, b.id, lookups))}>
                {b.label}
              </button>
            ))}
          </div>
        )}
        {wait?.noReply && (
          <button type="button" style={{ ...chip, alignSelf: "flex-start" }} onClick={() => setState(simNoReply(graph, state!, lookups))}>
            ⏱ Simular que no responde en {wait.noReply}
          </button>
        )}
        <div ref={endRef} />
      </div>

      <form
        style={{ display: "flex", gap: 6, padding: 10, borderTop: "1px solid var(--border)" }}
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
      >
        <input
          style={{ ...input, flex: 1 }}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={state ? (state.done ? "Terminó. Reinicia para probar otra vez" : "Responde como el cliente…") : firstKeyword ? `Escribe el primer mensaje, p. ej. «${firstKeyword}»` : "Escribe el primer mensaje…"}
          disabled={!!state?.done}
          aria-label="Mensaje del cliente de prueba"
        />
        <button type="submit" style={sendBtn} disabled={!draft.trim() || !!state?.done} aria-label="Enviar">
          <NavIcon name="send" size={15} />
        </button>
      </form>
    </aside>
  );
}

function Line({ line: l, onFocusNode }: { line: SimLine; onFocusNode: (id: string) => void }) {
  if (l.from === "customer") return <div style={customerBubble}>{l.text}</div>;
  if (l.from === "bot") {
    return (
      <button type="button" style={botBubble} onClick={() => onFocusNode(l.nodeId)} title="Ver el bloque">
        {l.media && <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: l.text ? 4 : 0 }}>📎 {l.media}</div>}
        {l.text && <div style={{ whiteSpace: "pre-wrap" }}>{l.text}</div>}
        {l.options && l.options.length > 0 && <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>{l.options.map((o) => o.title).join(" · ")}</div>}
      </button>
    );
  }
  const color = l.tone === "warn" ? "var(--warning)" : l.tone === "ok" ? "var(--positive)" : "var(--muted)";
  return (
    <div
      style={{ fontSize: 12, color, lineHeight: 1.45, cursor: l.nodeId ? "pointer" : "default", fontWeight: l.tone === "warn" ? 600 : 400 }}
      onClick={l.nodeId ? () => onFocusNode(l.nodeId!) : undefined}
      data-sim-info={l.tone}
    >
      {l.text}
    </div>
  );
}

const panel: React.CSSProperties = { width: 340, flexShrink: 0, borderLeft: "1px solid var(--border)", display: "flex", flexDirection: "column", minHeight: 0, background: "var(--panel)" };
const header: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 14px", borderBottom: "1px solid var(--border)", fontSize: 13.5 };
const closeBtn: React.CSSProperties = { display: "inline-flex", alignItems: "center", justifyContent: "center", padding: 4, borderRadius: 6, border: "none", background: "transparent", color: "var(--muted)", cursor: "pointer" };
const ghostBtn: React.CSSProperties = { border: "1px solid var(--border)", background: "transparent", color: "var(--muted)", borderRadius: "var(--r-sm)", padding: "3px 8px", fontSize: 12, cursor: "pointer" };
const muted: React.CSSProperties = { color: "var(--muted)", fontSize: 13, margin: 0, lineHeight: 1.45 };
const input: React.CSSProperties = { padding: "8px 10px", borderRadius: "var(--r-sm)", border: "1px solid var(--border)", background: "var(--surface-2)", color: "var(--text)", fontSize: 13.5 };
const chip: React.CSSProperties = { border: "1px solid var(--accent-edge, var(--border))", background: "transparent", color: "var(--accent-text)", borderRadius: 999, padding: "5px 11px", fontSize: 12.5, cursor: "pointer" };
const sendBtn: React.CSSProperties = { border: "none", background: "var(--accent)", color: "var(--accent-ink)", borderRadius: "var(--r-sm)", padding: "0 12px", cursor: "pointer", display: "inline-flex", alignItems: "center" };
const bubble: React.CSSProperties = { maxWidth: "85%", padding: "7px 10px", borderRadius: 12, fontSize: 13.5, lineHeight: 1.4, textAlign: "left" };
const botBubble: React.CSSProperties = { ...bubble, alignSelf: "flex-start", background: "var(--surface-2)", border: "1px solid var(--border)", color: "var(--text)", cursor: "pointer", font: "inherit" };
const customerBubble: React.CSSProperties = { ...bubble, alignSelf: "flex-end", background: "var(--accent-soft, rgb(var(--mist-rgb) / 0.12))", color: "var(--text)" };
