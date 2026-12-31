/**
 * Un tope de intentos por clave (una dirección de internet) en una ventana de
 * tiempo, en memoria. Para rutas públicas donde probar muchas veces es adivinar:
 * aquí, los códigos de invitación. Vale por proceso: con un solo servidor web
 * basta; con varios, cada uno lleva su cuenta.
 */
export function attemptLimiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return {
    /** Apunta un intento y dice si pasa. Al llegar al tope, no pasa hasta que caduquen los viejos. */
    allow(key: string, now = Date.now()): boolean {
      const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      if (recent.length >= max) {
        hits.set(key, recent);
        return false;
      }
      recent.push(now);
      hits.set(key, recent);
      // Que no crezca sin fin: de vez en cuando se sueltan las claves ya caducadas.
      if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
      return true;
    },
  };
}
