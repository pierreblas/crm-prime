"use client";

import { readableInk } from "@/lib/readable-ink";
import { NavIcon } from "@/components/NavIcons";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  apiScopeHints,
  apiScopeLabels,
  apiScopes,
  assistantReadScopes,
  apiKeyExpiryDays,
  type ApiKeyDto,
  type ApiKeyExpiryDays,
  type ApiScope,
  type CreatedApiKey,
} from "@crm/shared";
import {
  createApiKey,
  deleteApiKey,
  fetchApiKeyActivity,
  fetchApiKeys,
  revokeApiKey,
} from "@/lib/bff";
import { confirmDialog } from "@/lib/confirm";
import { PlanGate } from "@/features/plans/usePlan";
import { toast } from "@/lib/toast";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "";
/** La dirección del servidor MCP: la misma para todas las empresas (la clave dice de cuál son los datos). */
const MCP_URL = API_URL ? `${API_URL.replace(/\/+$/, "")}/mcp` : "";

/** Con qué viene relleno el formulario de clave nueva. */
type KeyPreset = { name: string; scopes: ApiScope[]; placeholder: string };
const BLANK_PRESET: KeyPreset = { name: "", scopes: ["leads:write"], placeholder: "n8n-formulario-web" };
const ASSISTANT_PRESET: KeyPreset = { name: "", scopes: assistantReadScopes, placeholder: "claude-de-ana" };

/**
 * Ajustes › Claves de API. Una clave por integración entrante (n8n, Zapier,
 * una landing…) o por asistente de IA. El secreto completo solo se ve al crearla.
 */
export function ApiKeysSettings() {
  const queryClient = useQueryClient();
  const { data: keys = [], isPending } = useQuery({
    queryKey: ["api-keys"],
    queryFn: fetchApiKeys,
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["api-keys"] });

  // null = formulario cerrado; si no, con qué viene relleno.
  const [creating, setCreating] = useState<KeyPreset | null>(null);
  // Secreto recién creado: se enseña hasta que el usuario lo descarta.
  const [justCreated, setJustCreated] = useState<CreatedApiKey | null>(null);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <PlanGate feature="api" />
      <header>
        <h3 style={{ margin: "0 0 4px" }}>Claves de API</h3>
        <p style={muted}>
          Para que sistemas externos escriban en tu CRM. Dale una clave propia a
          cada integración: así puedes revocar una sin tocar las demás y sabes
          cuál creó cada contacto.
        </p>
      </header>

      <ApiAddress />
      <AssistantCard onCreate={() => setCreating(ASSISTANT_PRESET)} />

      {justCreated && (
        <NewKeyBanner
          created={justCreated}
          onClose={() => setJustCreated(null)}
        />
      )}

      {creating ? (
        <NewKeyForm
          // Cambiar de «clave en blanco» a «clave para mi asistente» rehace el formulario.
          key={creating === ASSISTANT_PRESET ? "assistant" : "blank"}
          preset={creating}
          onCancel={() => setCreating(null)}
          onCreated={(c) => {
            setJustCreated(c);
            setCreating(null);
            refresh();
          }}
        />
      ) : (
        <div>
          <button onClick={() => setCreating(BLANK_PRESET)} style={primaryBtn}>
            + Nueva clave
          </button>
        </div>
      )}

      {isPending && <p style={muted}>Cargando…</p>}
      {!isPending && keys.length === 0 && !creating && (
        <div style={{ ...card, color: "var(--muted)" }}>
          Todavía no hay claves. Mientras tanto, el webhook sigue aceptando el
          token heredado de <code>LEAD_WEBHOOK_TOKEN</code>.
        </div>
      )}

      {keys.map((k) => (
        <KeyRow key={k.id} apiKey={k} onChanged={refresh} />
      ))}
    </div>
  );
}

/**
 * La dirección de la API de esta empresa: la misma que la del panel, como en
 * Kommo (flyteek.driony.com/api/public/v1). La web la reenvía a la API.
 */
function useApiBase(): string {
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  return origin ? `${origin}/api/public/v1` : "";
}

function ApiAddress() {
  const base = useApiBase();
  const [copied, setCopied] = useState(false);
  if (!base) return null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(base);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("No se pudo copiar; selecciónala a mano");
    }
  }
  return (
    <div style={{ ...card, display: "flex", flexDirection: "column", gap: 8 }} data-api-address>
      <strong style={{ fontSize: 13 }}>Dirección de la API de tu empresa</strong>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <code style={{ ...secretBox, flex: "1 1 260px" }}>{base}</code>
        <button onClick={() => void copy()} style={ghostBtn}>
          {copied ? "Copiada" : "Copiar"}
        </button>
      </div>
      <span style={{ ...muted, fontSize: 12.5 }}>
        Es la dirección de tu panel con <code>/api/public/v1</code>: cada empresa tiene la suya. La clave dice de qué empresa
        son los datos, y una clave de otra empresa no funciona en esta dirección.{" "}
        <a href="/docs/api" target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent-text)" }}>
          Ver la documentación
        </a>
      </span>
    </div>
  );
}

/**
 * Conectar un asistente de IA (Claude, Cursor…) por MCP: la dirección para
 * pegar y una clave que ya viene con los permisos de lectura.
 */
function AssistantCard({ onCreate }: { onCreate: () => void }) {
  const [copied, setCopied] = useState(false);
  if (!MCP_URL) return null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(MCP_URL);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("No se pudo copiar; selecciónala a mano");
    }
  }
  return (
    <div style={{ ...card, display: "flex", flexDirection: "column", gap: 8 }} data-mcp-card>
      <strong style={{ fontSize: 13 }}>Conecta tu asistente de IA (Claude, Cursor…)</strong>
      <span style={{ ...muted, fontSize: 12.5 }}>
        Para preguntarle «¿qué chats están sin responder?» o «¿cómo va el embudo?» y que lo mire en tu Driony. Pega esta
        dirección en tu asistente como conector MCP y entra con una clave de aquí.
      </span>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <code style={{ ...secretBox, flex: "1 1 260px" }}>{MCP_URL}</code>
        <button onClick={() => void copy()} style={ghostBtn}>
          {copied ? "Copiada" : "Copiar"}
        </button>
      </div>
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <button onClick={onCreate} style={ghostBtn}>
          Crear clave para mi asistente
        </button>
        <a href="/docs/mcp" target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent-text)", fontSize: 12.5 }}>
          Cómo conectarlo, paso a paso
        </a>
      </div>
    </div>
  );
}

// El secreto no se puede recuperar: hay que dejarlo muy claro.
function NewKeyBanner({
  created,
  onClose,
}: {
  created: CreatedApiKey;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const base = useApiBase();

  async function copy() {
    try {
      await navigator.clipboard.writeText(created.secret);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("No se pudo copiar; selecciónala a mano");
    }
  }

  return (
    <div style={banner}>
      <strong>Copia la clave ahora: no se puede volver a ver.</strong>
      <p style={{ ...muted, fontSize: 13, margin: "6px 0 10px" }}>
        Guardamos solo un hash. Si la pierdes, tendrás que crear otra.
      </p>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <code style={secretBox} data-api-key-secret>{created.secret}</code>
        <button onClick={copy} style={primaryBtn}>
          {copied ? "Copiada" : "Copiar"}
        </button>
        <button onClick={onClose} style={ghostBtn}>
          Ya la guardé
        </button>
      </div>
      <details style={{ marginTop: 12 }}>
        <summary style={{ cursor: "pointer", fontSize: 13 }}>
          Cómo usarla
        </summary>
        <p style={{ ...muted, fontSize: 12, margin: "8px 0 4px" }}>Comprueba que funciona:</p>
        <pre style={code} data-api-example>
{`curl ${base}/ping \\
  -H "Authorization: Bearer ${created.secret}"`}
        </pre>
        <p style={{ ...muted, fontSize: 12, margin: "8px 0 4px" }}>Mandar un lead (permiso «Crear leads y contactos»):</p>
        <pre style={code}>
{`curl -X POST ${base.replace(/\/api\/public\/v1$/, "")}/api/v1/webhooks/lead \\
  -H "Authorization: Bearer ${created.secret}" \\
  -H "Content-Type: application/json" \\
  -d '{"phone":"+51999888777","name":"Ana","source":"Facebook Ads"}'`}
        </pre>
        {MCP_URL && (
          <p style={{ ...muted, fontSize: 12 }}>
            Para un asistente de IA: añade <code>{MCP_URL}</code> como conector MCP y pega esta clave donde pida la «API key».{" "}
            <a href="/docs/mcp" target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent-text)" }}>
              Paso a paso
            </a>
            .
          </p>
        )}
        <p style={{ ...muted, fontSize: 12 }}>
          También se acepta la cabecera <code>x-api-key</code>. Todos los endpoints, en la{" "}
          <a href="/docs/api" target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent-text)" }}>
            documentación de la API
          </a>
          .
        </p>
      </details>
    </div>
  );
}

function NewKeyForm({
  preset,
  onCancel,
  onCreated,
}: {
  preset: KeyPreset;
  onCancel: () => void;
  onCreated: (c: CreatedApiKey) => void;
}) {
  const [name, setName] = useState(preset.name);
  const [scopes, setScopes] = useState<ApiScope[]>(preset.scopes);
  // Días hasta que caduque; null = no caduca (como hasta ahora).
  const [expiresInDays, setExpiresInDays] = useState<ApiKeyExpiryDays | null>(null);
  const forAssistant = preset === ASSISTANT_PRESET;

  const create = useMutation({
    mutationFn: () => createApiKey({ name: name.trim(), scopes, expiresInDays }),
    onSuccess: onCreated,
    onError: (e) => toast.error((e as Error).message),
  });

  function toggle(scope: ApiScope) {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  }

  return (
    <div style={card}>
      <label style={label}>{forAssistant ? "Nombre (para reconocerla después)" : "Nombre de la integración"}</label>
      <input
        autoFocus
        style={input}
        value={name}
        placeholder={preset.placeholder}
        onChange={(e) => setName(e.target.value)}
      />
      <p style={hint}>
        {forAssistant
          ? "Viene con los permisos de leer. Con eso tu asistente resume chats y revisa el embudo, pero no cambia ni envía nada; marca los demás solo si quieres que también actúe."
          : "Este nombre queda como procedencia de los contactos que cree esta clave."}
      </p>

      <label style={{ ...label, marginTop: 14 }}>Permisos</label>
      <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
        {apiScopes.map((s) => (
          <label key={s} style={scopeRow}>
            <input
              type="checkbox"
              checked={scopes.includes(s)}
              onChange={() => toggle(s)}
            />
            <span>
              <strong style={{ fontSize: 13 }}>{apiScopeLabels[s]}</strong>{" "}
              <code style={{ color: "var(--accent-text)", fontSize: 11 }}>{s}</code>
              <div style={{ color: "var(--muted)", fontSize: 12 }}>
                {apiScopeHints[s]}
              </div>
            </span>
          </label>
        ))}
      </div>

      <label style={{ ...label, marginTop: 14 }} htmlFor="api-key-expiry">
        Caducidad
      </label>
      <select
        id="api-key-expiry"
        className="field"
        style={{ maxWidth: 260 }}
        value={expiresInDays ?? ""}
        onChange={(e) => setExpiresInDays(e.target.value ? (Number(e.target.value) as ApiKeyExpiryDays) : null)}
        data-api-key-expiry
      >
        <option value="">No caduca</option>
        {apiKeyExpiryDays.map((d) => (
          <option key={d} value={d}>
            {d === 365 ? "Caduca en 1 año" : `Caduca en ${d} días`}
          </option>
        ))}
      </select>
      <p style={hint}>
        Una clave con fecha deja de valer sola ese día. Conviene para una prueba o para un asistente que no vas a usar siempre: una clave
        olvidada es una puerta que se queda abierta.
      </p>

      <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
        <button
          onClick={() => create.mutate()}
          disabled={!name.trim() || scopes.length === 0 || create.isPending}
          style={primaryBtn}
        >
          {create.isPending ? "Creando…" : "Crear clave"}
        </button>
        <button onClick={onCancel} style={ghostBtn}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

function KeyRow({
  apiKey: k,
  onChanged,
}: {
  apiKey: ApiKeyDto;
  onChanged: () => void;
}) {
  const revoked = !!k.revokedAt;
  const expiresAt = k.expiresAt ? new Date(k.expiresAt) : null;
  const expired = !!expiresAt && expiresAt.getTime() <= Date.now();
  const expiresSoon = !!expiresAt && !expired && expiresAt.getTime() - Date.now() < 7 * DAY_MS;
  // Sin uso hace mucho y todavía abierta: lo más prudente es cerrarla.
  const idle = !revoked && !expired && Date.now() - new Date(k.lastUsedAt ?? k.createdAt).getTime() > 60 * DAY_MS;
  const [showActivity, setShowActivity] = useState(false);

  const revoke = useMutation({
    mutationFn: () => revokeApiKey(k.id),
    onSuccess: () => {
      toast.success("Clave revocada");
      onChanged();
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: () => deleteApiKey(k.id),
    onSuccess: onChanged,
    onError: (e) => toast.error((e as Error).message),
  });

  return (
    <div style={{ ...card, opacity: revoked || expired ? 0.6 : 1 }} data-api-key={k.name}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <strong style={{ fontSize: 14 }}>{k.name}</strong>
        <code style={chip}>{k.prefix}…</code>
        {revoked && <span style={badge("#b3261e")}>Revocada</span>}
        {!revoked && expired && (
          <span style={badge("#b3261e")} data-api-key-state="expired">
            Caducada
          </span>
        )}
        {!revoked && expiresSoon && (
          <span style={badge("#8a5a00")} data-api-key-state="expires-soon">
            Caduca pronto
          </span>
        )}
        <div style={{ flex: 1 }} />
        <button onClick={() => setShowActivity((v) => !v)} style={ghostBtn} aria-expanded={showActivity} data-api-key-activity-toggle>
          {showActivity ? "Ocultar actividad" : "Actividad"}
        </button>
        {!revoked && (
          <button
            onClick={() => {
              void confirmDialog({
                message: `¿Revocar la clave "${k.name}"? La integración dejará de funcionar de inmediato.`,
                danger: true,
              }).then((ok) => ok && revoke.mutate());
            }}
            style={ghostBtn}
          >
            Revocar
          </button>
        )}
        <button
          onClick={() => {
            void confirmDialog({
              message: `¿Eliminar "${k.name}"? Se pierde también su historial de uso.`,
              danger: true,
            }).then((ok) => ok && remove.mutate());
          }}
          style={dangerBtn}
          title="Eliminar"
        >
          <NavIcon name="x" size={14} />
        </button>
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 9 }}>
        {k.scopes.map((s) => (
          <span key={s} style={badge("#0a58b4")}>
            {apiScopeLabels[s]}
          </span>
        ))}
      </div>

      <div style={{ ...muted, fontSize: 12, marginTop: 9 }}>
        {k.lastUsedAt
          ? `Último uso: ${new Date(k.lastUsedAt).toLocaleString("es")} · ${k.useCount} llamada${k.useCount === 1 ? "" : "s"}`
          : "Todavía no se ha usado"}
        {k.createdByName ? ` · creada por ${k.createdByName}` : ""}
        {expiresAt && !revoked ? ` · ${expired ? "caducó" : "caduca"} el ${expiresAt.toLocaleDateString("es")}` : ""}
      </div>
      {idle && (
        <div style={{ fontSize: 12, marginTop: 6, color: "var(--warning)" }} data-api-key-idle>
          Lleva más de 60 días sin usarse. Si ya no la necesitas, revócala: una clave olvidada sigue abriendo la puerta.
        </div>
      )}
      {showActivity && <KeyActivity id={k.id} />}
    </div>
  );
}

const DAY_MS = 86_400_000;

/**
 * Lo que hizo un asistente con esta clave por el servidor MCP: qué pidió, si
 * cambió algo y cómo salió. No enseña (ni se guarda) el contenido de los chats.
 */
function KeyActivity({ id }: { id: string }) {
  const { data, isPending, isError } = useQuery({ queryKey: ["api-key-activity", id], queryFn: () => fetchApiKeyActivity(id) });
  if (isPending) return <div className="skeleton" style={{ height: 64, marginTop: 10, borderRadius: "var(--r-sm)" }} />;
  if (isError || !data) return <p style={{ ...muted, fontSize: 12.5, marginTop: 10 }}>No se pudo cargar la actividad.</p>;
  const { items, week } = data;
  return (
    <div style={{ marginTop: 12, borderTop: "1px solid var(--border)", paddingTop: 10 }} data-api-key-activity>
      <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 8 }} data-api-key-activity-week>
        Últimos 7 días por el asistente: <strong style={{ color: "var(--text)" }}>{week.calls}</strong> {week.calls === 1 ? "llamada" : "llamadas"} ·{" "}
        <strong style={{ color: "var(--text)" }}>{week.writes}</strong> {week.writes === 1 ? "cambio" : "cambios"}
        {week.failed > 0 && (
          <>
            {" "}
            · <strong style={{ color: "var(--warning)" }}>{week.failed}</strong> sin completar
          </>
        )}
      </div>
      {items.length === 0 ? (
        <p style={{ ...muted, fontSize: 12.5, margin: 0 }}>
          Todavía no hay actividad. Cuando un asistente use esta clave, aquí verás qué consultó y qué cambió.
        </p>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4, maxHeight: 320, overflowY: "auto" }}>
          {items.map((a) => (
            <li key={a.id} style={activityRow} data-api-key-activity-item={a.tool}>
              <span style={{ color: "var(--muted)", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{activityTime(a.at)}</span>
              <span style={{ minWidth: 0 }}>
                <strong style={{ fontWeight: 600 }}>{a.title}</strong>
                {a.write && (
                  <span style={{ ...badge("#8a5a00"), marginLeft: 6 }} title="Creó o cambió algo en Driony">
                    Cambió datos
                  </span>
                )}
                {(a.detail || a.error) && (
                  <span style={{ display: "block", color: a.ok ? "var(--muted)" : "var(--warning)", overflowWrap: "anywhere" }}>
                    {a.ok ? a.detail : `${a.error ?? "No se completó"}${a.detail ? ` (${a.detail})` : ""}`}
                  </span>
                )}
              </span>
              <span style={{ color: a.ok ? "var(--positive)" : "var(--warning)", whiteSpace: "nowrap" }}>{a.ok ? "Hecho" : "No se completó"}</span>
            </li>
          ))}
        </ul>
      )}
      <p style={{ ...muted, fontSize: 11.5, margin: "8px 0 0" }}>
        Se guardan los últimos {data.keptDays} días. Nunca se guarda lo que dicen los chats: solo qué se pidió.
      </p>
    </div>
  );
}

/** «Hoy 15:04», «ayer 09:12» o «12/12 18:30». */
function activityTime(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / DAY_MS);
  if (days === 0) return `Hoy ${time}`;
  if (days === 1) return `Ayer ${time}`;
  return `${d.toLocaleDateString("es", { day: "2-digit", month: "2-digit" })} ${time}`;
}

const activityRow: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "auto 1fr auto",
  gap: 10,
  alignItems: "start",
  padding: "6px 8px",
  borderRadius: "var(--r-sm)",
  background: "var(--surface)",
  fontSize: 12.5,
  lineHeight: 1.45,
};

const muted: React.CSSProperties = {
  color: "var(--muted)",
  fontSize: 14,
  marginTop: 0,
};

const card: React.CSSProperties = {
  background: "var(--panel)",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-md)",
  padding: 14,
};

const banner: React.CSSProperties = {
  ...card,
  background: "rgb(var(--ok-rgb) / 0.12)",
  border: "1px solid var(--positive-border)",
};

const secretBox: React.CSSProperties = {
  flex: 1,
  padding: "9px 11px",
  borderRadius: "var(--r-sm)",
  background: "var(--field)",
  border: "1px solid var(--border)",
  fontSize: 12.5,
  wordBreak: "break-all",
  fontFamily: "ui-monospace, monospace",
};

const code: React.CSSProperties = {
  background: "var(--field)",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-sm)",
  padding: 11,
  fontSize: 11.5,
  overflowX: "auto",
  whiteSpace: "pre",
};

const label: React.CSSProperties = {
  display: "block",
  fontSize: 12.5,
  color: "var(--muted)",
  marginBottom: 5,
};

const input: React.CSSProperties = {
  width: "100%",
  padding: "9px 11px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "var(--field)",
  color: "var(--text)",
  fontSize: 14,
  boxSizing: "border-box",
};

const hint: React.CSSProperties = {
  color: "var(--muted)",
  fontSize: 12,
  margin: "6px 0 0",
};

const scopeRow: React.CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: 9,
  cursor: "pointer",
};

const primaryBtn: React.CSSProperties = {
  padding: "9px 16px",
  borderRadius: "var(--r-sm)",
  border: "none",
  background: "var(--accent)",
  color: "var(--accent-ink)",
  fontWeight: 600,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

const ghostBtn: React.CSSProperties = {
  padding: "8px 13px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "transparent",
  color: "var(--text)",
  cursor: "pointer",
  fontSize: 13,
  whiteSpace: "nowrap",
};

const dangerBtn: React.CSSProperties = {
  width: 34,
  height: 34,
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--danger-border)",
  background: "transparent",
  color: "var(--danger)",
  cursor: "pointer",
  fontSize: 13,
  flexShrink: 0,
};

const chip: React.CSSProperties = {
  fontSize: 12,
  padding: "2px 8px",
  borderRadius: 6,
  background: "var(--field)",
  border: "1px solid var(--border)",
};

function badge(bg: string): React.CSSProperties {
  return {
    fontSize: 11,
    padding: "2px 8px",
    borderRadius: 999,
    background: bg,
    color: readableInk(bg),
    whiteSpace: "nowrap",
  };
}
