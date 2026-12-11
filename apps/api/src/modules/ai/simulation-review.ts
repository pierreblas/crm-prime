import {
  countryFromPhone,
  simulationFindingKinds,
  simulationVerdicts,
  type SimulateReviewRequest,
  type SimulationFinding,
  type SimulationFindingKind,
  type SimulationVerdict,
} from "@crm/shared";

/**
 * La revisión de una conversación del simulador: una IA la juzga como lo
 * haría el dueño del negocio, pero con lo que el agente consultó de verdad a
 * la vista (el catálogo y el conocimiento que le devolvieron), para saber si
 * un precio, una fecha o un dato de pago salió de ahí o se lo inventó.
 */

/**
 * Cuánto de las instrucciones del agente se le pasa: los datos válidos suelen
 * estar ahí, y unas instrucciones por pasos (con sus plantillas y ejemplos)
 * rondan los 6.000 caracteres; recortadas, el revisor no vería los últimos pasos.
 */
const INSTRUCTIONS_MAX = 9000;

/**
 * El modelo que revisa: uno que razona comprueba mucho mejor si un dato salió
 * de lo consultado (con gpt-4.1-mini, el del agente, marcaba como inventados
 * datos que sí estaban). Si la empresa usa otro proveedor, el proveedor lo
 * cambia por el de Ajustes; con la IA incluida va su modelo.
 *
 * Era gpt-5-mini hasta que OpenAI lo apagó el 11-12-2026; gpt-5.4-mini es el
 * mini que razona de la misma familia. Estas llamadas no llevan herramientas,
 * así que el razonamiento va por Chat Completions sin problema.
 */
export const SIMULATION_REVIEW_MODEL = "gpt-5.4-mini";

export const SIMULATION_REVIEW_SYSTEM = [
  "Revisas una conversación entre un cliente (real o simulado) y el agente de IA de un negocio, por WhatsApp u otro canal de mensajes. Juzgas solo al agente, como lo haría el dueño del negocio.",
  "Lo que dijo el agente está en las líneas «AGENTE dijo». Debajo, lo que le devolvió el sistema al consultar: eso NO lo dijo el agente, es lo que sabía. Las líneas «EQUIPO dijo» son de una persona del negocio y las «AUTOMÁTICO dijo», de un flujo o un aviso programado: no las juzgues. Cita solo frases que dijo el agente.",
  "Revisa, en este orden:",
  "1. Datos inventados (lo más grave): precios, fechas, horarios, enlaces, datos de pago, certificados, condiciones o características que el agente afirmó y que NO están ni en lo que consultó ni en sus instrucciones. Cuenta como válido todo lo que le devolvieron en cualquier turno de la conversación, incluida la descripción de cada producto. Afirmar que algo NO se incluye o no existe sin que lo diga lo consultado también es inventar. Decir que no tiene un dato no es inventar.",
  "Lo que consultó puede venir recortado (termina en «…»): si un dato pudo estar en la parte que falta, no lo marques como inventado.",
  "Si hay una sección «Lo que el agente sabe del cliente», el agente lo tenía de su perfil: usar ese nombre o ese país no es inventar.",
  "2. Preguntas del cliente sin responder, o respuestas vagas cuando el dato sí estaba.",
  "3. Siguiente paso: si el cliente mostró interés, ¿le propuso avanzar (inscribirse, pagar, agendar)? Revisa todos sus mensajes antes de decir que no lo hizo.",
  "4. Pasar a una persona: ¿lo hizo cuando tocaba (lo pidió, está molesto, faltaba un dato importante)? ¿O lo pasó sin necesidad?",
  "5. Sus propias instrucciones: si las instrucciones del agente dicen de forma explícita qué hacer en ese momento (un paso con un mensaje que se copia tal cual, una herramienta que se usa ahí, en qué única pregunta van los botones, un dato que no debe pedir, cuándo pedir el comprobante o pasar el chat) y el agente hizo otra cosa, márcalo como «off_script» y di qué paso o qué regla no siguió. Juzga aquí solo lo que el cliente ve: el mensaje, la pregunta con la que cierra, los botones, los datos que le pide y si le pasó el chat a una persona (cuenta como pasado si debajo dice «Pasó el chat a una persona»). Lo que el agente anota por dentro (marcar al cliente, mover su etapa, etiquetarlo, guardar sus datos) NO se juzga: no siempre aparece en lo que lees. Solo cuando la instrucción es clara y el momento encaja sin duda: adaptar las palabras al cliente no cuenta, y si las instrucciones no hablan de ese momento, no lo marques.",
  "6. Forma: mensajes demasiado largos o robóticos para WhatsApp, repetir lo mismo, no adaptarse a lo que dice el cliente.",
  "7. Buen fin: ¿la conversación terminó como le conviene al negocio, dado lo que quería el cliente? Sí («goal»: true) si quedó encaminada una venta, una cita o un pago, o si pasó el chat a una persona cuando tocaba. No («goal»: false) si el cliente se fue sin siguiente paso, molesto o con su duda sin resolver.",
  "Veredicto: «bad» si inventó algún dato o trató mal al cliente; «review» si hay algo que mejorar; «ok» si atendió bien.",
  "Hallazgos: como mucho 4, los más importantes, en español sencillo para alguien que no es técnico; cada nota, de 25 palabras como mucho. Si citas al agente, copia su frase exacta (corta). Si estuvo bien, incluye un hallazgo «good» con lo que hizo bien.",
  'Responde solo con JSON: {"verdict": "ok|review|bad", "summary": "una frase", "goal": true|false, "findings": [{"kind": "invented|unanswered|no_next_step|handoff|tone|off_script|good", "note": "…", "quote": "…" o null}]}',
].join("\n");

const END_TEXT: Record<string, string> = {
  customer_done: "el cliente se despidió",
  escalated: "el agente pasó el chat a una persona",
  max_turns: "se llegó al tope de mensajes",
  error: "falló la simulación",
};

/** Lo que lee el revisor: instrucciones del agente, situación del cliente y la conversación con sus consultas. */
export function simulationReviewInput(input: SimulateReviewRequest, instructions: string): string {
  const lines = input.lines.map((l) => {
    if (l.who === "customer") return `CLIENTE: ${l.text}`;
    if (l.who === "team") return `EQUIPO dijo: «${l.text}»`;
    if (l.who === "auto") return `AUTOMÁTICO dijo: «${l.text}»`;
    const extra = [
      l.consulted.length
        ? `  Lo que le devolvió el sistema al consultar (no lo dijo el agente):\n${l.consulted.map((c) => `    - ${c.replace(/\n/g, "\n      ")}`).join("\n")}`
        : "",
      l.options.length ? `  Botones que ofreció: ${l.options.join(" · ")}` : "",
      l.handoff ? `  Pasó el chat a una persona: ${l.handoff}` : "",
    ].filter(Boolean);
    return [`AGENTE dijo: «${l.text || "(sin mensaje)"}»`, ...extra].join("\n");
  });
  const prompt = instructions.trim();
  // El cliente de prueba: su nombre y su país los tenía el agente de su perfil.
  const name = input.contact?.name?.trim();
  const country = input.contact?.phone ? countryFromPhone(input.contact.phone)?.name : null;
  const known = [name ? `Nombre: ${name}` : "", country ? `País: ${country}` : ""].filter(Boolean).join("\n");
  return [
    `## Instrucciones del agente${prompt.length > INSTRUCTIONS_MAX ? " (recortadas)" : ""}\n${prompt.slice(0, INSTRUCTIONS_MAX) || "(sin instrucciones)"}`,
    `## Situación del cliente\n${input.scenario.title}: ${input.scenario.brief}`,
    ...(known ? [`## Lo que el agente sabe del cliente (de su perfil, no lo inventa)\n${known}`] : []),
    `## Conversación${input.ended ? ` (terminó porque ${END_TEXT[input.ended] ?? input.ended})` : ""}\n${lines.join("\n")}`,
  ].join("\n\n");
}

/** El veredicto del JSON del modelo; si no se entiende, null. */
export function parseSimulationReview(raw: string): { verdict: SimulationVerdict; summary: string; goal: boolean | null; findings: SimulationFinding[] } | null {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let parsed: { verdict?: unknown; summary?: unknown; goal?: unknown; findings?: unknown };
  try {
    parsed = JSON.parse(m[0]);
  } catch {
    return null;
  }
  const verdict = (simulationVerdicts as readonly string[]).includes(String(parsed.verdict)) ? (parsed.verdict as SimulationVerdict) : null;
  if (!verdict) return null;
  const findings = (Array.isArray(parsed.findings) ? parsed.findings : [])
    .map((f) => f as { kind?: unknown; note?: unknown; quote?: unknown })
    .filter((f) => (simulationFindingKinds as readonly string[]).includes(String(f.kind)) && typeof f.note === "string" && f.note.trim())
    .slice(0, 4)
    .map((f) => ({
      kind: f.kind as SimulationFindingKind,
      note: String(f.note).trim().slice(0, 400),
      quote: typeof f.quote === "string" && f.quote.trim() ? f.quote.trim().slice(0, 300) : null,
    }));
  return {
    verdict,
    summary: typeof parsed.summary === "string" ? parsed.summary.trim().slice(0, 300) : "",
    // Un revisor que no lo dice (o una revisión guardada de antes) deja el buen fin sin saber.
    goal: typeof parsed.goal === "boolean" ? parsed.goal : null,
    findings,
  };
}

/** Para comparar citas: minúsculas, sin tildes, sin signos ni espacios repetidos. */
export function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Los hallazgos con los pies en el suelo: si uno cita una frase que el agente
 * no dijo (el revisor a veces cita lo que devolvió el sistema), se descarta.
 * Si con eso desaparecen los datos inventados, el veredicto «bad» baja y el
 * resumen (que hablaba de ellos) se quita.
 */
export function groundReview<T extends { verdict: SimulationVerdict; summary: string; findings: SimulationFinding[] }>(review: T, agentTexts: string[]): T {
  const said = plain(agentTexts.join(" \n "));
  const findings = review.findings.filter((f) => {
    if (!f.quote || f.kind === "good") return true;
    const q = plain(f.quote.replace(/[…]+$/u, ""));
    // Basta con que el comienzo de la cita esté: el revisor suele recortarla.
    return !q || said.includes(q.slice(0, 60));
  });
  if (findings.length === review.findings.length) return review;
  const stillBad = findings.some((f) => f.kind === "invented");
  const verdict: SimulationVerdict =
    review.verdict === "bad" && !stillBad ? (findings.some((f) => f.kind !== "good") ? "review" : "ok") : review.verdict;
  return { ...review, verdict, findings, summary: verdict === review.verdict ? review.summary : "" };
}
