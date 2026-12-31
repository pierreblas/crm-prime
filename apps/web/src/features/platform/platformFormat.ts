import { formatCents,
  AGENT_GOAL_INFO,
  AGENT_TONE_INFO,
  AI_TOKENS_PER_CONVERSATION,
  BUSINESS_TYPES,
  countryFromPhone,
  dialCodeOf,
  formatTokens,
  includedAiCapUsd,
  ASSIGNABLE_PLAN_KEYS,
  planFor,
  type OnboardingStep,
  type OnboardingStepKey,
  type PlatformAuditEntry,
  type PlatformOrg,
  type PlatformPaymentDto,
} from "@crm/shared";

export const money = (n: number) => `USD ${n.toFixed(2)}`;
export const date = (iso: string) => new Date(iso).toLocaleDateString("es", { day: "numeric", month: "short" });
export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString("es", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// ── El WhatsApp que dejó quien dio de alta la empresa ──
/** «+51 987 654 321»: el código de país y el resto de tres en tres, para leerlo de un vistazo. */
export function prettyPhone(e164: string): string {
  const digits = e164.replace(/\D/g, "");
  const country = countryFromPhone(e164);
  const dial = country ? (dialCodeOf(country.code) ?? "") : "";
  const rest = dial && digits.startsWith(dial) ? digits.slice(dial.length) : digits;
  const groups = rest.match(/\d{1,3}/g) ?? [];
  // Sin una cifra suelta al final: «987 654 3210», no «987 654 321 0».
  if (groups.length > 1 && groups[groups.length - 1]!.length === 1) groups.splice(-2, 2, groups.slice(-2).join(""));
  return `+${dial ? `${dial} ` : ""}${groups.join(" ")}`;
}
/** Abre un chat de WhatsApp con ese número. */
export const waLink = (e164: string) => `https://wa.me/${e164.replace(/\D/g, "")}`;

// ── Primeros pasos: en cuál se quedó ──
/** Los pasos, dichos desde quien mira a la empresa (no desde ella). */
export const STEP_LABEL: Record<OnboardingStepKey, string> = {
  whatsapp: "Conectar su número de WhatsApp",
  ai: "Tener la IA activa",
  agent: "Personalizar su agente",
  products: "Cargar su catálogo",
  knowledge: "Subir lo que el agente debe saber",
  try_agent: "Probar el agente en el simulador",
  first_chat: "Recibir la primera conversación",
  team: "Invitar a su equipo",
};
const STEP_UNIT: Partial<Record<OnboardingStepKey, [string, string]>> = {
  whatsapp: ["número", "números"],
  products: ["producto", "productos"],
  knowledge: ["documento", "documentos"],
  first_chat: ["conversación", "conversaciones"],
  team: ["persona", "personas"],
};
/** Lo que va al lado de cada paso: «12 productos» si está hecho, o que falta o lo omitió. */
export function stepNote(s: OnboardingStep): string {
  if (s.status === "pending") return "pendiente";
  if (s.status === "skipped") return "lo omitió";
  const unit = STEP_UNIT[s.key];
  return unit && s.count ? `${s.count.toLocaleString("es")} ${s.count === 1 ? unit[0] : unit[1]}` : "hecho";
}

// ── Mercado: lo que contó cada empresa en el asistente de bienvenida ──
export const businessLabel = (type: string) => BUSINESS_TYPES[type as keyof typeof BUSINESS_TYPES]?.label ?? type;
export const goalLabel = (goal: string | null) => (goal ? (AGENT_GOAL_INFO[goal as keyof typeof AGENT_GOAL_INFO]?.title ?? goal) : "");
export const toneLabel = (tone: string | null) => (tone ? (AGENT_TONE_INFO[tone as keyof typeof AGENT_TONE_INFO]?.title ?? tone) : "");

/**
 * La ciudad se escribe a mano: «Lima», «lima», «Lima, Perú» y «Lima  » son la
 * misma. Se agrupa sin mayúsculas, tildes ni lo que va tras la coma.
 */
export function cityKey(city: string): string {
  return city
    .split(",")[0]
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Una web escrita a mano («tutienda.com») como enlace; solo http(s). */
export const websiteHref = (w: string) => (/^https?:\/\//i.test(w) ? w : `https://${w}`);

export function relative(iso: string | null): string {
  if (!iso) return "nunca";
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 60) return `hace ${Math.max(1, mins)} min`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `hace ${hours} h`;
  const days = Math.round(hours / 24);
  if (days < 60) return `hace ${days} d`;
  return date(iso);
}

/** La prueba del alta mientras corre («prueba · 12 d»); terminada no se marca. */
export function trialTag(org: Pick<PlatformOrg, "inTrial" | "trialEndsAt">): { kind: "active" | "ending" | "none"; label: string } {
  if (!org.trialEndsAt) return { kind: "none", label: "" };
  const days = Math.ceil((new Date(org.trialEndsAt).getTime() - Date.now()) / 86_400_000);
  if (org.inTrial) return { kind: days <= 3 ? "ending" : "active", label: days <= 1 ? "prueba · último día" : `prueba · ${days} d` };
  return { kind: "none", label: "" };
}

/** Estado del vencimiento del plan: vencido, a punto, lejos, o sin fecha. */
export function expiry(org: Pick<PlatformOrg, "planExpiresAt">): { kind: "none" | "expired" | "soon" | "ok"; label: string; days: number } {
  if (!org.planExpiresAt) return { kind: "none", label: "—", days: Infinity };
  const days = Math.ceil((new Date(org.planExpiresAt).getTime() - Date.now()) / 86_400_000);
  if (days < 0) return { kind: "expired", label: `venció ${date(org.planExpiresAt)}`, days };
  if (days <= 7) return { kind: "soon", label: days === 0 ? "vence hoy" : `en ${days} d`, days };
  return { kind: "ok", label: date(org.planExpiresAt), days };
}

/**
 * Un importe escrito en dólares («5», «7,50», «7.5») en centavos enteros, o
 * null si no es un importe: vacío, con letras o signo, o con más de dos
 * decimales. Sin coma flotante: «19.99» son 1999 justos.
 */
export function amountToCents(text: string): number | null {
  const m = /^(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/** Centavos como los escribiría el operador: 500 → «5», 750 → «7,50». */
export function centsToAmount(cents: number): string {
  const rest = cents % 100;
  return `${Math.trunc(cents / 100)}${rest ? `,${String(rest).padStart(2, "0")}` : ""}`;
}

/** La fecha ISO como valor de un <input type="date"> (en local). */
export function toDateInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Un día elegido en el input → fin de ese día, en ISO. */
export function fromDateInput(v: string): string | null {
  if (!v) return null;
  const d = new Date(`${v}T23:59:59`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ── Consola › Pagos ──
export const PAY_STATUS: Record<string, string> = { pending: "por confirmar", paid: "pagado", failed: "falló", canceled: "anulado", expired: "sin terminar" };
export const PAY_REASON: Record<string, string> = { first: "Alta", renewal: "Renovación", upgrade: "Cambio de plan", pack: "Tokens extra" };

/** Con qué se pagó: lo que dijo la pasarela, o cómo se cobró si no dijo nada. */
export function payMedia(p: Pick<PlatformPaymentDto, "method" | "mediaLabel">): string {
  if (p.method === "credit") return "Pagado con saldo";
  return p.mediaLabel ?? (p.method === "auto" ? "Tarjeta guardada" : "");
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** El mes de una fecha como «2026-12», en la hora del operador. */
export function currentMonth(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
}

function parseMonth(value: string): { year: number; month: number } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(value);
  if (!m) return null;
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? { year: Number(m[1]), month } : null;
}

/** «2026-12» → del primer día de ese mes al primero del siguiente, en la hora del operador. */
export function monthRange(value: string): { from: string; to: string } | null {
  const ym = parseMonth(value);
  if (!ym) return null;
  return { from: new Date(ym.year, ym.month - 1, 1).toISOString(), to: new Date(ym.year, ym.month, 1).toISOString() };
}

/** El mes de antes (−1) o el de después (+1). */
export function shiftMonth(value: string, delta: number): string {
  const ym = parseMonth(value);
  return ym ? currentMonth(new Date(ym.year, ym.month - 1 + delta, 1)) : value;
}

/** «diciembre de 2026». */
export function monthLabel(value: string): string {
  const ym = parseMonth(value);
  return ym ? new Date(ym.year, ym.month - 1, 1).toLocaleDateString("es", { month: "long", year: "numeric" }) : value;
}

export const PAYMENT_FILTERS = ["all", "paid", "failed", "pending", "dropped"] as const;
export type PaymentFilter = (typeof PAYMENT_FILTERS)[number];
export const PAYMENT_FILTER_LABEL: Record<PaymentFilter, string> = { all: "Todos", paid: "Pagados", failed: "Fallidos", pending: "Por confirmar", dropped: "Sin terminar" };

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** La lista de pagos por estado («sin terminar»: anulados y caducados) y por nombre de empresa. */
export function filterPayments(rows: PlatformPaymentDto[], f: { status: PaymentFilter; q: string }): PlatformPaymentDto[] {
  const q = plain(f.q);
  return rows.filter((p) => {
    const status = f.status === "all" || (f.status === "dropped" ? p.status === "canceled" || p.status === "expired" : p.status === f.status);
    return status && (!q || plain(p.org.name).includes(q));
  });
}

/** Los pagos como filas para el CSV de contabilidad: día y hora del operador, importes en la moneda con punto. */
export function paymentCsvRows(rows: PlatformPaymentDto[]): Record<string, string>[] {
  const amount = (cents: number) => (cents / 100).toFixed(2);
  return rows.map((p) => {
    const when = new Date(p.paidAt ?? p.createdAt);
    return {
      fecha: `${when.getFullYear()}-${pad2(when.getMonth() + 1)}-${pad2(when.getDate())}`,
      hora: `${pad2(when.getHours())}:${pad2(when.getMinutes())}`,
      empresa: p.org.name,
      concepto: p.description,
      tipo: PAY_REASON[p.reason] ?? p.reason,
      precio: amount(p.listCents),
      saldo_usado: amount(p.creditCents),
      cobrado: amount(p.amountCents),
      moneda: p.currency,
      estado: PAY_STATUS[p.status] ?? p.status,
      medio: payMedia(p),
      motivo: p.failureReason ?? "",
      id: p.id,
    };
  });
}

const PLAN_NAMES: Record<string, string> = Object.fromEntries(ASSIGNABLE_PLAN_KEYS.map((k) => [k, planFor(k).name]));

/** Tope en dólares de la IA incluida de una empresa: su cupo más sus tokens extra del mes y los que le quedan. */
export function orgAiCapUsd(o: Pick<PlatformOrg, "aiIncludedLimit" | "aiExtraRemaining" | "aiExtraUsedMonth">): number {
  return includedAiCapUsd((o.aiIncludedLimit ?? 0) + o.aiExtraUsedMonth + o.aiExtraRemaining);
}

/** Tokens de un apunte de paquete: los nuevos los traen; los antiguos, conversaciones. */
function packTokens(d: Record<string, unknown>): number {
  return d.tokens !== undefined ? Number(d.tokens ?? 0) : Number(d.conversations ?? 0) * AI_TOKENS_PER_CONVERSATION;
}

/** Una línea del diario, en palabras. */
export function describeAudit(e: PlatformAuditEntry): string {
  const d = e.details ?? {};
  switch (e.action) {
    case "plan_changed":
      return `Cambió el plan de ${PLAN_NAMES[String(d.from)] ?? d.from} a ${PLAN_NAMES[String(d.to)] ?? d.to}`;
    case "suspended":
      return "Suspendió la empresa";
    case "reactivated":
      return "Reactivó la empresa";
    case "expiry_changed":
      return d.to ? `Puso el vencimiento el ${date(String(d.to))}` : "Quitó el vencimiento";
    case "trial_changed":
      return d.to ? `Puso la prueba hasta el ${date(String(d.to))}` : "Quitó la prueba";
    case "notes_changed":
      return "Editó las notas internas";
    case "login_as":
      return `Entró al panel como ${d.email ?? "administrador"}`;
    case "password_reset_link":
      return `Generó un enlace para que ${d.email ?? "alguien"} elija contraseña nueva`;
    // Antes de noviembre de 2026 los paquetes eran conversaciones: se leen como tokens.
    case "ai_pack_added":
      return `Añadió ${formatTokens(packTokens(d))} de tokens extra${d.priceUsd === null || d.priceUsd === undefined ? " (regalo)" : ` (USD ${d.priceUsd})`}`;
    case "ai_pack_removed":
      return `Quitó un paquete de ${formatTokens(packTokens(d))} de tokens extra (${formatTokens(d.tokens !== undefined ? Number(d.used ?? 0) : Number(d.used ?? 0) * AI_TOKENS_PER_CONVERSATION)} gastados)`;
    // Referidos.
    case "referrer_set":
      return "Puso a mano quién la recomendó";
    case "referrer_removed":
      return "Quitó a quien la recomendó";
    case "credit_adjusted": {
      const cents = Number(d.cents ?? 0);
      return `${cents < 0 ? "Restó" : "Sumó"} ${formatCents(Math.abs(cents), "USD")} de saldo${d.note ? `: ${d.note}` : ""}`;
    }
    case "referral_code_set":
      return d.from ? `Cambió su código de referido de ${d.from} a ${d.to}` : `Le puso el código de referido ${d.to}`;
    case "referral_code_retired":
      return `Retiró su código de referido ${d.code}${d.now ? ` (ahora usa ${d.now})` : ""}`;
    case "referral_code_restored":
      return `Devolvió su código de referido ${d.code}`;
    case "referral_settings_changed": {
      const from = (d.from ?? {}) as Record<string, unknown>;
      const to = (d.to ?? {}) as Record<string, unknown>;
      const amounts = (
        [
          ["bienvenida", "welcomeCents"],
          ["premio por mes", "rewardCentsPerMonth"],
        ] as const
      )
        .filter(([, key]) => Number(from[key]) !== Number(to[key]))
        .map(([label, key]) => `${label} de ${formatCents(Number(from[key] ?? 0), "USD")} a ${formatCents(Number(to[key] ?? 0), "USD")}`);
      const head = from.enabled === to.enabled ? "Cambió los referidos" : to.enabled ? "Encendió el programa de referidos" : "Apagó el programa de referidos";
      return amounts.length ? `${head}: ${amounts.join(", ")}` : head;
    }
    // Chat de soporte de la app.
    case "support.settings":
      return d.ahora ? `Eligió «${d.ahora}» para atender el chat de soporte` : "Dejó el chat de soporte sin cuenta que lo atienda";
    case "feedback.reply":
      return "Respondió una opinión por el chat de soporte";
    // Cotizador de implementaciones.
    case "assessment_created":
      return `Creó el diagnóstico «${d.title ?? ""}» para ${d.clientName ?? "un cliente"}`;
    case "quote_created":
      return `Abrió la cotización ${quoteRef(d)}`;
    case "quote_submitted":
      return `Envió a revisión ${quoteRef(d)}${d.belowMinimum ? " (por debajo del mínimo)" : ""}`;
    case "quote_reopened":
      return `Devolvió a borrador ${quoteRef(d)}${d.reason ? `: ${d.reason}` : ""}`;
    case "quote_approved":
      return `Aprobó ${quoteRef(d)} por ${quoteMoney(d, "proposedCents")}`;
    case "quote_exception_approved":
      return `Aprobó ${quoteRef(d)} POR DEBAJO DEL MÍNIMO: ${quoteMoney(d, "proposedCents")} frente a ${quoteMoney(d, "minimumCents")}. Motivo: ${d.reason ?? "—"}`;
    case "quote_sent":
      return `Marcó como enviada ${quoteRef(d)}${d.note ? ` (${d.note})` : ""}`;
    case "quote_accepted":
      return `El cliente aceptó ${quoteRef(d)} por ${quoteMoney(d, "proposedCents")}`;
    case "quote_rejected":
      return `El cliente rechazó ${quoteRef(d)}: ${d.reason ?? "sin motivo"}`;
    case "quote_cancelled":
      return `Canceló ${quoteRef(d)}${d.reason ? `: ${d.reason}` : ""}`;
    case "quote_revised":
      return `Abrió la versión ${d.version ?? "?"} de ${d.number ?? "la cotización"}${d.reason ? `: ${d.reason}` : ""}`;
    case "quote_actual_added":
      return `Registró ${Number(d.hours ?? 0).toLocaleString("es")} h reales en ${quoteRef(d)}${Number(d.costCents) > 0 ? ` y ${quoteMoney({ ...d, currency: "USD" }, "costCents")} de costos` : ""}`;
    case "quote_actual_removed":
      return `Quitó un registro de ${Number(d.hours ?? 0).toLocaleString("es")} h reales de ${quoteRef(d)}`;
    case "assessment_archived":
      return `Archivó el diagnóstico «${d.title ?? ""}»${d.number ? ` (${d.number})` : ""}`;
    case "assessment_restored":
      return `Restauró el diagnóstico «${d.title ?? ""}»${d.number ? ` (${d.number})` : ""}`;
    case "crm_linked":
      return `${d.created ? "Creó una oportunidad en el CRM propio para" : "Enlazó una oportunidad del CRM propio con"} ${d.number ?? `«${d.title ?? ""}»`}`;
    case "crm_unlinked":
      return `Desvinculó ${d.number ?? `«${d.title ?? ""}»`} de su oportunidad del CRM propio`;
    case "pricing_settings_changed": {
      const changed = Array.isArray(d.changed) ? (d.changed as string[]) : [];
      const names: Record<string, string> = {
        currency: "moneda",
        hourlyCostCents: "costo por hora",
        contingencyBp: "contingencia",
        targetMarginBp: "margen objetivo",
        roundingCents: "redondeo",
        validityDays: "vigencia",
        diagnosisFeeCents: "diagnóstico pagado",
        paymentTerms: "condiciones de pago",
        rates: "tarifas",
        templates: "plantillas",
        referenceOffers: "ofertas de referencia",
        crmOrgId: "empresa propia del CRM",
        crmStageId: "etapa de entrada en el CRM",
      };
      return `Cambió los ajustes del cotizador: ${changed.map((k) => names[k] ?? k).join(", ") || "sin cambios"}`;
    }
    default:
      return e.action;
  }
}

const quoteRef = (d: Record<string, unknown>) => `${d.number ?? "COT-?"} v${d.version ?? "?"}`;
const quoteMoney = (d: Record<string, unknown>, key: string) =>
  typeof d[key] === "number" ? `${d.currency ?? "USD"} ${((d[key] as number) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "—";

/** Filas → CSV con comillas, para abrir en Excel. */
export function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const cols = Object.keys(rows[0]!);
  const cell = (v: unknown) => {
    const raw = v === null || v === undefined ? "" : String(v);
    // Lo que empieza por = + - @ (o un tabulador) Excel lo ejecuta como fórmula, y
    // hay celdas que escribe cualquiera (UTMs, el formulario de la landing): como texto.
    const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n");
}
