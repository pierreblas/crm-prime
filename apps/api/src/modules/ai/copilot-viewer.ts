import type { Prisma } from "@prisma/client";
import { maskPhone, type UserPermissions } from "@crm/shared";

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

/** «en 5 h»: cuánto falta para una fecha que aún no llegó. */
export function fromNow(d: Date, now = Date.now()): string {
  return `en ${span(Math.max(0, d.getTime() - now))}`;
}

export function daysSince(d: Date, now = Date.now()): number {
  return Math.max(0, Math.floor((now - d.getTime()) / DAY));
}
