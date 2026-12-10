/**
 * El píxel de Meta de la web pública (la landing de anuncios, la portada y el
 * alta; nunca el panel de las empresas). Sin NEXT_PUBLIC_META_PIXEL_ID no se
 * carga nada, y con un bloqueador de anuncios avisar no hace nada.
 */

type Fbq = (...args: unknown[]) => void;

/** El número del píxel, o null si no hay o no es un número. */
export function metaPixelId(raw: string | undefined): string | null {
  const v = raw?.trim();
  return v && /^\d+$/.test(v) ? v : null;
}

/** Una conversión para Meta, con su id: el mismo que se guarda en la tabla de publicidad. */
export function trackMeta(event: "Lead" | "CompleteRegistration", eventId: string): void {
  const fbq = (globalThis as { fbq?: Fbq }).fbq;
  if (typeof fbq !== "function") return;
  try {
    fbq("track", event, {}, { eventID: eventId });
  } catch {
    // El píxel no puede romper el formulario.
  }
}

/** Un id para cada conversión. */
export function newEventId(): string {
  return crypto.randomUUID();
}
