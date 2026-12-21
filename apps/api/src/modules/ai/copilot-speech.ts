import { COPILOT_SPEECH_MAX_CHARS } from "@crm/shared";

/**
 * Lo que el copiloto DICE en voz alta cuando le preguntan hablando: su
 * respuesta en corto y sin formato. Una o dos frases; las listas, los enlaces,
 * las tarjetas y los mensajes para el cliente se quedan en la pantalla, que es
 * donde se leen bien. Sale de la respuesta ya escrita, en código: no cuesta
 * otra llamada al modelo ni puede decir algo distinto de lo que se ve.
 */
export function speechOf(reply: string): string {
  const plain = reply
    // Lo que va en un bloque es un mensaje para el cliente o un ejemplo: no se lee.
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    // De un enlace, su texto.
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    // Las tablas no se pueden decir.
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "")
    .replace(/[*_`~]|^>\s?/gm, "")
    .replace(/\p{Extended_Pictographic}/gu, "")
    // Cada línea es una frase aunque no acabe en punto.
    .replace(/\s*\n+\s*/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (/[.!?…:]$/.test(l) ? l : `${l}.`))
    .join(" ")
    .replace(/:\./g, ":")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return "";

  const sentences = plain.split(/(?<=[.!?…])\s+/);
  const kept: string[] = [];
  let used = 0;
  for (const s of sentences) {
    if (kept.length && used + s.length + 1 > COPILOT_SPEECH_MAX_CHARS) break;
    kept.push(s);
    used += s.length + 1;
  }
  let said = kept.join(" ");
  // Una sola frase larguísima: se corta en una palabra.
  if (said.length > COPILOT_SPEECH_MAX_CHARS) {
    said = `${said.slice(0, COPILOT_SPEECH_MAX_CHARS).replace(/\s+\S*$/, "").replace(/[,;:]$/, "")}.`;
    return `${said} ${rest(plain)}`;
  }
  return kept.length < sentences.length ? `${said} ${rest(plain)}` : said;
}

/** «Lo demás está en pantalla», en el idioma de la respuesta. */
function rest(text: string): string {
  const es = (text.match(/\b(el|la|los|las|que|de|para|con|una?|tu|tus)\b/gi) ?? []).length;
  const en = (text.match(/\b(the|and|you|your|for|with|to|of|is)\b/gi) ?? []).length;
  return en > es ? "The rest is on your screen." : "El resto está en pantalla.";
}

const words = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    // «1,890» y «1.890» son el mismo número.
    .replace(/(\d)[.,](?=\d{3}(\D|$))/g, "$1")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

/**
 * ¿La voz dijo lo que había que decir? La voz la pone un modelo que conversa,
 * no un lector: OpenAI avisa de que puede no coincidir palabra por palabra.
 * Se compara lo que dijo (su transcripción) con el texto: casi todas las
 * palabras y TODAS las cifras. Un número cambiado o un nombre de más no pasa.
 */
export function sameSpeech(text: string, heard: string): boolean {
  const want = words(text);
  const got = words(heard);
  if (!want.length || !got.length) return false;
  if (got.length < want.length * 0.85 || got.length > want.length * 1.2) return false;
  const digits = (ws: string[]) => ws.filter((w) => /\d/.test(w)).sort().join(" ");
  if (digits(want) !== digits(got)) return false;
  const pool = new Map<string, number>();
  for (const w of got) pool.set(w, (pool.get(w) ?? 0) + 1);
  let hit = 0;
  for (const w of want) {
    const left = pool.get(w) ?? 0;
    if (left > 0) {
      hit++;
      pool.set(w, left - 1);
    }
  }
  return hit / want.length >= 0.92;
}

/** PCM de 16 bits, mono, envuelto en un WAV que cualquier navegador reproduce. */
export function wavOf(pcm: Buffer, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVE", 8);
  h.write("fmt ", 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
