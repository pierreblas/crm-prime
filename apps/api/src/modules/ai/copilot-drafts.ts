/**
 * Los mensajes que el copiloto propone para un cliente (bloques ```mensaje) y
 * la red que los sostiene: un precio inventado que una persona pega y envía es
 * una venta mal cerrada o un cliente engañado. Las instrucciones ya le dicen
 * al modelo que no invente cifras; esto lo comprueba, que es distinto.
 *
 * Toda cifra de dinero de un mensaje propuesto tiene que aparecer en algo que
 * se consultó en esa misma pregunta (catálogo, conocimiento, el chat) o en lo
 * que escribió la propia persona. Si no, se le devuelve al modelo una vez para
 * que la compruebe o la quite; y si aun así sale, la respuesta lleva un aviso
 * a la vista. Es una red, no una prueba: basta con que el número exista en lo
 * consultado.
 */

const NUM = String.raw`\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const SYMBOL = String.raw`(?:US\$|R\$|S\/\.?|\$|€|Bs\.?)`;
const CODE = String.raw`(?:USD|PEN|MXN|COP|CLP|ARS|EUR|BRL|BOB|GTQ|UYU|PYG|DOP|CRC|soles|sol|d[oó]lares|pesos|euros|bolivianos|quetzales|reales|guaran[ií]es|colones)`;
/** «S/ 500», «$1,200», «49 USD», «149.90 soles»: un número con su moneda delante o detrás. */
const MONEY = new RegExp(String.raw`${SYMBOL}\s?(${NUM})|(${NUM})\s?${CODE}(?![\p{L}\d])`, "giu");
const ANY_NUMBER = new RegExp(NUM, "g");

/** El contenido de los bloques ```mensaje de una respuesta. */
export function draftsOf(reply: string): string[] {
  const out: string[] = [];
  for (const m of reply.matchAll(/```mensaje[^\n]*\n([\s\S]*?)```/g)) out.push(m[1]!.trim());
  return out;
}

/** Un número tal como se compara: sin separador de miles ni ceros de más («1,200» → 1200, «49.00» → 49). */
function canonical(raw: string): string {
  let s = raw.replace(/\s/g, "");
  let dec = "";
  const m = /[.,](\d{1,2})$/.exec(s);
  if (m) {
    dec = m[1]!.replace(/0+$/, "");
    s = s.slice(0, m.index);
  }
  const int = s.replace(/[.,]/g, "").replace(/^0+(?=\d)/, "");
  return dec ? `${int}.${dec}` : int;
}

function figures(text: string): { written: string; value: string }[] {
  return [...text.matchAll(MONEY)].map((m) => ({ written: m[0].trim(), value: canonical(m[1] ?? m[2]!) }));
}

/** Las cifras de dinero de un texto, ya normalizadas. Fechas, horas, cantidades y teléfonos no cuentan. */
export function moneyFigures(text: string): string[] {
  return figures(text).map((f) => f.value);
}

/** Las cifras de dinero de los mensajes propuestos que no aparecen en nada de lo consultado, tal como se escribieron. */
export function ungroundedFigures(drafts: string[], evidence: string[]): string[] {
  const known = new Set<string>();
  for (const e of evidence) for (const m of e.matchAll(ANY_NUMBER)) known.add(canonical(m[0]));
  const loose: string[] = [];
  for (const d of drafts) {
    for (const f of figures(d)) if (!known.has(f.value) && !loose.includes(f.written)) loose.push(f.written);
  }
  return loose;
}

/**
 * Lo que le falta a una respuesta que propone un mensaje, dicho al modelo
 * para que lo arregle en una vuelta más; null si no le falta nada.
 */
export function draftFix(
  reply: string,
  ctx: { openChatId: string | null; readChat: boolean; evidence: string[] },
): string | null {
  const drafts = draftsOf(reply);
  if (!drafts.length) return null;
  const todo: string[] = [];
  if (ctx.openChatId && !ctx.readChat) {
    todo.push(
      `Propusiste un mensaje sin leer el chat en esta pregunta. Lee antes el chat del cliente con read_conversation (el que la persona tiene abierto es conversationId "${ctx.openChatId}"): pudo llegar otro mensaje, y la respuesta tiene que salir de lo que diga.`,
    );
  }
  // Un mensaje para un chat concreto (lo enlaza) sin haberlo leído: no sabe si se le puede escribir libre.
  const linked = !ctx.openChatId && !ctx.readChat ? /\/\?c=([A-Za-z0-9_-]{1,64})/.exec(reply)?.[1] : undefined;
  if (linked) {
    todo.push(
      `Propusiste un mensaje para el cliente del chat /?c=${linked} sin leerlo en esta pregunta. Léelo antes con read_conversation (conversationId "${linked}"): su «ventana» dice si se le puede escribir libre, y pudo llegar otro mensaje.`,
    );
  }
  const loose = ungroundedFigures(drafts, ctx.evidence);
  if (loose.length) {
    todo.push(
      `Estas cifras del mensaje no salen de nada que hayas consultado: ${loose.join(", ")}. Compruébalas con products o search_knowledge; si no aparecen, quítalas del mensaje y di qué dato falta.`,
    );
  }
  return todo.length ? `Antes de responder:\n- ${todo.join("\n- ")}\nDespués vuelve a escribir tu respuesta completa.` : null;
}

/** La respuesta, con un aviso a la vista si algún mensaje propuesto lleva una cifra que nadie pudo comprobar. */
export function withFigureWarning(reply: string, evidence: string[]): string {
  const loose = ungroundedFigures(draftsOf(reply), evidence);
  if (!loose.length) return reply;
  const one = loose.length === 1;
  return `${reply}\n\n**Antes de enviarlo, comprueba ${one ? "esta cifra" : "estas cifras"}:** ${loose.join(", ")}. No ${one ? "la" : "las"} encontré en el catálogo, en el conocimiento ni en el chat.`;
}
