import { COUNTRIES, WHATSAPP_REGION_LABEL, estimateWhatsappCost, type AudienceCount, type WhatsappRateCategory } from "@crm/shared";

/**
 * Lo que el asistente de difusiones dice con palabras: de los elegidos, quién
 * la recibe y quién no (y por qué), y cuánto puede cobrar Meta por el envío.
 * Sin pantalla, para poder probarlo.
 */

const num = (n: number) => n.toLocaleString("es");

/** «Ana Torres», «Ana Torres y Luis Paz», «Ana Torres, Luis Paz y 3 más». */
function someNames(names: string[], total: number): string {
  if (!names.length) return "";
  const shown = names.slice(0, 3);
  const rest = total - shown.length;
  if (rest > 0) return `${shown.join(", ")} y ${num(rest)} más`;
  return shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(", ")} y ${shown[shown.length - 1]}`;
}

export interface AudienceLines {
  /** Lo que sigue al número grande: «de los 12 contactos elegidos la recibirán». */
  tail: string;
  /** Quién queda fuera, un motivo por línea. */
  out: string[];
}

/**
 * `picked`: cuántos contactos se eligieron a mano en el embudo (0 si la
 * audiencia sale de filtros). Con elegidos, la cuenta se hace contra ellos y
 * no contra toda la cuenta: «11 de los 12», no «11 de 3.214».
 */
export function audienceLines(c: AudienceCount, picked = 0): AudienceLines {
  const { optedOut, noWhatsapp, sample } = c.excluded;
  const names = (reason: "optedOut" | "noWhatsapp") => sample.filter((s) => s.reason === reason).map((s) => s.name);
  const out: string[] = [];
  if (optedOut > 0) {
    const who = optedOut <= 5 ? someNames(names("optedOut"), optedOut) : "";
    out.push(`${num(optedOut)} ${optedOut === 1 ? "pidió la baja y no la recibe" : "pidieron la baja y no la reciben"}${who ? `: ${who}` : ""}`);
  }
  if (noWhatsapp > 0) {
    const who = noWhatsapp <= 5 ? someNames(names("noWhatsapp"), noWhatsapp) : "";
    out.push(
      `${num(noWhatsapp)} sin WhatsApp (${noWhatsapp === 1 ? "escribió" : "escribieron"} por Messenger, Instagram o TikTok)${who ? `: ${who}` : ""}`,
    );
  }
  if (c.skippedRecent > 0) out.push(`${num(c.skippedRecent)} fuera por haber recibido otra difusión hace poco`);

  let tail: string;
  if (picked > 0) {
    // Lo que no explican los motivos de arriba: otros filtros puestos además, o un contacto que ya no existe.
    const unexplained = picked - c.count - optedOut - noWhatsapp - c.skippedRecent;
    if (unexplained > 0) out.push(`${num(unexplained)} no ${unexplained === 1 ? "cumple" : "cumplen"} los demás filtros`);
    tail =
      c.count === picked
        ? `${picked === 1 ? "contacto elegido: la recibirá" : "contactos elegidos: la recibirán todos"}`
        : `de los ${num(picked)} ${picked === 1 ? "contacto elegido la recibirá" : "contactos elegidos la recibirán"}`;
  } else {
    tail = `${c.count === 1 ? "contacto la recibirá" : "contactos la recibirán"}${c.optedIn !== c.count ? ` · de ${num(c.optedIn)} con permiso` : ""}`;
  }
  return { tail, out };
}

/** «USD 22,50»; las tarifas, con cuatro decimales («USD 0,0703»). */
export function usd(n: number, digits = 2): string {
  return `USD ${n.toLocaleString("es", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** El nombre de un mercado de la hoja de Meta: el país, o la región. */
export function marketName(market: string): string {
  return WHATSAPP_REGION_LABEL[market] ?? COUNTRIES.find((c) => c.code === market)?.name ?? market;
}

const CATEGORY: Record<WhatsappRateCategory, string> = { MARKETING: "marketing", UTILITY: "utilidad", AUTHENTICATION: "autenticación" };

export interface CostView {
  /** «hasta USD 22,97». */
  total: string;
  /** Los mercados que más pesan: «Perú: 320 × USD 0,0703». */
  lines: string[];
  /** De dónde salen las cifras y quién cobra. */
  note: string;
}

/**
 * El costo estimado de un envío con las tarifas públicas de Meta. Null si no
 * hay destinatarios. Es un tope: Meta solo cobra los mensajes entregados.
 */
export function costView(byCountry: Record<string, number>, category: WhatsappRateCategory, at: Date = new Date()): CostView | null {
  const e = estimateWhatsappCost(byCountry, category, at);
  if (e.messages === 0) return null;
  const top = e.lines.slice(0, 3);
  const rest = e.lines.length - top.length;
  const lines = top.map((l) => `${marketName(l.market)}: ${num(l.messages)} × ${usd(l.rate, 4)}`);
  if (rest > 0) lines.push(`y ${rest === 1 ? "1 destino más" : `${rest} destinos más`}`);
  const since = new Date(`${e.cardFrom}T12:00:00Z`).toLocaleDateString("es", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return {
    total: e.usd < 0.005 ? "menos de USD 0,01" : `hasta ${usd(e.usd)}`,
    lines,
    note: `Lo cobra Meta a tu cuenta de WhatsApp Business, no Driony, y solo por los mensajes que se entregan. Plantilla de ${CATEGORY[category]}, con las tarifas públicas de Meta vigentes desde el ${since}.`,
  };
}
