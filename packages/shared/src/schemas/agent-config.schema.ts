import { z } from "zod";
import { flowRuleSchema, ruleMatchModes } from "./condition.schema.js";

export const effortValues = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof effortValues)[number];

// Reglas de escalado configurables.
export const escalationRulesSchema = z.object({
  minConfidence: z.number().min(0).max(1).optional(),
  escalateOnNegativeSentiment: z.boolean().optional(),
  keywords: z.array(z.string()).optional(),
  /** Lo que recibe el cliente cuando la IA le pasa el chat a una persona (vacío = nada). */
  handoffMessage: z.string().max(1000).optional(),
  /** Pasar el chat siempre que el cliente envíe una imagen o un documento (comprobantes, recetas…). */
  onMedia: z.boolean().optional(),
});

/** Motivo fijo de la regla «imagen o documento»: el autopilot lo reconoce para enviar la respuesta de la IA. */
export const HANDOFF_REASON_MEDIA = "El cliente envió una imagen o documento: lo revisa una persona.";

/** Motivo fijo cuando la empresa no tiene clave de IA: el agente no responde y el chat pasa al equipo. */
// IA incluida en el plan: llegó al cupo de conversaciones (el agente termina
// las que ya atendía) o al tope de gasto (se apaga del todo hasta el mes que viene).
export const HANDOFF_REASON_AI_INCLUDED_FULL = "Se gastaron los tokens de IA incluidos en tu plan este mes: el agente termina las conversaciones que ya atendía y los chats nuevos pasan a tu equipo. Para que atienda también los nuevos, suma tokens extra en Ajustes › Plan, conecta tu clave de IA en Ajustes › Inteligencia Artificial o cambia de plan.";
export const HANDOFF_REASON_AI_INCLUDED_EXHAUSTED = "Se alcanzó el límite de uso de la IA incluida en tu plan este mes. Para que el agente siga respondiendo, suma tokens extra en Ajustes › Plan, conecta tu clave de IA en Ajustes › Inteligencia Artificial o cambia de plan.";
export const HANDOFF_REASON_NO_AI_KEY = "Falta la clave de IA de tu empresa: ponla en Ajustes › Inteligencia Artificial para que el agente responda.";

/** Aviso por defecto al pasar el chat: que el cliente no se quede en silencio. */
export const DEFAULT_HANDOFF_MESSAGE = "Un momento, por favor: te paso con una persona del equipo para ayudarte con esto.";
export type EscalationRules = z.infer<typeof escalationRulesSchema>;

// Herramienta disponible (para los checkboxes del panel).
// `isAction` distingue las que ESCRIBEN en el CRM (etiquetar, mover de etapa…)
// de las de solo lectura: las de escritura pasan por aprobación en copilot.
export const agentToolInfoSchema = z.object({
  name: z.string(),
  label: z.string(),
  description: z.string(),
  isAction: z.boolean(),
  // Aviso cuando la acción no puede usarse todavía (p. ej. no hay etiquetas).
  unavailableReason: z.string().nullable(),
});
export type AgentToolInfo = z.infer<typeof agentToolInfoSchema>;

// ── Automatización ───────────────────────────────────────────

// Horario de atención (por día de la semana, formato "HH:MM").
export const weekday = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof weekday)[number];

export const businessHoursSchema = z.object({
  timezone: z.string().default("America/Lima"),
  // Para cada día: rango activo, o null si cerrado.
  days: z.record(
    z.enum(weekday),
    z.object({ from: z.string(), to: z.string() }).nullable(),
  ),
  outOfHoursMessage: z.string().max(1000).optional(),
});
export type BusinessHours = z.infer<typeof businessHoursSchema>;

// Disparador por palabra clave.
export const keywordActions = ["reply", "handoff", "set_off"] as const;
export type KeywordAction = (typeof keywordActions)[number];

/**
 * Versión de una respuesta fija para quien cumpla unas condiciones (país por
 * el prefijo del teléfono, etiqueta, etapa, fuente, número…). Se evalúan en
 * orden y gana la primera; si ninguna, el texto general.
 */
export const keywordVariantSchema = z.object({
  rules: z.array(flowRuleSchema).min(1).max(10),
  match: z.enum(ruleMatchModes).default("all"),
  value: z.string().max(2000),
});
export type KeywordVariant = z.infer<typeof keywordVariantSchema>;

export const keywordTriggerSchema = z.object({
  keywords: z.array(z.string().min(1)).min(1),
  action: z.enum(keywordActions),
  // Texto a responder (action="reply") o motivo del handoff.
  value: z.string().max(2000).optional(),
  // action="reply": versiones con condiciones; quien no cumpla ninguna recibe `value`.
  variants: z.array(keywordVariantSchema).max(40).optional(),
});
export type KeywordTrigger = z.infer<typeof keywordTriggerSchema>;

/**
 * Lo guardado puede venir del formato anterior de las versiones (`{ country,
 * value }`) o sin `rules`: se convierte a condiciones para que ni la API ni
 * el editor tengan que distinguir. Lo irreconocible se descarta.
 */
export function normalizeKeywordVariant(raw: unknown): KeywordVariant | null {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as { rules?: unknown; match?: unknown; value?: unknown; country?: unknown };
  const value = typeof v.value === "string" ? v.value : "";
  if (Array.isArray(v.rules)) {
    const rules = v.rules.filter((r) => flowRuleSchema.safeParse(r).success) as KeywordVariant["rules"];
    if (!rules.length) return null;
    return { rules, match: v.match === "any" ? "any" : "all", value };
  }
  if (typeof v.country === "string" && v.country.length === 2) {
    return { rules: [{ id: `r_country_${v.country}`, field: "country", op: "is", value: v.country }], match: "all", value };
  }
  return null;
}

export function normalizeKeywordTrigger(raw: KeywordTrigger): KeywordTrigger {
  const variants = Array.isArray(raw.variants)
    ? (raw.variants as unknown[]).map(normalizeKeywordVariant).filter((v): v is KeywordVariant => v !== null)
    : [];
  return { ...raw, variants };
}

// ── Seguimientos ─────────────────────────────────────────────

/** Qué se envía en un toque: lo redacta la IA, un texto fijo o una plantilla aprobada. */
export const followUpKinds = ["ai", "text", "template"] as const;
export type FollowUpKind = (typeof followUpKinds)[number];

/** Toques por secuencia. */
export const FOLLOW_UP_MAX_STEPS = 4;
/** Espera máxima por toque: 30 días. */
export const FOLLOW_UP_MAX_MINUTES = 30 * 24 * 60;
/** Ventana de WhatsApp en minutos: pasada, solo se puede enviar plantilla. */
export const WHATSAPP_WINDOW_MINUTES = 24 * 60;

/**
 * Cuándo sale un toque: tras un rato de silencio, o un rato antes de que se
 * cierre la ventana (el último momento para escribir texto libre: si el
 * cliente contesta, se abren otras 24 h).
 */
export const followUpTimings = ["after", "before_close"] as const;
export type FollowUpTiming = (typeof followUpTimings)[number];

/** Separación mínima entre un mensaje nuestro y el toque siguiente. */
export const FOLLOW_UP_MIN_GAP_MINUTES = 5;
/** «Antes del cierre»: como poco con este margen, para no llegar con la ventana recién cerrada. */
export const FOLLOW_UP_BEFORE_CLOSE_MIN = 15;
/** «Antes del cierre»: como mucho con esta antelación. */
export const FOLLOW_UP_BEFORE_CLOSE_MAX = WHATSAPP_WINDOW_MINUTES - 60;

/** «HH:MM», de 00:00 a 23:59. */
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "pon la hora como HH:MM");

/** Con qué reloj se mira el horario de descanso: el del cliente (por el país de su número) o el del negocio. */
export const followUpQuietClocks = ["contact", "business"] as const;
export type FollowUpQuietClock = (typeof followUpQuietClocks)[number];

/**
 * Horario de descanso de los seguimientos: en esa franja no sale ningún toque,
 * tampoco las plantillas; el que cae ahí espera a que termine. No toca cuándo
 * responde el agente (eso es su horario de atención). `from` mayor que `to`
 * cruza la medianoche: de 21:00 a 08:00.
 */
export const followUpQuietSchema = z.object({
  enabled: z.boolean().default(false),
  from: clockTime.default("21:00"),
  to: clockTime.default("08:00"),
  clock: z.enum(followUpQuietClocks).default("contact"),
  /** Zona del negocio: rige con clock=business y cuando no se reconoce el país del cliente. */
  timezone: z.string().min(1).max(60).default("America/Lima"),
});
export type FollowUpQuiet = z.infer<typeof followUpQuietSchema>;
/** Lo que trae una secuencia nueva: de 9 de la noche a 8 de la mañana, hora del cliente. */
export const DEFAULT_FOLLOW_UP_QUIET: FollowUpQuiet = { enabled: true, from: "21:00", to: "08:00", clock: "contact", timezone: "America/Lima" };
/** Lo guardado antes de existir el horario de descanso: apagado. */
export const FOLLOW_UP_QUIET_OFF: FollowUpQuiet = { ...DEFAULT_FOLLOW_UP_QUIET, enabled: false };

/** Con qué se rellena un hueco de la plantilla de un toque. */
export const followUpVarSources = ["contact_name", "product", "static"] as const;
export type FollowUpVarSource = (typeof followUpVarSources)[number];

export const followUpVarSchema = z.object({
  /** Qué hueco es: 1 para {{1}} o para la primera variable con nombre. */
  index: z.number().int().min(1).max(30),
  source: z.enum(followUpVarSources),
  /** static: el texto. product: lo que va si el cliente no consultó ningún producto. */
  value: z.string().max(200).default(""),
});
export type FollowUpVar = z.infer<typeof followUpVarSchema>;

/** Otra plantilla para el cliente que está en una etapa concreta del embudo. */
export const followUpStageTemplateSchema = z.object({
  stageId: z.string().min(1),
  templateId: z.string().nullable().default(null),
  vars: z.array(followUpVarSchema).max(30).default([]),
});
export type FollowUpStageTemplate = z.infer<typeof followUpStageTemplateSchema>;
/** Plantillas por etapa en un mismo toque. */
export const FOLLOW_UP_MAX_STAGE_TEMPLATES = 6;
/**
 * `followUpStep` de un chat en el que el agente paró el seguimiento porque el
 * cliente dijo que no quería seguir. A diferencia del cancelado desde la
 * bandeja (-1, que vuelve cuando el cliente escribe), este sigue parado aunque
 * el cliente escriba («gracias», «ok»): vuelve cuando el agente ve interés de
 * nuevo o cuando alguien del equipo lo activa a mano.
 */
export const FOLLOW_UP_STOPPED = -2;

export const followUpStepSchema = z.object({
  /** Lo guardado antes de existir «antes del cierre» no trae este campo: cuenta como «after». */
  timing: z.enum(followUpTimings).default("after"),
  /** timing=after: minutos de silencio del cliente desde el mensaje anterior (el nuestro o el toque previo). */
  afterMinutes: z.number().int().min(FOLLOW_UP_MIN_GAP_MINUTES).max(FOLLOW_UP_MAX_MINUTES),
  /** timing=before_close: minutos antes de que se cierre la ventana. */
  beforeCloseMinutes: z.number().int().min(FOLLOW_UP_BEFORE_CLOSE_MIN).max(FOLLOW_UP_BEFORE_CLOSE_MAX).default(60),
  kind: z.enum(followUpKinds),
  /** kind=text: el mensaje. kind=ai: qué debe conseguir (opcional). */
  text: z.string().max(2000).default(""),
  /** kind=template: plantilla aprobada por Meta. */
  templateId: z.string().nullable().default(null),
  /** kind=template: con qué se rellena cada hueco. Sin esto, el primero lleva el nombre del contacto. */
  vars: z.array(followUpVarSchema).max(30).default([]),
  /** kind=template: otra plantilla para quien esté en una etapa concreta del embudo; los demás reciben `templateId`. */
  byStage: z.array(followUpStageTemplateSchema).max(FOLLOW_UP_MAX_STAGE_TEMPLATES).default([]),
});
export type FollowUpStep = z.infer<typeof followUpStepSchema>;

/**
 * Con qué se rellena cada hueco de una plantilla de `count` variables: lo
 * configurado y, si no se eligió nada para el primero, el nombre del contacto
 * (así salían antes de poder elegirlo). null en el hueco que queda sin valor:
 * con uno así, Meta rechaza el envío.
 */
export function followUpTemplateVars(count: number, vars: FollowUpVar[]): (FollowUpVar | null)[] {
  return Array.from(
    { length: count },
    (_, i) => vars.find((v) => v.index === i + 1) ?? (i === 0 ? { index: 1, source: "contact_name" as const, value: "" } : null),
  );
}

/** La plantilla, con sus huecos, que le toca a un cliente según la etapa del embudo en que está. */
export function followUpTemplateFor(
  step: Pick<FollowUpStep, "templateId" | "vars" | "byStage">,
  stageId: string | null,
): { templateId: string | null; vars: FollowUpVar[] } {
  const hit = stageId ? step.byStage.find((s) => s.stageId === stageId) : undefined;
  return hit ? { templateId: hit.templateId, vars: hit.vars } : { templateId: step.templateId, vars: step.vars };
}

/** Dónde cae un toque contando desde el último mensaje del cliente. */
export interface FollowUpMoment {
  /** Minutos desde el último mensaje del cliente, como poco: nuestra respuesta sale algo después que el suyo. */
  minutes: number;
  /** Cae con la ventana ya cerrada: solo cabe plantilla. */
  outside: boolean;
  /** Un «antes del cierre» que no llega a salir: los toques anteriores ya pasan de ese momento. */
  late: boolean;
}

/**
 * La secuencia puesta sobre la ventana: en qué minuto cae cada toque y si
 * queda dentro. La usan la validación y el editor, para que digan lo mismo.
 * El envío real (follow-up.rules.ts en la API) cuenta además con la hora
 * exacta de cierre y con el horario de atención.
 */
export function followUpTimeline(
  steps: Pick<FollowUpStep, "timing" | "afterMinutes" | "beforeCloseMinutes">[],
  windowMinutes: number = WHATSAPP_WINDOW_MINUTES,
): FollowUpMoment[] {
  let minutes = 0;
  return steps.map((s) => {
    if (s.timing === "before_close") {
      const at = windowMinutes - s.beforeCloseMinutes;
      const late = minutes + FOLLOW_UP_MIN_GAP_MINUTES > at;
      minutes = Math.max(minutes, at);
      return { minutes, outside: minutes >= windowMinutes, late };
    }
    minutes += s.afterMinutes;
    return { minutes, outside: minutes >= windowMinutes, late: false };
  });
}

/**
 * Secuencia de seguimientos de un agente. Se valida solo si está activada:
 * apagada se puede guardar a medias. La regla de las 24 h es de WhatsApp:
 * desde el último mensaje del cliente, pasado ese plazo solo cabe plantilla.
 */
export const followUpsSchema = z
  .object({
    enabled: z.boolean().default(false),
    steps: z.array(followUpStepSchema).max(FOLLOW_UP_MAX_STEPS).default([]),
    /** También en los chats que lleva una persona (por defecto, solo en los que atiende la IA). */
    includeHuman: z.boolean().default(false),
    /**
     * Un toque de texto o de IA que saldría con la ventana cerrada (lo normal:
     * por esperar al horario de atención) se adelanta para que salga antes del
     * cierre. Apagado en lo guardado antes de existir la opción; el editor lo
     * enciende al activar los seguimientos por primera vez.
     */
    keepInWindow: z.boolean().default(false),
    /**
     * Horario de descanso. Apagado en lo guardado antes de existir la opción;
     * el editor lo enciende al activar los seguimientos por primera vez.
     */
    quiet: followUpQuietSchema.default(FOLLOW_UP_QUIET_OFF),
    /**
     * El agente deja de hacer seguimiento en un chat cuando el cliente deja
     * claro que no quiere seguir. Encendido también en lo guardado antes de
     * existir la opción, al revés que las dos de arriba: insistirle a quien dijo
     * que no nunca fue lo que nadie configuró.
     */
    stopOnRefusal: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (!v.enabled) return;
    if (v.quiet.enabled && v.quiet.from === v.quiet.to) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["quiet", "to"],
        message: "el horario de descanso tiene que terminar a una hora distinta de la que empieza",
      });
    }
    followUpTimeline(v.steps).forEach((t, i) => {
      const s = v.steps[i]!;
      if (t.late) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["steps", i, "beforeCloseMinutes"],
          message: "cuando le toca a este toque ya queda menos que eso para el cierre de la ventana: ponlo antes en la secuencia o acorta las esperas anteriores",
        });
      }
      if (!t.late && t.outside && s.kind !== "template") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["steps", i, "kind"],
          message: "pasadas 24 h desde el último mensaje del cliente, WhatsApp solo permite plantillas: elige una plantilla para este toque",
        });
      }
      if (s.kind === "template" && !s.templateId) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps", i, "templateId"], message: "elige la plantilla" });
      }
      if (s.kind === "template") {
        const checkVars = (vars: FollowUpVar[], path: (string | number)[]) =>
          vars.forEach((x, k) => {
            if (x.source === "contact_name" || x.value.trim()) return;
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...path, k, "value"],
              message: x.source === "product" ? "pon qué va si el cliente no consultó ningún producto" : "escribe el texto de esta variable de la plantilla",
            });
          });
        checkVars(s.vars, ["steps", i, "vars"]);
        s.byStage.forEach((b, k) => {
          const path = ["steps", i, "byStage", k];
          if (!b.templateId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, "templateId"], message: "elige la plantilla de esta etapa" });
          if (s.byStage.findIndex((x) => x.stageId === b.stageId) !== k) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, "stageId"], message: "esta etapa ya tiene su plantilla en este toque" });
          }
          checkVars(b.vars, [...path, "vars"]);
        });
      }
      if (s.kind === "text" && !s.text.trim()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps", i, "text"], message: "escribe el mensaje" });
      }
    });
  });
export type FollowUps = z.infer<typeof followUpsSchema>;
/** Lo que trae un agente nuevo: apagado, y con los toques dentro de la ventana y el descanso de noche para cuando se active. */
export const DEFAULT_FOLLOW_UPS: FollowUps = { enabled: false, steps: [], includeHuman: false, keepInWindow: true, quiet: DEFAULT_FOLLOW_UP_QUIET, stopOnRefusal: true };

// Configuración del agente que devuelve la API (compat: bot por defecto).
export const agentConfigSchema = z.object({
  id: z.string(),
  name: z.string(),
  model: z.string(),
  effort: z.string(),
  systemPrompt: z.string(),
  enabledTools: z.array(z.string()),
  maxIterations: z.number(),
  escalationRules: escalationRulesSchema,
  monthlyTokenBudget: z.number(),
  availableTools: z.array(agentToolInfoSchema),
});
export type AgentConfigDto = z.infer<typeof agentConfigSchema>;

// Entrada para actualizar (todo opcional).
export const updateAgentConfigSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  model: z.string().min(1).optional(),
  effort: z.enum(effortValues).optional(),
  systemPrompt: z.string().min(1).max(100_000).optional(),
  enabledTools: z.array(z.string()).optional(),
  maxIterations: z.number().int().min(1).max(20).optional(),
  escalationRules: escalationRulesSchema.optional(),
  monthlyTokenBudget: z.number().int().min(0).optional(),
});
export type UpdateAgentConfigInput = z.infer<typeof updateAgentConfigSchema>;

// ── Bots (CRUD completo, multi-bot) ──────────────────────────

// Canal de WhatsApp al que se puede asignar un bot (resumen).
export const botChannelRefSchema = z.object({
  id: z.string(),
  label: z.string().nullable(),
  displayPhoneNumber: z.string().nullable(),
});
export type BotChannelRef = z.infer<typeof botChannelRefSchema>;

// ── Dónde contesta un agente ─────────────────────────────────
// Cada sitio guarda su agente: el número de WhatsApp, la página (Messenger e
// Instagram, cada uno el suyo), la cuenta de TikTok y el embudo. Quién
// contesta un chat: 1) el agente del embudo donde está la oportunidad abierta
// del cliente; 2) si no, el del canal por el que escribe; 3) si no, el principal.
export const BOT_TARGET_KINDS = ["whatsapp", "messenger", "instagram", "tiktok", "pipelines"] as const;
export type BotTargetKind = (typeof BOT_TARGET_KINDS)[number];

/** Un sitio donde puede contestar un agente, con el agente que tiene hoy. */
export const botTargetSchema = z.object({
  id: z.string(),
  name: z.string(),
  bot: z.object({ id: z.string(), name: z.string() }).nullable(),
});
export type BotTarget = z.infer<typeof botTargetSchema>;

/** Los sitios en uso de la empresa, por tipo. */
export const botTargetsSchema = z.object({
  whatsapp: z.array(botTargetSchema),
  messenger: z.array(botTargetSchema),
  instagram: z.array(botTargetSchema),
  tiktok: z.array(botTargetSchema),
  pipelines: z.array(botTargetSchema),
});
export type BotTargets = z.infer<typeof botTargetsSchema>;

const targetIds = z.array(z.string().min(1).max(64)).max(200);
/** Lo que un agente tiene asignado: los ids de cada tipo. */
export const botAttendsSchema = z.object({
  whatsapp: targetIds,
  messenger: targetIds,
  instagram: targetIds,
  tiktok: targetIds,
  pipelines: targetIds,
});
export type BotAttends = z.infer<typeof botAttendsSchema>;
export const EMPTY_BOT_ATTENDS: BotAttends = { whatsapp: [], messenger: [], instagram: [], tiktok: [], pipelines: [] };

// Bot completo que devuelve la API.
export const botSchema = z.object({
  id: z.string(),
  name: z.string(),
  model: z.string(),
  effort: z.string(),
  systemPrompt: z.string(),
  enabledTools: z.array(z.string()),
  maxIterations: z.number(),
  escalationRules: escalationRulesSchema,
  monthlyTokenBudget: z.number(),
  // Tokens consumidos en el mes en curso: da sentido al presupuesto, que si
  // no es un número a ciegas.
  tokensThisMonth: z.number(),
  isDefault: z.boolean(),
  isActive: z.boolean(),
  /** Dónde contesta por tener el sitio asignado (el principal, además, en todo lo que no tiene agente). */
  attends: botAttendsSchema,
  // Automatización
  autopilotByDefault: z.boolean(),
  /** Segundos de espera desde el último mensaje del cliente antes de responder (0 = al instante). */
  replyDelaySec: z.number().int().min(0).max(60),
  splitReplies: z.boolean().default(false),
  welcomeEnabled: z.boolean(),
  welcomeMessage: z.string().nullable(),
  businessHoursEnabled: z.boolean(),
  businessHours: businessHoursSchema.nullable(),
  keywordTriggers: z.array(keywordTriggerSchema),
  followUps: followUpsSchema,
  createdAt: z.string(),
});
export type BotDto = z.infer<typeof botSchema>;

// Respuesta de lista: bots + catálogo de tools + canales disponibles.
export const botsResponseSchema = z.object({
  bots: z.array(botSchema),
  availableTools: z.array(agentToolInfoSchema),
  channels: z.array(botChannelRefSchema),
  /** Todos los sitios donde se puede poner un agente, con el que tienen hoy. */
  targets: botTargetsSchema,
});
export type BotsResponse = z.infer<typeof botsResponseSchema>;

// Campos comunes editables de un bot.
const botFields = {
  name: z.string().min(1).max(120),
  model: z.string().min(1),
  effort: z.enum(effortValues),
  systemPrompt: z.string().min(1).max(100_000),
  enabledTools: z.array(z.string()),
  maxIterations: z.number().int().min(1).max(20),
  escalationRules: escalationRulesSchema,
  monthlyTokenBudget: z.number().int().min(0),
  isActive: z.boolean(),
  /**
   * Dónde contesta. De cada tipo que llega, la lista es completa: lo que trae
   * se le asigna (quitándoselo a quien lo tuviera) y lo suyo que ya no viene
   * se suelta. Un tipo que no llega no se toca.
   */
  attends: botAttendsSchema.partial(),
  /**
   * `true`: pasa a ser el agente principal, el que contesta en todo lo que no
   * tiene un agente propio («Agente principal» en «Dónde contesta»); el
   * anterior deja de serlo. `false` no le quita el puesto al principal: para
   * eso se elige otro.
   */
  isDefault: z.boolean(),
  autopilotByDefault: z.boolean(),
  /** Segundos de espera desde el último mensaje del cliente antes de responder (0 = al instante). */
  replyDelaySec: z.number().int().min(0).max(60),
  splitReplies: z.boolean().default(false),
  welcomeEnabled: z.boolean(),
  welcomeMessage: z.string().max(2000).nullable(),
  businessHoursEnabled: z.boolean(),
  businessHours: businessHoursSchema.nullable(),
  keywordTriggers: z.array(keywordTriggerSchema),
  followUps: followUpsSchema,
};

// Crear: todo con defaults sensatos para lo opcional.
export const createBotSchema = z.object({
  name: botFields.name,
  model: botFields.model.default("claude-opus-4-8"),
  effort: botFields.effort.default("medium"),
  systemPrompt: botFields.systemPrompt,
  enabledTools: botFields.enabledTools.default([]),
  maxIterations: botFields.maxIterations.default(6),
  escalationRules: botFields.escalationRules.default({}),
  monthlyTokenBudget: botFields.monthlyTokenBudget.default(0),
  isActive: botFields.isActive.default(true),
  attends: botFields.attends.optional(),
  isDefault: botFields.isDefault.optional(),
  autopilotByDefault: botFields.autopilotByDefault.default(false),
  replyDelaySec: botFields.replyDelaySec.default(4),
  splitReplies: botFields.splitReplies.default(true),
  welcomeEnabled: botFields.welcomeEnabled.default(false),
  welcomeMessage: botFields.welcomeMessage.default(null),
  businessHoursEnabled: botFields.businessHoursEnabled.default(false),
  businessHours: botFields.businessHours.default(null),
  keywordTriggers: botFields.keywordTriggers.default([]),
  followUps: botFields.followUps.default(DEFAULT_FOLLOW_UPS),
});
export type CreateBotInput = z.infer<typeof createBotSchema>;

// Actualizar: todo opcional.
export const updateBotSchema = z.object({
  name: botFields.name.optional(),
  model: botFields.model.optional(),
  effort: botFields.effort.optional(),
  systemPrompt: botFields.systemPrompt.optional(),
  enabledTools: botFields.enabledTools.optional(),
  maxIterations: botFields.maxIterations.optional(),
  escalationRules: botFields.escalationRules.optional(),
  monthlyTokenBudget: botFields.monthlyTokenBudget.optional(),
  isActive: botFields.isActive.optional(),
  attends: botFields.attends.optional(),
  isDefault: botFields.isDefault.optional(),
  autopilotByDefault: botFields.autopilotByDefault.optional(),
  replyDelaySec: botFields.replyDelaySec.optional(),
  splitReplies: botFields.splitReplies.optional(),
  welcomeEnabled: botFields.welcomeEnabled.optional(),
  welcomeMessage: botFields.welcomeMessage.optional(),
  businessHoursEnabled: botFields.businessHoursEnabled.optional(),
  businessHours: botFields.businessHours.optional(),
  keywordTriggers: botFields.keywordTriggers.optional(),
  followUps: botFields.followUps.optional(),
});
export type UpdateBotInput = z.infer<typeof updateBotSchema>;

/**
 * El próximo seguimiento automático de un chat, como lo ve el equipo antes de
 * que salga: qué toque es, cuándo, y qué va a decir. Un texto fijo o una
 * plantilla se enseñan tal cual; lo que redacta la IA aún no existe (se enseña
 * su objetivo y se puede pedir un borrador).
 */
export const followUpPreviewSchema = z.object({
  /** Qué toque es (desde 1) y cuántos tiene el agente. */
  step: z.number(),
  total: z.number(),
  dueAt: z.string(),
  kind: z.enum(followUpKinds),
  /** El mensaje exacto (texto fijo, o la plantilla con sus huecos ya rellenos); null si lo redacta la IA. */
  message: z.string().nullable(),
  /** kind=ai: lo que debe conseguir, si se configuró. */
  goal: z.string().nullable(),
  templateName: z.string().nullable(),
  /** Por qué no va a poder salir, si ya se sabe. */
  blocked: z.string().nullable(),
});
export type FollowUpPreview = z.infer<typeof followUpPreviewSchema>;
