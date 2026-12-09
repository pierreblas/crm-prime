import type { Edge, Node } from "@xyflow/react";
import {
  FLOW_RETRY_TEXT,
  containsLoosely,
  delayLabel,
  equalsLoosely,
  fold,
  interpolateVars,
  startsLoosely,
  untilLabel,
  validateFlowAnswer,
  type FlowBranch,
  type FlowNodeData,
  type FlowRule,
  type FlowTrigger,
} from "@crm/shared";

/**
 * «Probar el flujo»: recorre el grafo del editor (también sin guardar) sin
 * mandar nada ni tocar datos. Las reglas de texto, validación y variables son
 * las del motor (@crm/shared); las acciones, esperas y llamadas se cuentan
 * («pondría la etiqueta…») en vez de hacerse. Lo que la prueba no sabe (la
 * etiqueta o la etapa del cliente) se pregunta.
 */

export interface SimGraph {
  name: string;
  nodes: Node[];
  edges: Edge[];
  triggers: FlowTrigger[];
}
export interface SimContact {
  name: string;
  phone: string;
}
export interface SimOption {
  id: string;
  title: string;
  description?: string;
}
export type SimLine =
  | { from: "customer"; text: string }
  | { from: "bot"; text: string; nodeId: string; media?: string; options?: SimOption[] }
  | { from: "info"; text: string; tone: "ok" | "warn" | "muted"; nodeId?: string };
export interface SimWait {
  nodeId: string;
  kind: "answer" | "choice" | "branch";
  branches?: Array<{ id: string; label: string }>;
  /** «2 h» si el bloque tiene «si no responde» conectado. */
  noReply?: string;
}
export interface SimState {
  lines: SimLine[];
  vars: Record<string, string>;
  contact: SimContact & { fields: Record<string, string> };
  wait: SimWait | null;
  done: boolean;
  retries: number;
  lastText: string;
}
export interface SimLookups {
  stageName?: (id: string) => string | undefined;
  agentName?: (id: string) => string | undefined;
  templateName?: (id: string) => string | undefined;
  flowName?: (id: string) => string | undefined;
  serviceName?: (id: string) => string | undefined;
}

/** «Agendar cita» en la prueba: la agenda real no se mira, van horarios de ejemplo. */
const SAMPLE_SLOTS: SimOption[] = [
  { id: "slot_1", title: "mañana · 10:00", description: "Horario de ejemplo" },
  { id: "slot_2", title: "mañana · 11:30", description: "Horario de ejemplo" },
  { id: "slot_3", title: "pasado mañana · 9:00", description: "Horario de ejemplo" },
];

const SPECIAL_EXITS = new Set(["invalid", "error", "timeout", "none", "else"]);
const MAX_STEPS = 50;

/** La siguiente conexión, con la misma regla que el motor. */
function nextNodeId(edges: Edge[], nodeId: string, handle?: string): string | null {
  const out = edges.filter((e) => e.source === nodeId);
  if (handle) {
    const byHandle = out.find((e) => e.sourceHandle === handle);
    if (byHandle) return byHandle.target;
    return out.find((e) => e.sourceHandle === "else" || !e.sourceHandle)?.target ?? null;
  }
  const plain = out.find((e) => !e.sourceHandle);
  if (plain) return plain.target;
  return out.find((e) => !SPECIAL_EXITS.has(e.sourceHandle ?? ""))?.target ?? null;
}

const dataOf = (n: Node) => n.data as FlowNodeData;
const clone = (s: SimState): SimState => ({ ...s, lines: [...s.lines], vars: { ...s.vars }, contact: { ...s.contact, fields: { ...s.contact.fields } } });
const info = (s: SimState, text: string, tone: "ok" | "warn" | "muted" = "muted", nodeId?: string) => s.lines.push({ from: "info", text, tone, nodeId });
const fill = (s: SimState, text: string | undefined) =>
  interpolateVars(text, s.vars, { ...s.contact.fields, nombre: s.contact.name, telefono: s.contact.phone });

/** ¿Está ahora dentro de ese horario? Igual que el motor: día y hora en su zona horaria. */
function withinHours(hours: FlowNodeData["hours"], now: Date): boolean {
  if (!hours) return true;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: hours.timezone || "America/Lima", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    const day = get("weekday").toLowerCase().slice(0, 3) as keyof NonNullable<FlowNodeData["hours"]>["days"];
    const range = hours.days?.[day];
    if (!range) return false;
    const time = `${get("hour").padStart(2, "0")}:${get("minute").padStart(2, "0")}`;
    return time >= range.from && time <= range.to;
  } catch {
    return true;
  }
}

/** Una regla que la prueba puede evaluar (el mensaje, una variable, el nombre o el teléfono), o null si no. */
function evalRule(r: FlowRule, s: SimState): boolean | null {
  const actualRaw =
    r.field === "message" ? s.lastText : r.field === "variable" ? (s.vars[r.key ?? ""] ?? s.contact.fields[r.key ?? ""] ?? "") : r.field === "contact_name" ? s.contact.name : r.field === "contact_phone" ? s.contact.phone : null;
  if (actualRaw === null) return null;
  const expectedRaw = fill(s, r.value ?? "").trim();
  const opts = expectedRaw.split(",").map((x) => x.trim()).filter(Boolean);
  if (r.field === "message" && opts.length) {
    if (r.op === "contains") return opts.some((k) => containsLoosely(actualRaw, k));
    if (r.op === "not_contains") return !opts.some((k) => containsLoosely(actualRaw, k));
    if (r.op === "equals") return opts.some((k) => equalsLoosely(actualRaw, k));
    if (r.op === "not_equals") return !opts.some((k) => equalsLoosely(actualRaw, k));
    if (r.op === "starts_with") return opts.some((k) => startsLoosely(actualRaw, k));
  }
  const actual = fold(actualRaw);
  const folded = opts.map(fold);
  const num = (v: string) => Number(v.replace(",", "."));
  switch (r.op) {
    case "contains":
      return folded.some((k) => actual.includes(k));
    case "not_contains":
      return !folded.some((k) => actual.includes(k));
    case "equals":
    case "is":
      return folded.length ? folded.includes(actual) : actual === "";
    case "not_equals":
    case "is_not":
      return folded.length ? !folded.includes(actual) : actual !== "";
    case "starts_with":
      return folded.some((k) => actual.startsWith(k));
    case "regex":
      try {
        return new RegExp(expectedRaw, "i").test(actualRaw);
      } catch {
        return false;
      }
    case "empty":
      return !actual;
    case "not_empty":
      return !!actual;
    case "gt":
      return num(actual) > num(fold(expectedRaw));
    case "lt":
      return num(actual) < num(fold(expectedRaw));
    default:
      return false;
  }
}

const rulesOf = (b: FlowBranch): FlowRule[] =>
  b.rules?.length ? b.rules : (b.keywords ?? []).length ? [{ id: "k", field: "message", op: "contains", value: b.keywords.join(", ") } as FlowRule] : [];

/** Como en el motor: dónde terminó, si fue por una salida sin conectar. */
function exitLabel(n: Node, handle: string): string {
  const d = dataOf(n);
  if (n.type === "condition") {
    if (handle === "else") return "«en otro caso» de la condición no tiene nada conectado";
    return `la rama «${d.branches?.find((b) => b.id === handle)?.label?.trim() || "sin nombre"}» de la condición no tiene nada conectado`;
  }
  if (n.type === "split") return `la variante «${d.splits?.find((x) => x.id === handle)?.label?.trim() || handle}» de «Dividir al azar» no tiene nada conectado`;
  if (n.type === "schedule") return `la salida «${handle === "in" ? "en horario" : "fuera de horario"}» no tiene nada conectado`;
  if (n.type === "carousel") {
    const c = d.cards?.find((x) => x.id === handle);
    return c ? `la tarjeta «${c.buttonTitle || c.text || "sin título"}» no tiene nada conectado` : "«otra respuesta» no tiene nada conectado";
  }
  const b = d.buttons?.find((x) => x.id === handle);
  return b ? `la opción «${b.title}» no tiene nada conectado` : "«otra respuesta» no tiene nada conectado";
}

function noReplyOf(g: SimGraph, n: Node): string | undefined {
  const d = dataOf(n);
  if (!d.noReplyValue || !g.edges.some((e) => e.source === n.id && e.sourceHandle === "timeout")) return undefined;
  return delayLabel(d.noReplyValue, d.noReplyUnit ?? "hours");
}

/**
 * Recorre desde `startId` hasta que el flujo espera algo o termina.
 * `fromCustomer`: lo pidió un mensaje del cliente; si termina sin decirle
 * nada, se avisa (como la nota que deja el motor).
 */
function walk(g: SimGraph, s: SimState, startId: string | null, lk: SimLookups, deadEndAtStart?: string): SimState {
  let current = startId;
  let sent = false;
  let deadEnd: string | null = startId ? null : (deadEndAtStart ?? null);
  for (let steps = 0; current && steps < MAX_STEPS; steps++) {
    const n = g.nodes.find((x) => x.id === current);
    if (!n) break;
    const d = dataOf(n);
    const next = (handle?: string) => nextNodeId(g.edges, n.id, handle);
    switch (n.type) {
      case "start":
        current = next();
        continue;
      case "sendMessage": {
        const text = fill(s, d.text);
        s.lines.push({ from: "bot", nodeId: n.id, text, media: d.mediaUrl ? (d.mediaName || (d.mediaKind === "AUDIO" ? "Audio" : d.mediaKind === "VIDEO" ? "Video" : "Imagen")) : undefined });
        sent = true;
        current = next();
        continue;
      }
      case "askQuestion":
        s.lines.push({ from: "bot", nodeId: n.id, text: fill(s, d.text) });
        s.wait = { nodeId: n.id, kind: "answer", noReply: noReplyOf(g, n) };
        return s;
      case "buttons":
      case "list":
        s.lines.push({ from: "bot", nodeId: n.id, text: fill(s, d.text), media: d.mediaUrl ? d.mediaName || "Adjunto" : undefined, options: (d.buttons ?? []).filter((b) => b.title.trim()).map((b) => ({ id: b.id, title: b.title, description: b.description })) });
        s.wait = { nodeId: n.id, kind: "choice", noReply: noReplyOf(g, n) };
        return s;
      case "carousel": {
        const cards = (d.cards ?? []).map((c, i) => ({ id: c.id, title: c.buttonTitle || `Tarjeta ${i + 1}`, description: c.text }));
        s.lines.push({ from: "bot", nodeId: n.id, text: fill(s, d.text), options: cards });
        sent = true;
        if ((d.cardMode ?? "reply") === "url") {
          current = next();
          continue;
        }
        s.wait = { nodeId: n.id, kind: "choice", noReply: noReplyOf(g, n) };
        return s;
      }
      case "booking":
        info(s, `📅 Ofrecería los próximos horarios libres de «${(d.serviceId && lk.serviceName?.(d.serviceId)) || "el servicio elegido"}» (en la prueba son de ejemplo; no se mira la agenda).`, "muted", n.id);
        s.lines.push({ from: "bot", nodeId: n.id, text: fill(s, d.text) || "¿Qué horario te queda mejor?", options: SAMPLE_SLOTS });
        sent = true;
        s.wait = { nodeId: n.id, kind: "choice", noReply: noReplyOf(g, n) };
        return s;
      case "sendTemplate":
        s.lines.push({ from: "bot", nodeId: n.id, text: `📄 Plantilla «${(d.templateId && lk.templateName?.(d.templateId)) || "sin elegir"}»` });
        sent = true;
        current = next();
        continue;
      case "sendEmail":
        info(s, "✉ Enviaría un correo con la plantilla elegida (en la prueba no se envía).", "muted", n.id);
        current = next();
        continue;
      case "condition": {
        const branches = d.branches ?? [];
        const all = branches.flatMap(rulesOf);
        if (all.some((r) => evalRule(r, s) === null)) {
          info(s, "La condición mira datos que la prueba no tiene (etiqueta, etapa, fuente…): elige qué rama seguiría.", "muted", n.id);
          s.wait = { nodeId: n.id, kind: "branch", branches: [...branches.map((b) => ({ id: b.id, label: b.label?.trim() || "Rama" })), { id: "else", label: "En otro caso" }] };
          return s;
        }
        const hit = branches.find((b) => {
          const rs = rulesOf(b);
          if (!rs.length) return false;
          const res = rs.map((r) => evalRule(r, s) === true);
          return (b.match ?? "all") === "any" ? res.some(Boolean) : res.every(Boolean);
        });
        const handle = hit?.id ?? "else";
        info(s, hit ? `La condición se cumple: rama «${hit.label?.trim() || "sin nombre"}».` : "Ninguna rama se cumple: «en otro caso».", "muted", n.id);
        current = next(handle);
        if (!current) deadEnd = exitLabel(n, handle);
        continue;
      }
      case "split": {
        const splits = (d.splits ?? []).filter((x) => x.weight > 0);
        const total = splits.reduce((t, x) => t + x.weight, 0);
        let r = Math.random() * total;
        const pick = splits.find((x) => (r -= x.weight) <= 0) ?? splits[0];
        const handle = pick?.id ?? "else";
        info(s, `Al azar le tocó «${pick?.label || handle}».`, "muted", n.id);
        current = next(handle);
        if (!current) deadEnd = exitLabel(n, handle);
        continue;
      }
      case "schedule": {
        const inside = withinHours(d.hours, new Date());
        info(s, inside ? "Ahora está en horario." : "Ahora está fuera de horario.", "muted", n.id);
        current = next(inside ? "in" : "out");
        if (!current) deadEnd = exitLabel(n, inside ? "in" : "out");
        continue;
      }
      case "delay":
        info(s, `⏳ Esperaría ${d.delayMode === "until" && d.untilTime ? untilLabel(d.untilTime, !!d.untilWeekdays) : delayLabel(d.delayValue ?? 0, d.delayUnit)} (en la prueba sigue al momento).`, "muted", n.id);
        current = next();
        continue;
      case "setVar":
        if (d.variable) s.vars[d.variable] = fill(s, d.value);
        current = next();
        continue;
      case "setField": {
        const value = fill(s, d.value).trim();
        if (d.fieldKey === "name") s.contact.name = value;
        else if (d.fieldKey) s.contact.fields[d.fieldKey] = value;
        info(s, `Guardaría «${value}» en ${d.fieldKey === "name" ? "el nombre" : `el campo ${d.fieldKey}`} del contacto.`, "muted", n.id);
        current = next();
        continue;
      }
      case "addNote":
        info(s, `📝 Nota para el equipo: ${fill(s, d.text)}`, "muted", n.id);
        current = next();
        continue;
      case "setStatus":
        info(s, `Dejaría el chat ${d.status === "CLOSED" ? "cerrado" : d.status === "PENDING" ? "pendiente" : "abierto"}.`, "muted", n.id);
        current = next();
        continue;
      case "assign":
        info(s, `Asignaría el chat a ${(d.agentId && lk.agentName?.(d.agentId)) || "alguien del equipo"}.`, "muted", n.id);
        current = next();
        continue;
      case "http":
        info(s, `🌐 Llamaría a ${d.method ?? "POST"} ${fill(s, d.url) || "(sin URL)"} (en la prueba no se llama: sigue por la salida normal).`, "muted", n.id);
        if (d.saveAs) s.vars[d.saveAs] = "(respuesta de la API)";
        current = next();
        continue;
      case "action": {
        const a = d.action;
        if (a === "ai") {
          info(s, "🤖 Aquí el agente de IA tomaría la conversación.", "ok", n.id);
          s.done = true;
          return s;
        }
        if (a === "handoff") {
          info(s, "👤 Pasaría a una persona del equipo (el chat queda pendiente).", "ok", n.id);
          s.done = true;
          return s;
        }
        const what =
          a === "tag" ? `Pondría la etiqueta «${d.tag ?? ""}»` :
          a === "untag" ? `Quitaría la etiqueta «${d.tag ?? ""}»` :
          a === "move_deal" ? `Movería su oportunidad a «${(d.stageId && lk.stageName?.(d.stageId)) || "una etapa"}»` :
          a === "create_deal" ? `Crearía una oportunidad en «${(d.stageId && lk.stageName?.(d.stageId)) || "una etapa"}»` :
          a === "notify" ? `🔔 Avisaría a ${!d.notifyUserId || d.notifyUserId === "assigned" ? "el responsable del chat" : (lk.agentName?.(d.notifyUserId) ?? "alguien del equipo")}: ${fill(s, d.notifyText) || "Un flujo te pide revisar este chat"}` :
          a === "opt_out" ? "Daría de baja al contacto" :
          a === "opt_in" ? "Volvería a suscribir al contacto" : "Haría la acción";
        info(s, `${what}.`, "muted", n.id);
        current = next();
        continue;
      }
      case "jumpToFlow":
        info(s, `↪ Seguiría en el flujo «${(d.flowId && lk.flowName?.(d.flowId)) || "sin elegir"}».`, "ok", n.id);
        s.done = true;
        return s;
      default:
        current = next();
        continue;
    }
  }
  s.wait = null;
  s.done = true;
  if (!sent && deadEnd) info(s, `⚠ Terminó sin responder al cliente: ${deadEnd}.`, "warn");
  else info(s, "Fin del flujo.", "muted");
  return s;
}

/** Qué decir de un flujo que arranca desde un anuncio (y desde cuáles), o null si no tiene ese disparador. */
function adStartLine(triggers: SimGraph["triggers"]): string | null {
  const ad = triggers.filter((t) => t.type === "ad_click");
  if (!ad.length) return null;
  const names = ad.flatMap((t) => t.conditions.rules.filter((r) => r.field === "ad" && r.op === "is").map((r) => `«${r.key || r.value || "?"}»`));
  const which = names.length ? ` (solo ${names.join(", ")})` : "";
  return `El flujo arranca cuando el cliente llega desde un anuncio${which}, escriba lo que escriba: la prueba empieza como si hubiera llegado por él.`;
}

/** Empieza la prueba como si el cliente escribiera `firstMessage`: dice si eso arrancaría el flujo y lo recorre. */
export function simStart(g: SimGraph, contact: SimContact, firstMessage: string, lk: SimLookups = {}, now = new Date()): SimState {
  const s: SimState = { lines: [], vars: {}, contact: { ...contact, fields: {} }, wait: null, done: false, retries: 0, lastText: firstMessage };
  if (firstMessage.trim()) s.lines.push({ from: "customer", text: firstMessage });
  const kw = g.triggers.filter((t) => t.type === "keyword");
  const fromAd = adStartLine(g.triggers);
  if (kw.length) {
    const hitWord = kw.flatMap((t) => t.keywords.map((k) => ({ t, k }))).find(({ k }) => containsLoosely(firstMessage, k));
    if (hitWord) {
      info(s, `✓ Arranca: coincide con la palabra clave «${hitWord.k}».`, "ok");
      const hours = hitWord.t.activeHours;
      if (hours && !withinHours(hours as FlowNodeData["hours"], now)) {
        info(s, "⚠ Ahora está fuera del horario de ese disparador: en un chat real no arrancaría hasta que estés en horario.", "warn");
      }
    } else if (fromAd) {
      info(s, `Ese mensaje no coincide con ninguna palabra clave, pero ${fromAd.charAt(0).toLowerCase()}${fromAd.slice(1)}`, "muted");
    } else {
      const words = kw.flatMap((t) => t.keywords).map((k) => `«${k}»`).join(", ");
      info(s, `⚠ Ese mensaje no coincide con ninguna palabra clave del flujo (${words}): en un chat real no arrancaría por palabra clave. Sigo la prueba igual.`, "warn");
    }
  } else if (fromAd) {
    info(s, fromAd, "muted");
  } else if (g.triggers.length) {
    info(s, "El flujo arranca por otros disparadores (no por palabra clave): la prueba empieza como si hubiera arrancado.", "muted");
  } else {
    info(s, "El flujo no tiene disparadores: solo lo arrancan las automatizaciones de una etapa u otro flujo. La prueba empieza igual.", "muted");
  }
  const start = g.nodes.find((n) => n.type === "start");
  const first = start ? nextNodeId(g.edges, start.id) : null;
  return walk(g, s, first, lk, "«Inicio» no está conectado a ningún bloque");
}

/** El cliente contesta: una respuesta a la pregunta o una opción del menú. */
export function simReply(g: SimGraph, prev: SimState, text: string, payload: string | null = null, lk: SimLookups = {}): SimState {
  const s = clone(prev);
  s.lines.push({ from: "customer", text });
  s.lastText = text;
  const wait = s.wait;
  const n = wait ? g.nodes.find((x) => x.id === wait.nodeId) : undefined;
  if (!wait || !n || s.done) {
    info(s, "El flujo ya terminó: reinicia la prueba para empezar de nuevo.", "muted");
    return s;
  }
  const d = dataOf(n);
  if (wait.kind === "branch") {
    info(s, "Elige arriba qué rama seguiría la condición.", "muted", n.id);
    return s;
  }
  if (wait.kind === "answer") {
    const check = validateFlowAnswer(d.validate, d.pattern, text);
    if (!check.ok) {
      s.retries += 1;
      if (s.retries <= (d.maxRetries ?? 2)) {
        s.lines.push({ from: "bot", nodeId: n.id, text: fill(s, d.retryText?.trim() || FLOW_RETRY_TEXT[d.validate ?? "any"]) });
        return s;
      }
      s.retries = 0;
      if (d.variable) s.vars[d.variable] = text;
      s.wait = null;
      return walk(g, s, nextNodeId(g.edges, n.id, "invalid"), lk);
    }
    s.retries = 0;
    if (d.variable) s.vars[d.variable] = check.value;
    s.wait = null;
    return walk(g, s, nextNodeId(g.edges, n.id), lk);
  }
  // «Agendar cita»: elegir un horario de ejemplo «reserva» y sigue por «reservó».
  if (n.type === "booking") {
    const num = Number.parseInt(text.trim(), 10);
    const slot = (payload && SAMPLE_SLOTS.find((o) => o.id === payload)) || SAMPLE_SLOTS.find((o) => equalsLoosely(text, o.title)) || (num >= 1 ? SAMPLE_SLOTS[num - 1] : undefined);
    if (!slot) {
      const other = g.edges.find((e) => e.source === n.id && e.sourceHandle === "else")?.target ?? null;
      if (!other) {
        info(s, `«${text}» no es uno de los horarios y «otra respuesta» no está conectada: en un chat real lo contestaría la IA (si está activa).`, "warn", n.id);
        return s;
      }
      s.wait = null;
      return walk(g, s, other, lk);
    }
    s.vars.cita = `${slot.title} (de ejemplo)`;
    info(s, `📅 Reservaría «${slot.title}» en la Agenda.`, "ok", n.id);
    s.wait = null;
    return walk(g, s, nextNodeId(g.edges, n.id), lk);
  }
  // Una opción: por id (al pulsarla), por título sin signos o por su número.
  const options = n.type === "carousel" ? (d.cards ?? []).map((c) => ({ id: c.id, title: c.buttonTitle ?? "", alt: c.text ?? "" })) : (d.buttons ?? []).map((b) => ({ id: b.id, title: b.title, alt: "" }));
  const num = Number.parseInt(text.trim(), 10);
  const picked =
    (payload && options.find((o) => o.id === payload)) ||
    options.find((o) => (o.title && equalsLoosely(text, o.title)) || (o.alt && equalsLoosely(text, o.alt))) ||
    (num >= 1 ? options[num - 1] : undefined);
  const hasElse = g.edges.some((e) => e.source === n.id && e.sourceHandle === "else");
  if (!picked && !hasElse) {
    info(s, `«${text}» no es una opción y «otra respuesta» no está conectada: en un chat real lo contestaría la IA (si está activa) y el menú seguiría esperando.`, "warn", n.id);
    return s;
  }
  const handle = picked?.id ?? "else";
  if (d.variable) s.vars[d.variable] = text;
  s.wait = null;
  const next = nextNodeId(g.edges, n.id, handle);
  return walk(g, s, next, lk, next ? undefined : exitLabel(n, handle));
}

/** La condición miraba datos que la prueba no tiene: sigue por la rama elegida. */
export function simChooseBranch(g: SimGraph, prev: SimState, handle: string, lk: SimLookups = {}): SimState {
  const s = clone(prev);
  const n = s.wait ? g.nodes.find((x) => x.id === s.wait!.nodeId) : undefined;
  if (!n || s.wait?.kind !== "branch") return s;
  const label = s.wait.branches?.find((b) => b.id === handle)?.label ?? handle;
  info(s, `Sigue por «${label}».`, "muted", n.id);
  s.wait = null;
  const next = nextNodeId(g.edges, n.id, handle);
  return walk(g, s, next, lk, next ? undefined : exitLabel(n, handle));
}

/** Simula que el cliente no contesta: sigue por «si no responde». */
export function simNoReply(g: SimGraph, prev: SimState, lk: SimLookups = {}): SimState {
  const s = clone(prev);
  if (!s.wait?.noReply) return s;
  info(s, `⏱ El cliente no responde en ${s.wait.noReply}.`, "muted", s.wait.nodeId);
  const target = g.edges.find((e) => e.source === s.wait!.nodeId && e.sourceHandle === "timeout")?.target ?? null;
  s.wait = null;
  s.retries = 0;
  return walk(g, s, target, lk);
}
