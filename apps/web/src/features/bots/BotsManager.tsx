"use client";

import { readableInk } from "@/lib/readable-ink";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { confirmDialog } from "@/lib/confirm";
import { formatTokens, aiQuotaLevel, type BotDto, type BotTargets, type PaymentMethodDto } from "@crm/shared";
import { ownSummary } from "./attends";
import { deleteBot, fetchBots, fetchChatReviews, fetchKnowledge, fetchMe, fetchPaymentMethods } from "@/lib/bff";
import { KnowledgeManager } from "@/features/knowledge/KnowledgeManager";
import { BotEditor, type AgentTab } from "./BotEditor";
import { PaymentMethodsManager } from "./PaymentMethodsManager";
import { AgentPlayground } from "./AgentPlayground";
import { AgentImprove } from "./AgentImprove";
import { AgentSetupWizard } from "./AgentSetupWizard";
import { ChatReviewPanel } from "./ChatReviewPanel";
import { isGenericPrompt } from "./agentCopy";
import { primaryBtn } from "./styles";
import { softBtn } from "@/components/ui";
import { NavIcon } from "@/components/NavIcons";
import Link from "next/link";
import { resetLabel, useAiStatus } from "@/features/copilot/useAiStatus";

type Selection =
  | { kind: "none" }
  | { kind: "new" }
  /** `tab`: la pestaña con la que se abre (desde «Cómo te pagan», la del interruptor). */
  | { kind: "edit"; id: string; tab?: AgentTab }
  | { kind: "reviews" }
  | { kind: "knowledge" }
  | { kind: "payments" };

export function BotsManager() {
  const queryClient = useQueryClient();
  const { data, isPending, isError, error } = useQuery({
    queryKey: ["bots"],
    queryFn: fetchBots,
  });
  const [sel, setSel] = useState<Selection>({ kind: "none" });
  const [testing, setTesting] = useState<{ id?: string; name?: string } | null>(
    null,
  );
  // «Mejorar agente»: medir, proponer y comparar sobre casos de prueba.
  const [improving, setImproving] = useState<{ id: string; name: string } | null>(null);
  // El editor guarda su copia de las instrucciones: al cambiarlas desde «Mejorar» se vuelve a montar.
  const [promptRev, setPromptRev] = useState(0);
  // Asistente paso a paso: con un agente, lo configura; sin él, crea uno.
  const [wizard, setWizard] = useState<{ bot: BotDto | null } | null>(null);
  // El editor avisa si hay cambios sin guardar; así no se pierden al cambiar de agente.
  const dirtyRef = useRef(false);
  const onDirtyChange = useCallback((d: boolean) => {
    dirtyRef.current = d;
  }, []);
  const select = (next: Selection) => {
    if (!dirtyRef.current) return setSel(next);
    void confirmDialog({ message: "Tienes cambios sin guardar. ¿Salir sin guardar?", danger: true }).then((ok) => {
      if (ok) {
        dirtyRef.current = false;
        setSel(next);
      }
    });
  };

  const remove = useMutation({
    mutationFn: deleteBot,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bots"] });
      toast.success("Agente eliminado");
      setSel({ kind: "none" });
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const bots = data?.bots ?? [];

  // Desde Primeros pasos (/agentes?asistente=1): abre el asistente sobre el
  // agente principal si aún tiene instrucciones genéricas; si no, crea otro.
  // Desde el asistente de bienvenida (/agentes?probar=1): abre el simulador
  // con el agente principal.
  useEffect(() => {
    if (!data || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("ver") === "conocimiento") {
      // Lo que saben los agentes (antes, el menú «Conocimiento»).
      setSel({ kind: "knowledge" });
      params.delete("ver");
    } else if (params.get("ver") === "pagos") {
      // Cómo te pagan (antes, Ajustes › Métodos de pago).
      setSel({ kind: "payments" });
      params.delete("ver");
    } else if (params.get("probar") === "1") {
      const main = data.bots.find((b) => b.isDefault) ?? data.bots[0];
      if (main) {
        setSel({ kind: "edit", id: main.id });
        setTesting({ id: main.id, name: main.name });
      }
    } else if (params.get("asistente") === "1") {
      const target = data.bots.find((b) => b.isDefault && isGenericPrompt(b.systemPrompt)) ?? null;
      setWizard({ bot: target });
    } else {
      return;
    }
    params.delete("probar");
    params.delete("asistente");
    const qs = params.toString();
    window.history.replaceState(null, "", window.location.pathname + (qs ? `?${qs}` : ""));
  }, [data]);
  const selectedBot =
    sel.kind === "edit" ? bots.find((b) => b.id === sel.id) ?? null : null;
  const { data: aiStatus } = useAiStatus();
  // Las cuentas a las que pagan los clientes las ve y las cambia solo el administrador.
  const { data: me } = useQuery({ queryKey: ["me"], queryFn: fetchMe, staleTime: 60_000 });
  const canPay = me?.role === "ADMIN";
  const openPayments = canPay ? () => select({ kind: "payments" }) : undefined;

  return (
    <>
    {/* Sin clave de IA no hay agente que valga: que se vea antes de configurar nada. */}
    {aiStatus && !aiStatus.ready && (
      <div className="kb-banner is-warn" role="alert" data-ai-key-banner style={{ maxWidth: 1060, margin: "20px auto -8px" }}>
        <NavIcon name="alert" size={16} />
        {aiStatus.included?.exhausted ? (
          <span className="kb-banner__text">
            <strong>La IA incluida en tu plan llegó a su límite de uso este mes.</strong> Hasta {resetLabel(aiStatus.included)}, los chats en autopilot pasan a Pendientes para tu equipo. Conecta tu clave de IA para seguir ya, o cambia de plan.
          </span>
        ) : (
          <span className="kb-banner__text">
            <strong>Tus agentes no pueden responder: falta la clave de IA.</strong> Hasta que la pongas, los chats en autopilot pasan a Pendientes para tu equipo, sin respuesta automática.
          </span>
        )}
        <Link href="/settings?tab=ai" className="btn btn-primary btn-sm">
          {aiStatus.included?.exhausted ? "Conectar mi clave" : "Configurar la clave"}
        </Link>
      </div>
    )}
    {/* IA de Driony con el cupo lleno o cerca: avisar antes de que el agente deje de atender lo nuevo. */}
    {aiStatus?.ready &&
      aiStatus.source === "included" &&
      aiStatus.included &&
      aiQuotaLevel(aiStatus.included) !== "ok" && (
        <div className={`kb-banner${aiStatus.included.full ? " is-warn" : ""}`} role="status" data-ai-included-banner style={{ maxWidth: 1060, margin: "20px auto -8px" }}>
          <NavIcon name={aiStatus.included.full ? "alert" : "sparkles"} size={16} />
          {aiStatus.included.full ? (
            <span className="kb-banner__text">
              <strong>Se gastaron los {formatTokens(quotaTotal(aiStatus.included))} de tokens de IA de este mes.</strong>{" "}
              Tus agentes terminan las conversaciones que ya atendían; los chats nuevos pasan a Pendientes para tu equipo hasta {resetLabel(aiStatus.included)}.
            </span>
          ) : (
            <span className="kb-banner__text">
              <strong>
                Llevas {formatTokens(aiStatus.included.tokens)} de {formatTokens(quotaTotal(aiStatus.included))} tokens de IA de este mes.
              </strong>{" "}
              Al gastarlos, tus agentes terminan las conversaciones que ya atendían y los chats nuevos pasan a tu equipo. Con tu propia clave no hay cupo.
            </span>
          )}
          <Link href="/settings?tab=plan#extra" className="btn btn-primary btn-sm">
            Tokens extra
          </Link>
          <Link href="/settings?tab=ai" className="btn btn-sm">
            Conectar mi clave
          </Link>
        </div>
      )}
    <div style={wrap} className="agents-wrap">
      {/* Lista */}
      <aside style={listCol} className="agents-list" data-tour="agents-list">
        <div style={listHeader}>
          <strong>Agentes</strong>
          <span style={{ display: "flex", gap: 6 }}>
            <button
              onClick={() => setWizard({ bot: null })}
              style={softBtn}
              title="Arma un agente nuevo respondiendo cinco preguntas"
              data-tour="agents-wizard"
            >
              <NavIcon name="sparkles" size={14} /> Con ayuda
            </button>
            <button onClick={() => select({ kind: "new" })} style={primaryBtn}>
              + Nuevo
            </button>
          </span>
        </div>

        {isPending && <p style={muted}>Cargando…</p>}
        {isError && <p style={{ color: "var(--danger)" }}>{(error as Error).message}</p>}

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {bots.map((b) => (
            <BotCard
              key={b.id}
              bot={b}
              targets={data?.targets}
              active={sel.kind === "edit" && sel.id === b.id}
              onClick={() => select({ kind: "edit", id: b.id })}
            />
          ))}
          {!isPending && bots.length === 0 && (
            <p style={muted}>No hay agentes. Crea el primero con “+ Nuevo”.</p>
          )}
        </div>
        <ReviewsCard active={sel.kind === "reviews"} onClick={() => select({ kind: "reviews" })} />
        <KnowledgeCard active={sel.kind === "knowledge"} onClick={() => select({ kind: "knowledge" })} />
        {canPay && <PaymentsCard active={sel.kind === "payments"} onClick={() => select({ kind: "payments" })} />}
      </aside>

      {/* Detalle */}
      <section style={detailCol} className="agents-detail" data-tour="agents-editor">
        {/* Quien llega a «Cómo te pagan» por un enlace sin ser administrador ve lo de siempre. */}
        {(sel.kind === "none" || (sel.kind === "payments" && !!me && !canPay)) && (
          <div style={empty}>
            <div style={{ color: "var(--muted)", opacity: 0.7 }}>
              <NavIcon name="bot" size={44} />
            </div>
            <p style={muted}>
              Elige un agente para configurarlo, o crea uno nuevo. Puedes tener
              uno para todos tus números o uno distinto por número.
            </p>
            <button
              onClick={() => setWizard({ bot: bots.find((b) => b.isDefault && isGenericPrompt(b.systemPrompt)) ?? null })}
              style={primaryBtn}
            >
              <NavIcon name="sparkles" size={15} />
              Armar mi agente paso a paso
            </button>
            <button onClick={() => setTesting({})} style={softBtn} data-tour="agents-try">
              <NavIcon name="flask" size={15} />
              Probar el agente principal
            </button>
          </div>
        )}

        {sel.kind === "reviews" && (
          <ChatReviewPanel
            bots={bots}
            onPromptChanged={() => {
              dirtyRef.current = false;
              void queryClient.invalidateQueries({ queryKey: ["bots"] }).then(() => setPromptRev((n) => n + 1));
            }}
          />
        )}

        {sel.kind === "knowledge" && <KnowledgeManager />}

        {sel.kind === "payments" && canPay && (
          <PaymentMethodsManager bots={bots} onOpenAgent={(id) => setSel({ kind: "edit", id, tab: "hace" })} />
        )}

        {sel.kind === "new" && data && (
          <>
            <h2 style={detailTitle}>Nuevo agente</h2>
            <BotEditor
              bot={null}
              availableTools={data.availableTools}
              targets={data.targets}
              principalName={bots.find((b) => b.isDefault)?.name ?? null}
              onSaved={(b) => {
                dirtyRef.current = false;
                setSel({ kind: "edit", id: b.id });
              }}
              onCancel={() => setSel({ kind: "none" })}
              onDirtyChange={onDirtyChange}
              onWizard={() => setWizard({ bot: null })}
              onOpenPayments={openPayments}
            />
          </>
        )}

        {sel.kind === "edit" && selectedBot && data && (
          <>
            <div style={detailHead}>
              <h2 style={detailTitle}>{selectedBot.name}</h2>
              {selectedBot.isDefault && (
                <span style={badge("#3f5b6b")} title="Contesta en todo lo que no tiene un agente propio. Para cambiarlo, elige «Agente principal» en otro agente, en «Dónde contesta».">
                  Principal
                </span>
              )}
              <div style={{ flex: 1 }} />
              <button
                onClick={() =>
                  setTesting({ id: selectedBot.id, name: selectedBot.name })
                }
                style={softBtn}
                data-tour="agents-try"
              >
                <NavIcon name="flask" size={15} />
                Probar conversación
              </button>
              <button
                onClick={() => {
                  // La medición usa lo guardado: con cambios a medias mediría otra cosa que lo que se ve.
                  if (dirtyRef.current) return void toast.info("Guarda los cambios antes de mejorar: la medición usa las instrucciones guardadas.");
                  setImproving({ id: selectedBot.id, name: selectedBot.name });
                }}
                style={softBtn}
                title="Medir cómo atiende con casos de prueba, proponer cambios y comparar"
                data-improve-open
              >
                <NavIcon name="chart" size={15} />
                Mejorar
              </button>
            </div>
            <BotEditor
              key={`${selectedBot.id}:${promptRev}`}
              bot={selectedBot}
              availableTools={data.availableTools}
              targets={data.targets}
              principalName={bots.find((b) => b.isDefault)?.name ?? null}
              onSaved={() => queryClient.invalidateQueries({ queryKey: ["bots"] })}
              onCancel={() => setSel({ kind: "none" })}
              onDirtyChange={onDirtyChange}
              onWizard={() => setWizard({ bot: selectedBot })}
              onOpenPayments={openPayments}
              initialTab={sel.kind === "edit" ? sel.tab : undefined}
              onDeleted={() => {
                void confirmDialog({
                  message: `¿Eliminar el agente "${selectedBot.name}"?`,
                  danger: true,
                }).then((ok) => ok && remove.mutate(selectedBot.id));
              }}
            />
          </>
        )}
      </section>

      {wizard && data && (
        <AgentSetupWizard
          bot={wizard.bot}
          availableTools={data.availableTools}
          onClose={() => setWizard(null)}
          onDone={(b, action) => {
            setWizard(null);
            dirtyRef.current = false;
            setSel({ kind: "edit", id: b.id });
            if (action === "test") setTesting({ id: b.id, name: b.name });
          }}
        />
      )}

      {testing && (
        <AgentPlayground
          botId={testing.id}
          botName={testing.name}
          promptChars={(testing.id ? bots.find((b) => b.id === testing.id) : bots.find((b) => b.isDefault))?.systemPrompt.length}
          onClose={() => setTesting(null)}
        />
      )}

      {improving && (
        <AgentImprove
          botId={improving.id}
          botName={improving.name}
          promptChars={bots.find((b) => b.id === improving.id)?.systemPrompt.length}
          onClose={() => setImproving(null)}
          onPromptChanged={() => {
            // Con las instrucciones nuevas ya cargadas, el editor se monta de nuevo: si no, guardaría las viejas encima.
            dirtyRef.current = false;
            void queryClient.invalidateQueries({ queryKey: ["bots"] }).then(() => setPromptRev((n) => n + 1));
          }}
        />
      )}
    </div>
    </>
  );
}

/**
 * La revisión de chats, debajo de los agentes: cuántas conversaciones hay para
 * mirar. Solo la ve quien puede usarla (administradores): si la API dice que
 * no, no aparece.
 */
function ReviewsCard({ active, onClick }: { active: boolean; onClick: () => void }) {
  const { data, isError } = useQuery({ queryKey: ["chat-reviews", "open"], queryFn: () => fetchChatReviews("open"), retry: false });
  if (isError) return null;
  return (
    <button onClick={onClick} style={{ ...card(active), marginTop: 14 }} data-chat-review-card>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <NavIcon name="sparkles" size={14} />
        <strong style={{ fontSize: 14, flex: 1 }}>Revisión de chats</strong>
        {!!data?.open && (
          <span style={badge("rgb(var(--red-rgb) / 0.28)")} data-chat-review-count>
            {data.open} para mirar
          </span>
        )}
      </div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
        {data?.enabled ? "Revisa cada día lo que atendió la IA" : "La IA revisa lo que atendió tu agente"}
      </div>
    </button>
  );
}

/** Lo que saben los agentes: solo para quien puede ver el conocimiento. */
function KnowledgeCard({ active, onClick }: { active: boolean; onClick: () => void }) {
  const { data: me } = useQuery({ queryKey: ["me"], queryFn: fetchMe, staleTime: 60_000 });
  const allowed = !!me && (me.role === "ADMIN" || !!me.permissions?.sections?.knowledge);
  const { data: docs } = useQuery({ queryKey: ["knowledge"], queryFn: fetchKnowledge, enabled: allowed });
  if (!allowed) return null;
  return (
    <button onClick={onClick} style={{ ...card(active), marginTop: 8 }} data-knowledge-card>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <NavIcon name="book" size={14} />
        <strong style={{ fontSize: 14, flex: 1 }}>Lo que saben</strong>
        {docs && <span style={{ fontSize: 12, color: "var(--muted)" }}>{docs.length === 1 ? "1 documento" : `${docs.length} documentos`}</span>}
      </div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>Precios, envíos, tu web: lo que consultan antes de responder</div>
    </button>
  );
}

/**
 * Cómo te pagan: las cuentas y números que los agentes envían cuando el
 * cliente quiere pagar (antes, Ajustes › Métodos de pago). Solo administradores.
 */
function PaymentsCard({ active, onClick }: { active: boolean; onClick: () => void }) {
  const { data: methods } = useQuery({ queryKey: ["payment-methods"], queryFn: fetchPaymentMethods });
  return (
    <button onClick={onClick} style={{ ...card(active), marginTop: 8 }} data-payments-card>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <NavIcon name="card" size={14} />
        <strong style={{ fontSize: 14, flex: 1 }}>Cómo te pagan</strong>
        {methods && (
          <span style={{ fontSize: 12, color: "var(--muted)" }} data-payments-count>
            {paymentsCount(methods)}
          </span>
        )}
      </div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>Tus cuentas y números: lo que envían cuando el cliente quiere pagar</div>
    </button>
  );
}

/** Cuántos se envían de verdad: los pausados no cuentan. */
function paymentsCount(methods: PaymentMethodDto[]): string {
  const active = methods.filter((m) => m.isActive).length;
  if (methods.length === 0) return "Sin métodos";
  if (active === 0) return "En pausa";
  if (active < methods.length) return `${active} de ${methods.length} activos`;
  return active === 1 ? "1 método" : `${active} métodos`;
}

function BotCard({
  bot,
  targets,
  active,
  onClick,
}: {
  bot: BotDto;
  /** Los sitios de la empresa: para decir dónde contesta este agente. */
  targets: BotTargets | undefined;
  active: boolean;
  onClick: () => void;
}) {
  // Lo que tiene marcado. El principal cubre además lo que no tiene agente (lo dice su etiqueta).
  const own = targets ? ownSummary(bot.attends, targets) : [];
  return (
    <button onClick={onClick} style={card(active)} data-agent-card={bot.id}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={dot(bot.isActive ? "var(--accent)" : "var(--muted)")} />
        <strong style={{ fontSize: 14 }}>{bot.name}</strong>
      </div>
      <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
        {!bot.isActive
          ? "Pausado: no responde"
          : bot.autopilotByDefault
            ? "Responde solo"
            : "Te sugiere respuestas"}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
        {/* Dónde contesta de verdad: lo marcado; el principal, además, lo que no tiene agente propio. */}
        {own.map((text) => (
          <span key={text} style={badge("rgba(11, 108, 216, 0.32)")} data-agent-card-attends>
            {text}
          </span>
        ))}
        {own.length === 0 && !bot.isDefault && (
          <span style={badge("var(--surface-3)")} title="No tiene ningún canal ni embudo: solo responde en «Probar conversación»" data-agent-card-attends="none">
            Sin canal
          </span>
        )}
        {bot.isDefault && (
          <span style={badge("#3f5b6b")} title="Contesta en todo lo que no tiene un agente propio" data-agent-card-attends="principal">
            Principal
          </span>
        )}
        {bot.welcomeEnabled && <span style={badge("#3f5b6b")}>Saluda</span>}
        {bot.businessHoursEnabled && <span style={badge("#3f5b6b")}>Con horario</span>}
        {bot.keywordTriggers.length > 0 && (
          <span style={badge("#3f5b6b")}>
            {bot.keywordTriggers.length} {bot.keywordTriggers.length > 1 ? "palabras clave" : "palabra clave"}
          </span>
        )}
      </div>
    </button>
  );
}

const wrap: React.CSSProperties = {
  display: "flex",
  gap: 18,
  padding: 20,
  maxWidth: 1100,
  margin: "0 auto",
  alignItems: "flex-start",
};

const listCol: React.CSSProperties = {
  width: 300,
  flexShrink: 0,
  display: "flex",
  flexDirection: "column",
  gap: 12,
  position: "sticky",
  top: 20,
};

const detailCol: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
};

const listHeader: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
};

const detailHead: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  marginBottom: 14,
};

const detailTitle: React.CSSProperties = { margin: 0, fontSize: 20 };

const empty: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 12,
  textAlign: "center",
  padding: "80px 24px",
  border: "1px dashed var(--border)",
  borderRadius: "var(--r-lg)",
};

const muted: React.CSSProperties = { color: "var(--muted)", fontSize: 14 };

function card(active: boolean): React.CSSProperties {
  return {
    textAlign: "left",
    padding: 12,
    borderRadius: "var(--r-md)",
    border: `1px solid ${active ? "var(--accent-edge)" : "var(--border)"}`,
    background: active ? "var(--accent-soft)" : "var(--panel)",
    cursor: "pointer",
    color: "var(--text)",
  };
}

function dot(color: string): React.CSSProperties {
  return { width: 9, height: 9, borderRadius: "50%", background: color, flexShrink: 0 };
}

function badge(bg: string): React.CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    fontSize: 11,
    padding: "2px 8px",
    borderRadius: 999,
    background: bg,
    color: readableInk(bg),
  };
}

/** Lo que hay este mes con la IA de Driony: el cupo del plan más los tokens extra. */
function quotaTotal(i: { limit: number; extraUsed: number; extraRemaining: number }): number {
  return i.limit + i.extraUsed + i.extraRemaining;
}
