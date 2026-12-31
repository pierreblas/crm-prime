"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatCents, formatTokens, AI_PACKS, AI_PACK_MONTHS, ASSIGNABLE_PLAN_KEYS, PLANS, planFor, type AssignablePlanKey, type GrantAiPackInput, type PasswordResetLink, type PlatformOrgDetail, type UpdatePlatformOrgInput } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { ResetLinkBox } from "@/components/ResetLinkBox";
import { confirmDialog } from "@/lib/confirm";
import { toast } from "@/lib/toast";
import { ThreadList } from "./SupportPanel";
import { OrgReferralCodes } from "./OrgReferralCodes";
import {
  adjustPlatformCredit,
  cancelPlatformBilling,
  fetchPlatformOrgDetail,
  fetchPlatformOrgReferral,
  fetchPlatformOrgs,
  grantPlatformAiPack,
  platformLoginAs,
  platformPasswordResetLink,
  removePlatformAiPack,
  setPlatformReferrer,
  updatePlatformOrg,
  fetchPlatformSupport,
} from "@/lib/bff";
import { PAY_STATUS, STEP_LABEL, businessLabel, date, dateTime, describeAudit, expiry, fromDateInput, goalLabel, money, orgAiCapUsd, prettyPhone, relative, stepNote, toDateInput, toneLabel, waLink, websiteHref } from "./platformFormat";

const FEATURE_LABEL: Record<string, string> = {
  agent: "Agente",
  classify: "Clasificación",
  copilot: "Copiloto",
  admin_copilot: "Copiloto",
  playground: "Playground",
  simulator: "Simulador de conversaciones",
  prompt_assistant: "Asistente de prompts",
  flow_assistant: "Asistente de flujos",
  knowledge_gaps: "Huecos de conocimiento",
  knowledge_index: "Índice de conocimiento",
  media: "Audios e imágenes",
  follow_up: "Seguimientos",
};

/**
 * La ficha de una empresa, en un panel lateral: lo que el operador necesita
 * para atender un correo de soporte o decidir sobre su plan sin entrar en su
 * panel. Y si hace falta entrar, el botón «Entrar como» lo hace con un pase
 * de un solo uso que queda en el diario.
 */
export function OrgDrawer({ id, myOrgSlug, onClose }: { id: string; myOrgSlug?: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["platform", "org", id], queryFn: () => fetchPlatformOrgDetail(id) });
  const update = useMutation({
    mutationFn: (input: UpdatePlatformOrgInput) => updatePlatformOrg(id, input),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["platform"] }),
    onError: (e) => toast.error((e as Error).message),
  });
  const loginAs = useMutation({
    mutationFn: async () => {
      // La ventana se abre en el clic (bloqueador de emergentes) y recibe la URL al llegar el pase.
      const w = window.open("about:blank", "_blank");
      try {
        const r = await platformLoginAs(id);
        if (w && !w.closed) w.location.href = r.url;
        else window.location.assign(r.url);
        return r;
      } catch (e) {
        w?.close();
        throw e;
      }
    },
    onSuccess: (r) => {
      toast.success(`Pase emitido: entras como ${r.email}`);
      void queryClient.invalidateQueries({ queryKey: ["platform"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  // Enlace para que alguien de la empresa elija contraseña nueva (sobre todo, el
  // administrador que la olvidó). Se enseña una vez; queda en el diario.
  const [resetLink, setResetLink] = useState<{ link: PasswordResetLink; name: string | null } | null>(null);
  const makeResetLink = useMutation({
    mutationFn: (u: { id: string; name: string | null }) =>
      platformPasswordResetLink(id, u.id).then((link) => ({ link, name: u.name })),
    onSuccess: (r) => {
      setResetLink(r);
      void queryClient.invalidateQueries({ queryKey: ["platform", "org", id] });
    },
    onError: (e) => toast.error((e as Error).message),
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const d = q.data;
  const org = d?.org;
  const mine = !!myOrgSlug && org?.slug === myOrgSlug;

  return (
    <>
      <div className="pc-drawer__backdrop" onClick={onClose} />
      <aside className="pc-drawer" role="dialog" aria-modal="true" aria-label={org ? `Ficha de ${org.name}` : "Ficha de empresa"} data-org-drawer={id}>
        <header className="pc-drawer__head">
          <div className="pc-drawer__title">
            <h2>{org?.name ?? "Cargando…"}</h2>
            {org && (
              <span className="pc-org__meta">
                <a href={org.url} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent-text)" }}>
                  {org.slug}
                </a>{" "}
                · alta el {date(org.createdAt)} · {org.adminEmail ?? "sin administrador"}
              </span>
            )}
            {/* El WhatsApp que dejó en el alta: para escribirle sin salir de aquí. */}
            {org?.adminPhone && (
              <a className="pc-org__wa" href={waLink(org.adminPhone)} target="_blank" rel="noopener noreferrer" data-org-wa>
                <NavIcon name="whatsapp" size={13} />
                {prettyPhone(org.adminPhone)}
                <span className="pc-org__wa-cta">Escribirle</span>
              </a>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {org && <span className={`pc-badge ${org.isActive ? "is-on" : "is-off"}`}>{org.isActive ? "Activa" : "Suspendida"}</span>}
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar" title="Cerrar">
              <NavIcon name="x" size={16} />
            </button>
          </div>
        </header>

        <div className="pc-drawer__body">
          {q.isError && <p style={{ color: "var(--danger)" }}>{(q.error as Error).message}</p>}
          {!d && !q.isError && <div className="skeleton" style={{ height: 120 }} />}
          {d && org && (
            <>
              {/* Plan, vencimiento, acceso */}
              <section className="pc-section">
                <h3>Plan y acceso</h3>
                <div className="pc-actions">
                  <label>
                    Plan
                    <select
                      className="pc-select"
                      value={(ASSIGNABLE_PLAN_KEYS as readonly string[]).includes(org.plan) ? org.plan : "free"}
                      disabled={update.isPending}
                      aria-label="Plan"
                      onChange={(e) => update.mutate({ plan: e.target.value as AssignablePlanKey })}
                    >
                      {/* «A medida» solo se pone aquí: no se compra en línea y su precio se acuerda aparte. */}
                      {ASSIGNABLE_PLAN_KEYS.map((k) => (
                        <option key={k} value={k}>
                          {planFor(k).name}
                          {planFor(k).priceUsd ? ` · USD ${planFor(k).priceUsd}/mes` : k === "custom" ? " · precio acordado, sin topes" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label title="Hasta cuándo está pagado. Es informativo: no corta nada solo.">
                    Pagado hasta
                    <input
                      type="date"
                      className="pc-select"
                      defaultValue={toDateInput(org.planExpiresAt)}
                      key={org.planExpiresAt ?? "none"}
                      aria-label="Pagado hasta"
                      onBlur={(e) => {
                        const next = fromDateInput(e.target.value);
                        if (next !== org.planExpiresAt) update.mutate({ planExpiresAt: next });
                      }}
                    />
                    <ExpiryTag org={org} />
                  </label>
                  <label title="La prueba de Pro del alta. Mientras corre, la empresa en Gratis tiene todo Pro; al terminar vuelve a Gratis sin cortar nada.">
                    Prueba de Pro hasta
                    <input
                      type="date"
                      className="pc-select"
                      defaultValue={toDateInput(org.trialEndsAt)}
                      key={org.trialEndsAt ?? "none"}
                      aria-label="Prueba de Pro hasta"
                      onBlur={(e) => {
                        // Se compara el día: la del alta lleva hora exacta y solo pasar por el campo no debe moverla.
                        if (e.target.value !== toDateInput(org.trialEndsAt)) update.mutate({ trialEndsAt: fromDateInput(e.target.value) });
                      }}
                    />
                    {org.inTrial ? <span className="pc-muted">en curso</span> : org.trialEndsAt ? <span className="pc-muted">terminada</span> : null}
                  </label>
                  {/* Más días de prueba a quien los pide: desde el fin actual (o desde hoy, si ya terminó). */}
                  <span className="pc-trial-more" role="group" aria-label="Dar más días de prueba">
                    {[7, 15].map((days) => (
                      <button
                        key={days}
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={update.isPending || planFor(org.plan).key !== "free"}
                        title={
                          planFor(org.plan).key !== "free"
                            ? "Tiene un plan de pago: la prueba no aplica"
                            : `La prueba de Pro sigue ${days} días más${org.inTrial ? "" : ", desde hoy"}. Queda en el diario.`
                        }
                        onClick={() => {
                          const from = Math.max(Date.now(), org.trialEndsAt ? new Date(org.trialEndsAt).getTime() : 0);
                          const until = new Date(from + days * 86_400_000).toISOString();
                          update.mutate({ trialEndsAt: until }, { onSuccess: () => toast.success(`Prueba de Pro hasta el ${date(until)}.`) });
                        }}
                      >
                        +{days} días
                      </button>
                    ))}
                  </span>
                  <span style={{ flex: 1 }} />
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={loginAs.isPending || !org.isActive || mine}
                    title={mine ? "Es tu propia empresa" : "Abre su panel en otra pestaña como su administrador. Queda en el diario."}
                    onClick={() => loginAs.mutate()}
                    data-login-as
                  >
                    <NavIcon name="logout" size={14} /> Entrar como admin
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${org.isActive ? "btn-ghost" : "btn-primary"}`}
                    disabled={update.isPending || mine}
                    title={mine ? "Es tu propia empresa" : org.isActive ? "Nadie de la empresa podrá entrar" : "Volver a dar acceso"}
                    onClick={() => {
                      if (org.isActive) {
                        void confirmDialog({
                          message: `¿Suspender "${org.name}"? Nadie de la empresa podrá entrar hasta que la reactives. Sus datos no se tocan.`,
                          danger: true,
                        }).then((ok) => ok && update.mutate({ isActive: false }));
                      } else update.mutate({ isActive: true });
                    }}
                  >
                    {org.isActive ? "Suspender" : "Reactivar"}
                  </button>
                </div>
              </section>

              {/* Notas */}
              <section className="pc-section">
                <h3>Notas internas</h3>
                <NotesEditor key={org.id} value={org.platformNotes} onSave={(v) => update.mutate({ platformNotes: v })} />
              </section>

              {/* Lo que nos escribió por el chat de soporte */}
              <SupportSection orgId={org.id} />

              {/* Lo que contó en el asistente de bienvenida */}
              <BusinessSection business={d.business ?? null} />

              {/* En qué paso de la puesta en marcha se quedó */}
              <StepsSection onboarding={d.onboarding ?? null} />

              {/* Cifras */}
              <section className="pc-section">
                <h3>Este mes</h3>
                <div className="pc-mini">
                  <div><span>Equipo</span><b>{org.users}</b></div>
                  <div><span>Números</span><b>{org.numbers}{org.numbersWithError > 0 && <small className="pc-danger" style={{ marginLeft: 6 }}>{org.numbersWithError} con error</small>}</b></div>
                  <div><span>Contactos</span><b>{org.contacts.toLocaleString("es")}</b></div>
                  <div><span>Mensajes 30 d</span><b>{org.messages30d.toLocaleString("es")}</b></div>
                  <div><span>Activos este mes</span><b>{org.activeContactsMonth.toLocaleString("es")}</b><span>{planFor(org.plan).limits.activeContacts !== null ? `plan: ${planFor(org.plan).limits.activeContacts!.toLocaleString("es")}` : "sin referencia"}</span></div>
                  <div><span>Chats abiertos</span><b>{d.counts.openConversations}</b></div>
                  <div><span>Ganadas 30 d</span><b>{org.wonDeals30d}</b>{d.won30d.length > 0 && <span>{d.won30d.map((w) => `${w.total.toLocaleString("es", { maximumFractionDigits: 0 })} ${w.currency}`).join(" · ")}</span>}</div>
                  <div><span>IA del mes</span><b>{org.aiCostMonthUsd > 0 ? money(org.aiCostMonthUsd) : "—"}</b></div>
                  <div><span>Fallidos 24 h</span><b style={org.failedMessages24h > 0 ? { color: "var(--danger)" } : undefined}>{org.failedMessages24h}</b></div>
                </div>
              </section>

              {/* Actividad */}
              <section className="pc-section">
                <h3>Mensajes · 14 días</h3>
                <ActivityBars data={d.activity} />
              </section>

              {/* Equipo */}
              <section className="pc-section">
                <h3>Equipo · {d.users.length}</h3>
                {resetLink && <ResetLinkBox link={resetLink.link} name={resetLink.name} onClose={() => setResetLink(null)} />}
                {d.users.length === 0 ? (
                  <p className="pc-empty">Sin usuarios.</p>
                ) : (
                  <table className="pc-table is-compact">
                    <thead>
                      <tr><th>Correo</th><th>Nombre</th><th>WhatsApp</th><th>Rol</th><th>Último acceso</th><th>Estado</th><th>Contraseña</th></tr>
                    </thead>
                    <tbody>
                      {d.users.map((u) => (
                        <tr key={u.id}>
                          <td>{u.email}</td>
                          <td>{u.name ?? "—"}</td>
                          <td>
                            {u.phone ? (
                              <a className="pc-org__wa" href={waLink(u.phone)} target="_blank" rel="noopener noreferrer" title="Escribirle por WhatsApp">
                                {prettyPhone(u.phone)}
                              </a>
                            ) : (
                              <span className="pc-muted">—</span>
                            )}
                          </td>
                          <td>{u.role === "ADMIN" ? "Admin" : "Vendedor"}</td>
                          <td title={u.lastSeenAt ?? undefined}>{relative(u.lastSeenAt)}</td>
                          <td>{u.isActive ? <span className="pc-ok">activo</span> : <span className="pc-muted">inactivo</span>}</td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              disabled={!u.isActive || !org.isActive || makeResetLink.isPending}
                              title={
                                !org.isActive
                                  ? "La empresa está suspendida"
                                  : u.isActive
                                    ? "Enlace de 24 horas para que elija contraseña nueva. Se lo mandas tú; queda en el diario."
                                    : "Está desactivado"
                              }
                              onClick={() => makeResetLink.mutate({ id: u.id, name: u.name })}
                              data-platform-reset={u.email}
                            >
                              <NavIcon name="key" size={13} /> Enlace
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              {/* Números */}
              <section className="pc-section">
                <h3>Números de WhatsApp · {d.numbers.length}</h3>
                {d.numbers.length === 0 ? (
                  <p className="pc-empty">Ningún número conectado todavía.</p>
                ) : (
                  <table className="pc-table is-compact">
                    <thead>
                      <tr><th>Número</th><th>Modo</th><th>Estado</th><th>Conversiones</th><th>Desde</th></tr>
                    </thead>
                    <tbody>
                      {d.numbers.map((w) => (
                        <tr key={w.id}>
                          <td>{w.displayPhoneNumber ?? "—"}{w.label && <span className="pc-muted"> · {w.label}</span>}</td>
                          <td>{w.mode === "coexistence" ? "Coexistencia" : "API"}</td>
                          <td className="wrap">
                            {!w.isActive ? (
                              <span className="pc-muted">desconectado</span>
                            ) : w.status === "error" ? (
                              <span className="pc-danger" title={w.statusReason ?? undefined}>error{w.statusReason ? ` · ${w.statusReason}` : ""}</span>
                            ) : (
                              <span className="pc-ok">conectado</span>
                            )}
                          </td>
                          <td>{w.capiEnabled ? <span className="pc-ok">activas</span> : <span className="pc-muted">no</span>}</td>
                          <td>{date(w.connectedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              {d.billing && <BillingSection orgId={id} billing={d.billing} />}

              <ReferralSection orgId={id} />

              {/* IA */}
              <section className="pc-section">
                <h3>Inteligencia artificial · este mes</h3>
                <p className="pc-muted" style={{ margin: "0 0 10px", fontSize: 13 }}>
                  {org.aiOwnKey
                    ? "Usa su propia clave de IA: no gasta la IA de Driony y el consumo lo paga ella."
                    : org.aiIncludedLimit !== null
                      ? `IA de Driony: ${formatTokens(org.aiIncludedTokens)} de ${formatTokens(org.aiIncludedLimit)} tokens del plan${org.aiExtraUsedMonth > 0 ? ` (+${formatTokens(org.aiExtraUsedMonth)} extra)` : ""} · ${money(org.aiPlatformCostMonthUsd)} de ${money(orgAiCapUsd(org))} de tope (a precio de lista).`
                      : "Sin clave propia y sin IA incluida: su agente no responde."}
                </p>
                {org.aiIncludedLimit !== null && <AiPacks orgId={id} packs={d.aiPacks} />}
                {d.ai.length === 0 ? (
                  <p className="pc-empty">Sin uso de IA este mes.</p>
                ) : (
                  <table className="pc-table is-compact">
                    <thead>
                      <tr><th>Función</th><th>Clave</th><th>Modelo</th><th className="num">Llamadas</th><th className="num">Tokens</th><th className="num">USD lista</th></tr>
                    </thead>
                    <tbody>
                      {d.ai.map((r) => (
                        <tr key={`${r.source}-${r.feature}-${r.model}`}>
                          <td>{FEATURE_LABEL[r.feature] ?? r.feature}</td>
                          <td>
                            {r.source === "platform" ? (
                              <span className="pc-chip">Driony</span>
                            ) : r.source === "courtesy" ? (
                              <span className="pc-chip" title="Preguntas gratis del copiloto: las paga Driony, no cuentan en el cupo">Driony · gratis</span>
                            ) : (
                              <span className="pc-muted">propia</span>
                            )}
                          </td>
                          <td>{r.model}</td>
                          <td className="num">{r.calls.toLocaleString("es")}</td>
                          <td className="num">{(r.inputTokens + r.outputTokens).toLocaleString("es")}</td>
                          <td className="num">{r.usd.toFixed(3)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              {/* Configuración */}
              <section className="pc-section">
                <h3>Qué tiene configurado</h3>
                <div className="pc-mini">
                  <div><span>Agentes de IA</span><b>{d.counts.agents}</b></div>
                  <div><span>Flujos</span><b>{d.counts.flows}</b></div>
                  <div><span>Difusiones</span><b>{d.counts.campaigns}</b></div>
                  <div><span>Oportunidades</span><b>{d.counts.deals.toLocaleString("es")}</b></div>
                  <div><span>Claves de API</span><b>{d.counts.apiKeys}</b></div>
                  <div><span>Webhooks</span><b>{d.counts.webhooks}</b></div>
                  <div><span>Plan</span><b style={{ fontSize: 13 }}>{planFor(org.plan).name}</b></div>
                </div>
              </section>

              {/* Historial */}
              <section className="pc-section">
                <h3>Historial del operador</h3>
                {d.audit.length === 0 ? (
                  <p className="pc-empty">Nada todavía.</p>
                ) : (
                  <table className="pc-table is-compact" data-org-audit>
                    <tbody>
                      {d.audit.map((e) => (
                        <tr key={e.id}>
                          <td style={{ width: 130 }} title={e.createdAt}>{dateTime(e.createdAt)}</td>
                          <td className="wrap">{describeAudit(e)}</td>
                          <td className="pc-muted">{e.actorEmail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </>
          )}
        </div>
      </aside>
    </>
  );
}

function ExpiryTag({ org }: { org: PlatformOrgDetail["org"] }) {
  const e = expiry(org);
  if (e.kind === "none") return null;
  if (e.kind === "expired") return <span className="pc-danger">{e.label}</span>;
  if (e.kind === "soon") return <span className="pc-warn">{e.label}</span>;
  return null;
}

function NotesEditor({ value, onSave }: { value: string | null; onSave: (v: string | null) => void }) {
  const [text, setText] = useState(value ?? "");
  return (
    <textarea
      className="pc-notes"
      value={text}
      placeholder="Quién es, qué pagó y cuándo, qué pidió por correo… Solo lo ve el operador."
      aria-label="Notas internas"
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const v = text.trim() || null;
        if (v !== (value ?? null)) onSave(v);
      }}
    />
  );
}

/** Lo que contó la empresa en el asistente de bienvenida: su rubro, qué vende y cómo quiere su agente. */
function BusinessSection({ business: b }: { business: PlatformOrgDetail["business"] }) {
  return (
    <section className="pc-section" data-org-business>
      <h3>
        Su negocio
        {b && <span className="pc-muted" style={{ fontWeight: 400 }}>· {b.builtAt ? `IA armada el ${date(b.builtAt)}` : "no terminó el asistente"}</span>}
      </h3>
      {!b ? (
        <p className="pc-empty">No pasó por el asistente de bienvenida, o no llegó a guardarlo.</p>
      ) : (
        <div className="pc-biz">
          <div className="pc-mini">
            <div><span>Rubro</span><b style={{ fontSize: 13 }}>{businessLabel(b.type)}</b></div>
            <div><span>Ciudad</span><b style={{ fontSize: 13 }}>{b.city || "—"}</b></div>
            <div><span>Objetivo del agente</span><b style={{ fontSize: 13 }}>{goalLabel(b.goal) || "—"}</b></div>
            <div><span>Tono</span><b style={{ fontSize: 13 }}>{toneLabel(b.tone) || "—"}</b></div>
            <div><span>Nombre del agente</span><b style={{ fontSize: 13 }}>{b.agentName || "—"}</b></div>
            <div>
              <span>Responde</span>
              <b style={{ fontSize: 13 }}>{b.autopilot === false ? "lo revisa una persona" : b.autopilot ? "solo (autopiloto)" : "—"}</b>
            </div>
            <div style={{ gridColumn: "span 2" }}>
              <span>Horario</span>
              <b style={{ fontSize: 13 }}>{b.hours ?? "—"}{b.hours && b.timezone && <small className="pc-muted"> · {b.timezone}</small>}</b>
            </div>
          </div>
          {(b.description || b.website) && (
            <div className="pc-biz__block">
              <span>Qué vende y a quién</span>
              {b.description && <p>{b.description}</p>}
              {b.website && (
                <a href={websiteHref(b.website)} target="_blank" rel="noopener noreferrer nofollow">
                  {b.website}
                </a>
              )}
            </div>
          )}
          {b.answers.length > 0 && (
            <dl className="pc-biz__block">
              {b.answers.map((a) => (
                <div key={a.question}>
                  <dt>{a.question}</dt>
                  <dd>{a.answer}</dd>
                </div>
              ))}
            </dl>
          )}
          {b.extra && (
            <div className="pc-biz__block">
              <span>Algo más que contó</span>
              <p>{b.extra}</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * Los primeros pasos de la empresa, uno por uno. Son los mismos que ve ella en
 * su panel: aquí sirven para saber en cuál se quedó y por dónde ayudarla.
 */
function StepsSection({ onboarding: o }: { onboarding: PlatformOrgDetail["onboarding"] }) {
  if (!o) return null;
  const next = o.steps.find((s) => s.status === "pending");
  return (
    <section className="pc-section" data-org-steps>
      <h3>
        Primeros pasos
        <span className="pc-muted" style={{ fontWeight: 400 }}>
          · {o.done} de {o.total}
          {next ? ` · se quedó en «${STEP_LABEL[next.key]}»` : " · completos"}
        </span>
      </h3>
      <ul className="pc-onb">
        {o.steps.map((s) => (
          <li key={s.key} className={`is-${s.status}`} data-step={s.key} data-status={s.status}>
            <span className="pc-onb__mark" aria-hidden="true">
              {s.status === "done" ? <NavIcon name="check" size={11} /> : s.status === "skipped" ? <NavIcon name="minus" size={11} /> : null}
            </span>
            <span className="pc-onb__label">{STEP_LABEL[s.key]}</span>
            <small>{stepNote(s)}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Catorce días de barras apiladas: recibidos (Super Sonic) y enviados (Sea Angel hondo). */
function ActivityBars({ data }: { data: { day: string; inbound: number; outbound: number }[] }) {
  const byDay = new Map(data.map((d) => [d.day, d]));
  const days: { day: string; inbound: number; outbound: number }[] = [];
  const today = new Date();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const v = byDay.get(key);
    days.push({ day: key, inbound: v?.inbound ?? 0, outbound: v?.outbound ?? 0 });
  }
  const max = Math.max(1, ...days.map((d) => d.inbound + d.outbound));
  const total = days.reduce((a, d) => a + d.inbound + d.outbound, 0);
  return (
    <div>
      <div className="pc-bars" role="img" aria-label={`${total} mensajes en 14 días`}>
        {days.map((d) => (
          <div key={d.day} className="pc-bars__day" title={`${date(d.day)}: ${d.inbound} recibidos · ${d.outbound} enviados`}>
            <span className="pc-bars__out" style={{ height: `${(d.outbound / max) * 100}%` }} />
            <span className="pc-bars__in" style={{ height: `${(d.inbound / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="pc-legend">
        <span><i style={{ background: "var(--accent)" }} />Recibidos</span>
        <span><i style={{ background: "var(--chart-2)" }} />Enviados</span>
        <span style={{ marginLeft: "auto" }}>{total.toLocaleString("es")} en 14 días</span>
      </div>
    </div>
  );
}

const SUB_STATUS: Record<string, string> = { active: "Activa", past_due: "Pendiente de pago", ended: "Terminada" };

/**
 * El cobro en línea de la empresa: su suscripción, la tarjeta y los últimos
 * pagos. Cambiar el plan a mano sigue funcionando arriba; aquí se puede además
 * cancelar la renovación (sigue hasta lo pagado).
 */
function BillingSection({ orgId, billing }: { orgId: string; billing: NonNullable<PlatformOrgDetail["billing"]> }) {
  const queryClient = useQueryClient();
  const cancel = useMutation({
    mutationFn: () => cancelPlatformBilling(orgId),
    onSuccess: (detail) => {
      queryClient.setQueryData(["platform", "org", orgId], detail);
      toast.success("Renovación cancelada");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const sub = billing.subscription;
  const withCredit = billing.payments.slice(0, 10).some((p) => p.creditCents > 0);
  return (
    <section className="pc-section" data-org-billing>
      <h3>Cobros en línea</h3>
      {sub ? (
        <p className="pc-muted" style={{ margin: "0 0 10px", fontSize: 13 }}>
          {SUB_STATUS[sub.status] ?? sub.status} · {PLANS[sub.plan as keyof typeof PLANS]?.name ?? sub.plan}, {sub.period === "month" ? "mensual" : sub.period === "half" ? "cada 6 meses" : "anual"} · pagado hasta {date(sub.periodEnd)}
          {sub.cancelAtPeriodEnd ? " · renovación cancelada" : ""}
          {sub.graceEndsAt ? ` · gracia hasta ${date(sub.graceEndsAt)}` : ""}
          {sub.lastFailure ? ` · último fallo: «${sub.lastFailure}»` : ""}
          {billing.card ? ` · ${billing.card.brand} ••${billing.card.last4}` : " · sin tarjeta"}
        </p>
      ) : (
        <p className="pc-empty">No paga en línea{billing.card ? ` (tiene ${billing.card.brand} ••${billing.card.last4} guardada)` : ""}: su plan se lleva a mano.</p>
      )}
      {sub?.status === "active" && !sub.cancelAtPeriodEnd && (
        <div className="pc-actions" style={{ marginBottom: 10 }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={cancel.isPending}
            onClick={() =>
              void confirmDialog({
                message: `¿Cancelar la renovación? Sigue con su plan hasta el ${date(sub.periodEnd)} y ese día pasa a Gratis. No se le cobra nada más.`,
                danger: true,
              }).then((ok) => ok && cancel.mutate())
            }
          >
            Cancelar renovación
          </button>
        </div>
      )}
      {billing.payments.length > 0 && (
        <table className="pc-table is-compact">
          <thead>
            {/* Con saldo de referidos en algún pago: el precio, el saldo usado y lo cobrado. */}
            {withCredit ? (
              <tr><th>Fecha</th><th>Qué</th><th className="num">Precio</th><th className="num">Saldo</th><th className="num">Cobrado</th><th>Estado</th><th>Medio</th></tr>
            ) : (
              <tr><th>Fecha</th><th>Qué</th><th className="num">Importe</th><th>Estado</th><th>Medio</th></tr>
            )}
          </thead>
          <tbody>
            {billing.payments.slice(0, 10).map((p) => (
              <tr key={p.id} className={p.status === "paid" ? "" : "is-off"}>
                <td>{date(p.paidAt ?? p.createdAt)}</td>
                <td className="wrap">{p.description}</td>
                {withCredit && <td className="num">{formatCents(p.listCents, p.currency)}</td>}
                {withCredit && <td className="num">{p.creditCents > 0 ? `−${formatCents(p.creditCents, p.currency)}` : "—"}</td>}
                <td className="num">{formatCents(p.amountCents, p.currency)}</td>
                <td title={p.failureReason ?? undefined}>{PAY_STATUS[p.status] ?? p.status}</td>
                <td className="pc-muted">{p.method === "credit" ? "Pagado con saldo" : (p.mediaLabel ?? "—")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

const CREDIT_KIND: Record<string, string> = {
  welcome: "Bienvenida",
  reward: "Premio",
  applied: "Usado en un pago",
  returned: "Devuelto",
  adjust: "Ajuste",
};

/**
 * Referidos de la empresa: su enlace, sus códigos (el operador puede ponerle
 * otro, retirar uno o devolverlo), quién la recomendó (se puede poner o
 * quitar a mano, para ventas cerradas por fuera), a cuántas recomendó, su saldo
 * con sus movimientos y «Ajustar saldo». Lo que se cambia aquí queda en el diario.
 */
function ReferralSection({ orgId }: { orgId: string }) {
  const queryClient = useQueryClient();
  const key = ["platform", "org", orgId, "referral"];
  const q = useQuery({ queryKey: key, queryFn: () => fetchPlatformOrgReferral(orgId) });
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState("");
  const [adjusting, setAdjusting] = useState(false);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const found = useQuery({
    queryKey: ["platform", "orgs", "pick", search],
    queryFn: () => fetchPlatformOrgs(search),
    enabled: picking && search.trim().length >= 2,
  });
  const done = (msg: string) => (detail: Awaited<ReturnType<typeof fetchPlatformOrgReferral>>) => {
    queryClient.setQueryData(key, detail);
    void queryClient.invalidateQueries({ queryKey: ["platform", "org", orgId] });
    void queryClient.invalidateQueries({ queryKey: ["platform", "referrals"] });
    toast.success(msg);
  };
  const setReferrer = useMutation({
    mutationFn: (referrerOrgId: string | null) => setPlatformReferrer(orgId, referrerOrgId),
    onSuccess: (detail, referrerOrgId) => {
      done(referrerOrgId ? "Guardado: sus próximos pagos dan saldo a quien la recomendó" : "Quitado")(detail);
      setPicking(false);
      setSearch("");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const adjust = useMutation({
    mutationFn: (input: { cents: number; note: string }) => adjustPlatformCredit(orgId, input),
    onSuccess: (detail) => {
      done("Saldo ajustado")(detail);
      setAdjusting(false);
      setAmount("");
      setNote("");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const d = q.data;
  if (q.isPending) return <section className="pc-section"><h3>Referidos</h3><div className="skeleton" style={{ height: 60 }} /></section>;
  if (!d) return null;
  const money = (cents: number) => formatCents(cents, d.currency);
  const cents = Math.round(Number(amount.replace(",", ".")) * 100);
  const canAdjust = Number.isFinite(cents) && cents !== 0 && note.trim().length >= 3;

  return (
    <section className="pc-section" data-org-referrals>
      <h3>Referidos</h3>
      <p className="pc-muted" style={{ margin: "0 0 10px", fontSize: 13 }}>
        {d.url ? (
          <>
            Su enlace: <code style={{ userSelect: "all" }}>{d.url}</code> ·{" "}
          </>
        ) : (
          "Aún no ha abierto su enlace · "
        )}
        Recomendó a {d.referredCount} {d.referredCount === 1 ? "empresa" : "empresas"} ·{" "}
        <span data-org-invites>
          {d.invitesSent} {d.invitesSent === 1 ? "invitación" : "invitaciones"} por correo
        </span>{" "}
        · Saldo: <strong data-org-credit>{money(d.balanceCents)}</strong>
      </p>

      <OrgReferralCodes orgId={orgId} detail={d} onDone={done} />

      <p style={{ margin: "0 0 10px", fontSize: 13 }}>
        {d.referredBy ? (
          <>
            La recomendó <strong>{d.referredBy.name}</strong>
            {d.referredBy.byOperator ? " (puesto a mano)" : ""}.
          </>
        ) : (
          <span className="pc-muted">Nadie la recomendó.</span>
        )}
      </p>
      <div className="pc-actions" style={{ marginBottom: 10 }}>
        {d.referredBy ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={setReferrer.isPending}
            onClick={() =>
              void confirmDialog({
                message: `¿Quitar a ${d.referredBy!.name} como quien la recomendó? Sus próximos pagos ya no le darán saldo. El saldo que ya ganó se queda.`,
                danger: true,
              }).then((ok) => ok && setReferrer.mutate(null))
            }
          >
            Quitar
          </button>
        ) : (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPicking((v) => !v)}>
            Poner quién la recomendó
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAdjusting((v) => !v)}>
          Ajustar saldo
        </button>
      </div>

      {picking && !d.referredBy && (
        <div className="pc-refs__form">
          <label>
            <span>Empresa que la recomendó</span>
            <input className="input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Busca por nombre o subdominio" autoFocus />
          </label>
          <p className="pc-muted" style={{ margin: 0, fontSize: 12.5 }}>
            Ponerla a mano no da saldo de bienvenida; cuentan los pagos que se confirmen desde ahora.
          </p>
          {found.data && (
            <ul className="pc-refs__pick">
              {found.data
                .filter((o) => o.id !== orgId)
                .slice(0, 6)
                .map((o) => (
                  <li key={o.id}>
                    <button
                      type="button"
                      disabled={setReferrer.isPending}
                      onClick={() => void confirmDialog({ message: `¿Poner a ${o.name} como quien la recomendó?` }).then((ok) => ok && setReferrer.mutate(o.id))}
                    >
                      <strong>{o.name}</strong> <span className="pc-muted">{o.slug}</span>
                    </button>
                  </li>
                ))}
              {found.data.filter((o) => o.id !== orgId).length === 0 && <li className="pc-muted">Ninguna empresa con ese nombre.</li>}
            </ul>
          )}
        </div>
      )}

      {adjusting && (
        <form
          className="pc-refs__form"
          onSubmit={(e) => {
            e.preventDefault();
            if (canAdjust) adjust.mutate({ cents, note: note.trim() });
          }}
        >
          <label>
            <span>Importe en dólares (con «−» para restar)</span>
            <input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="5 o -5" autoFocus />
          </label>
          <label>
            <span>Motivo (queda en el diario)</span>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Regalo por la feria" />
          </label>
          <div className="pc-actions">
            <button type="submit" className="btn btn-primary btn-sm" disabled={!canAdjust || adjust.isPending}>
              {canAdjust ? `${cents < 0 ? "Restar" : "Sumar"} ${money(Math.abs(cents))}` : "Ajustar"}
            </button>
          </div>
        </form>
      )}

      {d.movements.length > 0 && (
        <table className="pc-table is-compact">
          <thead>
            <tr><th>Fecha</th><th>Movimiento</th><th className="num">Importe</th><th>Detalle</th></tr>
          </thead>
          <tbody>
            {d.movements.map((m) => (
              <tr key={m.id} data-credit-kind={m.kind}>
                <td>{date(m.createdAt)}</td>
                <td>{CREDIT_KIND[m.kind] ?? m.kind}</td>
                <td className="num">{m.cents < 0 ? `−${money(-m.cents)}` : money(m.cents)}</td>
                <td className="wrap pc-muted">
                  {[m.otherOrgName, m.note, m.kind === "adjust" ? m.createdBy : null].filter(Boolean).join(" · ") || "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/**
 * Tokens extra de la empresa: los paquetes que tiene (también los vencidos) y
 * el formulario para añadir uno al recibir su pago, o de regalo. Quitar uno lo
 * vence ya; lo gastado queda en su historial.
 */
function AiPacks({ orgId, packs }: { orgId: string; packs: PlatformOrgDetail["aiPacks"] }) {
  const queryClient = useQueryClient();
  const [pick, setPick] = useState<string>(AI_PACKS[0].key);
  const [custom, setCustom] = useState("");
  const [price, setPrice] = useState<string>(String(AI_PACKS[0].priceUsd));
  const [note, setNote] = useState("");
  const done = (detail: PlatformOrgDetail) => {
    queryClient.setQueryData(["platform", "org", orgId], detail);
    void queryClient.invalidateQueries({ queryKey: ["platform"] });
  };
  const grant = useMutation({
    mutationFn: (input: GrantAiPackInput) => grantPlatformAiPack(orgId, input),
    onSuccess: (detail, input) => {
      done(detail);
      toast.success(`Añadidos ${formatTokens(input.tokens)} de tokens extra`);
      setNote("");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (packId: string) => removePlatformAiPack(orgId, packId),
    onSuccess: done,
    onError: (e) => toast.error((e as Error).message),
  });
  const tokens = pick === "custom" ? Math.floor(Number(custom)) : (AI_PACKS.find((p) => p.key === pick)?.tokens ?? 0);
  const priceUsd = price.trim() === "" ? null : Number(price.replace(",", "."));
  const valid = tokens > 0 && (priceUsd === null || (Number.isFinite(priceUsd) && priceUsd >= 0));

  return (
    <div className="pc-packs" data-ai-packs>
      <h4>Tokens extra</h4>
      {packs.length === 0 ? (
        <p className="pc-empty">Sin paquetes. Se gastan después del cupo del plan y valen {AI_PACK_MONTHS} meses.</p>
      ) : (
        <table className="pc-table is-compact">
          <thead>
            <tr><th className="num">Tokens</th><th className="num">Gastados</th><th>Vence</th><th>Pagó</th><th>Nota</th><th /></tr>
          </thead>
          <tbody>
            {packs.map((p) => (
              <tr key={p.id} className={p.active ? "" : "is-off"}>
                <td className="num">{formatTokens(p.tokens)}</td>
                <td className="num">{formatTokens(p.used)}</td>
                <td>{p.active ? date(p.expiresAt) : <span className="pc-muted">vencido · {date(p.expiresAt)}</span>}</td>
                <td>{p.priceUsd === null ? <span className="pc-muted">regalo</span> : money(p.priceUsd)}</td>
                <td className="wrap pc-muted" title={p.createdBy ?? undefined}>{p.note ?? "—"}</td>
                <td>
                  {p.active && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={remove.isPending}
                      onClick={() =>
                        void confirmDialog({
                          message: `¿Quitar este paquete? Le quedan ${formatTokens(p.tokens - p.used)} de tokens; vence ya y no se pueden recuperar.`,
                          danger: true,
                        }).then((ok) => ok && remove.mutate(p.id))
                      }
                    >
                      Quitar
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form
        className="pc-actions"
        style={{ marginTop: 10 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) grant.mutate({ tokens, priceUsd, note: note.trim() || null });
        }}
      >
        <label>
          Paquete
          <select
            className="pc-select"
            value={pick}
            aria-label="Paquete"
            onChange={(e) => {
              setPick(e.target.value);
              const p = AI_PACKS.find((x) => x.key === e.target.value);
              setPrice(p ? String(p.priceUsd) : "");
            }}
          >
            {AI_PACKS.map((p) => (
              <option key={p.key} value={p.key}>
                {formatTokens(p.tokens)} · USD {p.priceUsd}
              </option>
            ))}
            <option value="custom">Otro número</option>
          </select>
        </label>
        {pick === "custom" && (
          <label>
            Tokens
            <input className="pc-select" type="number" min={1} max={2000000000} step={1000000} value={custom} onChange={(e) => setCustom(e.target.value)} aria-label="Tokens" style={{ width: 150 }} />
          </label>
        )}
        <label title="Lo que pagó, en USD. Vacío = regalo o compensación.">
          Pagó (USD)
          <input className="pc-select" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="regalo" aria-label="Pagó (USD)" style={{ width: 90 }} />
        </label>
        <label style={{ flex: 1, minWidth: 160 }}>
          Nota
          <input className="pc-select" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Yape 31/10, factura F001-123…" aria-label="Nota" />
        </label>
        <button type="submit" className="btn btn-primary btn-sm" disabled={!valid || grant.isPending} data-ai-pack-add>
          Añadir
        </button>
      </form>
    </div>
  );
}

/** Sus chats con el soporte de Driony (desde el «?» de su panel). */
function SupportSection({ orgId }: { orgId: string }) {
  const q = useQuery({ queryKey: ["platform", "support", "org", orgId], queryFn: () => fetchPlatformSupport(orgId) });
  const threads = q.data?.threads ?? [];
  return (
    <section className="pc-section" data-org-support>
      <h3>Soporte{q.data ? ` · ${threads.length}` : ""}</h3>
      {q.isPending && <div className="skeleton" style={{ height: 48 }} />}
      {q.isError && <p className="pc-danger">No se pudo cargar.</p>}
      {q.data && threads.length === 0 && <p className="pc-muted" style={{ margin: 0 }}>Nadie de esta empresa escribió al soporte.</p>}
      {threads.length > 0 && <ThreadList threads={threads} compact />}
    </section>
  );
}
