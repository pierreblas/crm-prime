import type { CopilotChoice } from "@crm/shared";

/**
 * ¿La respuesta dice que YA hizo un cambio? El copiloto no hace cambios: los
 * prepara y la persona los confirma en la tarjeta. Si el texto dice «listo, lo
 * moví» mientras la tarjeta espera el botón, la persona da por hecho algo que
 * no pasó. Las instrucciones ya se lo dicen al modelo; esto lo comprueba.
 *
 * Mira verbos de acción en primera persona y en pasado («moví», «he asignado»,
 * «ya quedó agendada»). No es perfecto ni lo pretende: es una red.
 */
/** Con su tilde: sin ella son otra cosa («asigne», «marque»: una orden o un deseo). «Dejé preparado» es justo lo que debe decir: no cuenta. */
const ES_PRETERITE = /(?<![\p{L}])(?:moví|asigné|reasigné|etiqueté|agendé|anoté|marqué|actualicé|creé|guardé|programé|reservé|dejé(?!\s+(?:\S+\s+){0,3}?(?:preparad|list[ao])))(?![\p{L}])/iu;
const ES_PERFECT = /(?<![\p{L}])he\s+(?:movido|asignado|reasignado|etiquetado|agendado|anotado|marcado|actualizado|creado|dejado|guardado|pasado|cambiado|programado|reservado)(?![\p{L}])/iu;
const ES_STATE = /(?<![\p{L}])ya\s+(?:est[áa]n?|qued[óo]|quedaron)\s+(?:movid|asignad|reasignad|etiquetad|agendad|anotad|marcad|actualizad|cread|guardad|programad|reservad)[ao]s?(?![\p{L}])/iu;
const EN_DONE = /\bI(?:'ve| have)?\s+(?:moved|assigned|reassigned|tagged|booked|scheduled|created|added|saved|updated|marked)\b/i;

export function claimsDone(reply: string): boolean {
  // Lo que va dentro de un bloque es un mensaje para el cliente o un ejemplo, no lo que dice el copiloto.
  const said = reply.replace(/```[\s\S]*?```/g, " ");
  return ES_PRETERITE.test(said) || ES_PERFECT.test(said) || ES_STATE.test(said) || EN_DONE.test(said);
}

/** Lo que se le devuelve al modelo para que lo corrija en una vuelta más. */
export function claimFix(prepared: number): string {
  return prepared
    ? "Dijiste que ya hiciste un cambio, y no está hecho: quedó PREPARADO y no pasa nada hasta que la persona lo confirme en la tarjeta que le enseña la app. Vuelve a escribir tu respuesta completa diciendo que lo dejaste preparado para que lo confirme."
    : "Dijiste que hiciste un cambio, pero no has hecho ni preparado ninguno: tú no cambias nada. Si la persona lo pidió y hay una herramienta propose_ para eso, prepáralo con ella ahora; si no la hay, di que eso no puedes prepararlo y explica dónde se hace. Después vuelve a escribir tu respuesta completa.";
}

const CHAT_LINK = /\[([^\]\n]{1,80})\]\((?:https?:\/\/[^)\s]*)?\/\?c=([A-Za-z0-9_-]{1,64})\)/g;

/** ¿Termina preguntando? Una pregunta en lo último que dice, no una retórica al principio. */
export function endsAsking(reply: string): boolean {
  // Sin los bloques ni las direcciones de los enlaces: «/?c=…» lleva un «?» que no es una pregunta.
  const said = reply
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\]\([^)\s]*\)/g, "]")
    .replace(/\/\?c=[A-Za-z0-9_-]+/g, " ")
    .trim();
  return said.slice(-220).includes("?");
}

/**
 * Cuando el copiloto pregunta «¿cuál?» entre varios clientes y los nombra con el
 * enlace a su chat, esos enlaces son las opciones: la persona toca uno en vez de
 * escribirlo. Sale de la respuesta misma, así vale también cuando la duda la
 * vio en una consulta y no al preparar un cambio. Entre 2 y 6: una lista más
 * larga es un listado, no una elección.
 */
export function choicesFromReply(reply: string): CopilotChoice[] {
  if (!endsAsking(reply)) return [];
  const said = reply.replace(/```[\s\S]*?```/g, " ");
  const byChat = new Map<string, CopilotChoice>();
  for (const m of said.matchAll(CHAT_LINK)) {
    const label = m[1]!.replace(/[*_`]/g, "").trim();
    if (label && !byChat.has(m[2]!)) byChat.set(m[2]!, { label, send: `${label} (chat /?c=${m[2]})` });
  }
  return byChat.size >= 2 && byChat.size <= 6 ? [...byChat.values()] : [];
}
