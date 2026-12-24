/**
 * La dirección del conector de WhatsApp (dominio raíz) para un pase.
 *
 * `coexistence` dice qué ventana de Meta se abre: la que deja el número también
 * en la app del celular, o el registro normal (modo API). La segunda sale por
 * dos caminos: el plan no incluye la coexistencia, o la incluye y la persona
 * eligió «un número nuevo, solo para Driony». En ese segundo caso va
 * `available=1`: si Meta rechaza el número por estar ya en WhatsApp, el conector
 * la manda a la otra opción en vez de a cambiar de plan.
 *
 * La dirección no decide nada: la API vuelve a comprobar el plan al guardar.
 */
export function connectorUrl(
  base: string,
  ticket: string,
  opts: { planAllows: boolean; wantsApi: boolean },
): string {
  const coexistence = opts.planAllows && !opts.wantsApi;
  const params = new URLSearchParams({ ticket, coexistence: coexistence ? "1" : "0" });
  if (opts.planAllows && !coexistence) params.set("available", "1");
  return `${protocolo(base)}://${base}/connect/whatsapp?${params.toString()}`;
}

export function protocolo(base: string): "http" | "https" {
  return base.startsWith("localhost") ? "http" : "https";
}
