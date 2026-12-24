/**
 * El día y la franja que pidió quien llenó el formulario, dichos como se leen: se le repiten al
 * enviar, para que vea que quedaron bien («martes, 29 de diciembre · por la mañana»).
 */
const SLOT: Record<string, string> = { morning: "por la mañana", afternoon: "por la tarde" };

export function requestedWhen(date?: string | null, slot?: string | null): string | null {
  const parts: string[] = [];
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    // A mediodía y en UTC: el día no se corre con la zona horaria de quien lo mira.
    const day = new Date(`${date}T12:00:00Z`);
    if (!Number.isNaN(day.getTime())) parts.push(new Intl.DateTimeFormat("es", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(day));
  }
  if (slot && SLOT[slot]) parts.push(SLOT[slot]);
  return parts.length ? parts.join(" · ") : null;
}
