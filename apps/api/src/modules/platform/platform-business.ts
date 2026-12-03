import {
  AGENT_GOALS,
  AGENT_TONES,
  BUSINESS_TYPES,
  BUSINESS_TYPE_KEYS,
  hoursLabel,
  setupHoursSchema,
  type PlatformBusiness,
  type PlatformBusinessDetail,
} from "@crm/shared";

/**
 * Lo que contó cada empresa en el asistente de bienvenida, leído para la
 * consola. No se pasa por businessSetupSchema: ese esquema cambia con el
 * asistente y un perfil viejo dejaría de verse. Aquí se toma campo a campo lo
 * que sirva y se ignora el resto.
 */

type Raw = Record<string, unknown>;

const asObject = (v: unknown): Raw | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : null);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const oneOf = <T extends string>(v: unknown, keys: readonly T[]): T | null =>
  typeof v === "string" && (keys as readonly string[]).includes(v) ? (v as T) : null;

/** Rubro, objetivo, ciudad y qué vende. null si no hay perfil guardado. */
export function readBusiness(raw: unknown): PlatformBusiness | null {
  const b = asObject(raw);
  if (!b || typeof b.businessType !== "string") return null;
  return {
    type: oneOf(b.businessType, BUSINESS_TYPE_KEYS) ?? "otro",
    goal: oneOf(b.goal, AGENT_GOALS),
    city: text(b.city, 120),
    description: text(b.description, 1200),
  };
}

/** Todo el perfil, para la ficha. `builtAt`: cuándo se armó la IA con él. */
export function readBusinessDetail(raw: unknown, builtAt: Date | null): PlatformBusinessDetail | null {
  const base = readBusiness(raw);
  const b = asObject(raw);
  if (!base || !b) return null;

  // Las respuestas van por clave de pregunta: se ponen en el orden del rubro y
  // con la pregunta en palabras; una clave que ya no existe sale tal cual.
  const faq = BUSINESS_TYPES[base.type as keyof typeof BUSINESS_TYPES]?.faq ?? [];
  const order = (key: string) => {
    const i = faq.findIndex((f) => f.key === key);
    return i === -1 ? faq.length : i;
  };
  const answers = Object.entries(asObject(b.answers) ?? {})
    .map(([key, v]) => ({ key, answer: text(v, 1500) }))
    .filter((a) => a.answer)
    .sort((x, y) => order(x.key) - order(y.key))
    .map((a) => ({ question: faq.find((f) => f.key === a.key)?.question ?? a.key, answer: a.answer }));

  // En el asistente, null es «responde a toda hora»; si falta o no se entiende, no lo dijo.
  const hours = setupHoursSchema.safeParse(b.hours);
  const hoursText = b.hours === null ? "a toda hora" : hours.success ? hoursLabel(hours.data) : null;

  return {
    ...base,
    tone: oneOf(b.tone, AGENT_TONES),
    website: text(b.website, 300),
    agentName: text(b.agentName, 60),
    autopilot: typeof b.autopilot === "boolean" ? b.autopilot : null,
    hours: hoursText,
    timezone: text(b.timezone, 60) || null,
    answers,
    extra: text(b.extra, 2000),
    builtAt: builtAt?.toISOString() ?? null,
  };
}
