import type { Prisma } from "@prisma/client";
import { HUMAN_AGENT_DAYS, humanAgentOpen, maskPhone, type UserPermissions } from "@crm/shared";

/**
 * Quien pregunta al copiloto y qué puede ver. El copiloto nunca enseña más
 * de lo que esa persona ve en Driony: un administrador, todo; un vendedor, los
 * chats y contactos de su alcance y las secciones que tiene abiertas. Las
 * condiciones salen de PermissionsService, el mismo sitio que acota la bandeja.
 */
export interface CopilotViewer {
  userId: string;
  isAdmin: boolean;
  perms: UserPermissions;
  /** Condición sobre conversaciones según su alcance; null = sin restricción. */
  conversationWhere: Prisma.ConversationWhereInput | null;
  /** Condición sobre contactos según su alcance; null = sin restricción. */
  contactWhere: Prisma.ContactWhereInput | null;
  /** Su zona horaria (la del navegador, ya validada): las horas se le dicen en ella. */
  timeZone: string;
}

/** El teléfono tal como esta persona puede verlo. */
export function phoneFor(viewer: CopilotViewer, phone: string): string {
  return viewer.perms.actions.seePhone ? phone : maskPhone(phone);
}

/** Cómo se nombra a un contacto: su nombre o, si no tiene, su teléfono (el que puede ver). */
export function contactLabel(viewer: CopilotViewer, c: { name: string | null; phone: string }): string {
  return c.name?.trim() || phoneFor(viewer, c.phone);
}

export function personLabel(u: { name: string | null; email: string } | null | undefined): string | null {
  return u ? u.name?.trim() || u.email : null;
}

/** «lun, 1 dic, 10:00» en la zona de quien pregunta. */
export function localTime(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("es", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(d);
}

/** «vie, 4 dic» en la zona de quien pregunta. */
export function localDate(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("es", { timeZone, weekday: "short", day: "numeric", month: "short" }).format(d);
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Hacia abajo, como la bandeja: 4 días y medio son «4 d» allí y «4 días» aquí. */
function span(ms: number): string {
  if (ms < HOUR) return `${Math.max(1, Math.floor(ms / MIN))} min`;
  if (ms < 2 * DAY) return `${Math.floor(ms / HOUR)} h`;
  return `${Math.floor(ms / DAY)} días`;
}

/** «hace 3 h», «hace 5 días»; null si no hay fecha. */
export function ago(d: Date | null | undefined, now = Date.now()): string | null {
  return d ? `hace ${span(Math.max(0, now - d.getTime()))}` : null;
}

/**
 * Si todavía se le puede escribir libre a un cliente, en palabras y con las mismas
 * reglas que aplica la bandeja al enviar. Una fecha suelta no basta: el modelo la
 * compara mal con la de hoy.
 */
export function replyWindow(c: { channelKind?: string | null; windowExpiresAt: Date | null }, now = Date.now()): string | null {
  const until = c.windowExpiresAt?.getTime() ?? 0;
  if (until > now) return `abierta, se cierra ${fromNow(c.windowExpiresAt!, now)}`;
  switch (c.channelKind) {
    case "whatsapp":
      return "cerrada: solo se le puede escribir con una plantilla";
    case "tiktok":
      return "cerrada: pasaron más de 48 h desde su último mensaje y TikTok no deja escribirle hasta que vuelva a escribir";
    case "messenger":
    case "instagram":
      // Messenger e Instagram no tienen plantillas: pasadas las 24 h se responde como agente humano.
      if (humanAgentOpen(c.windowExpiresAt, now)) {
        return `pasaron las 24 h, pero todavía se le puede responder desde el chat (como agente humano) durante ${span(until + (HUMAN_AGENT_DAYS - 1) * DAY - now)} más`;
      }
      return c.windowExpiresAt
        ? `cerrada: pasaron más de ${HUMAN_AGENT_DAYS} días desde su último mensaje y no se le puede escribir hasta que vuelva a escribir`
        : "cerrada: no se le puede escribir hasta que vuelva a escribir";
    default:
      return null;
  }
}

/** El día del calendario (AAAA-MM-DD) en una zona: para comparar días, no horas. */
export function dayKey(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/**
 * Las palabras de tiempo de un mensaje del cliente («hoy», «mañana», «el sábado»),
 * puestas en fecha desde el día en que lo escribió y comparadas con hoy. El modelo
 * hace mal esa cuenta: repite un «hoy» de hace dos días o confunde el sábado que
 * nombró con otro sábado del chat.
 */
export function clientDayWords(text: string, wrote: Date, now: number, timeZone: string): string[] {
  const t = plain(text);
  const [y, m, d] = dayKey(wrote, timeZone).split("-").map(Number);
  // Mediodía UTC del día en que escribió: sumando días, la fecha no se mueve por la zona.
  const base = Date.UTC(y!, m! - 1, d!, 12);
  const found = new Map<string, number>();
  const add = (word: string, days: number) => {
    if (!found.has(word)) found.set(word, days);
  };
  if (/\bpasado manana\b/.test(t)) add("pasado mañana", 2);
  for (const hit of t.matchAll(/\bmanana\b/g)) {
    // «pasado mañana» ya va arriba; «en la mañana», «esta mañana» son la hora, no el día.
    if (/(pasado|la|esta|una) $/.test(t.slice(Math.max(0, hit.index! - 8), hit.index))) continue;
    add("mañana", 1);
  }
  if (/\b(hoy|esta tarde|esta noche|esta manana)\b/.test(t)) add("hoy", 0);
  const wroteDay = new Date(base).getUTCDay();
  WEEKDAYS.forEach((name, day) => {
    // El mismo día de la semana en que escribió es el de la semana siguiente: para hoy diría «hoy».
    if (new RegExp(`\\b${plain(name)}\\b`).test(t)) add(`el ${name}`, (day - wroteDay + 7) % 7 || 7);
  });
  const today = dayKey(new Date(now), timeZone);
  return [...found].map(([word, days]) => {
    const date = new Date(base + days * DAY);
    const key = dayKey(date, "UTC");
    return `«${word}» = ${localDate(date, "UTC")} (${key === today ? "hoy" : key < today ? "ya pasó" : "todavía no llega"})`;
  });
}

/** «en 5 h»: cuánto falta para una fecha que aún no llegó. */
export function fromNow(d: Date, now = Date.now()): string {
  return `en ${span(Math.max(0, d.getTime() - now))}`;
}

export function daysSince(d: Date, now = Date.now()): number {
  return Math.max(0, Math.floor((now - d.getTime()) / DAY));
}
