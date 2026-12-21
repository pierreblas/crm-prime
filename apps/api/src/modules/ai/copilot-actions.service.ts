import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { Prisma } from "@prisma/client";
import {
  COPILOT_MAX_ACTIONS,
  REPLY_DRAFT_MAX,
  zonedToUtc,
  type CopilotAction,
  type CopilotActionResult,
  type CopilotChoice,
  type CopilotProposal,
} from "@crm/shared";
import { fold } from "../../common/utils/fold";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";
import { BookingsService } from "../bookings/bookings.service";
import { MessagingService } from "../messaging/messaging.service";
import { PipelineService } from "../pipeline/pipeline.service";
import { ungroundedFigures } from "./copilot-drafts";
import { readUndo, signUndo, type UndoOp } from "./copilot-undo";
import { ago, contactLabel, localTime, personLabel, phoneFor, replyWindow, type CopilotViewer } from "./copilot-viewer";
import type { LlmTool } from "./llm.types";

/** Quién firma un borrador que dejó el copiloto: se lee en el aviso del chat. */
export const COPILOT_DRAFT_BY = "Copiloto";

const NAMES = [
  "propose_move_deal",
  "propose_new_deal",
  "propose_assign",
  "propose_tags",
  "propose_note",
  "propose_draft",
  "propose_booking",
] as const;
/** Las que tocan el embudo: solo para quien tiene esa sección. */
const PIPELINE_ONLY = new Set<string>(["propose_move_deal", "propose_new_deal"]);

/** Lo que se sabe en esta pregunta: qué chats leyó, de dónde puede salir una cifra y cuánto lleva propuesto. */
export interface ProposeContext {
  readChats: Set<string>;
  evidence: string[];
  proposed: number;
}

/** Lo que devuelve proponer: el texto para el modelo y lo que la app le enseñará a la persona. */
export interface ProposeOutcome {
  text: string;
  proposals: CopilotProposal[];
  choices: CopilotChoice[];
}

interface Customer {
  contactId: string;
  label: string;
  phone: string;
  /** Su chat más reciente que esta persona puede abrir; null si no tiene. */
  chatId: string | null;
  lastMessageAt: Date | null;
}

type Found<T> = { one: T } | { none: string } | { many: T[] };

interface Member {
  id: string;
  label: string;
}

interface StageRow {
  id: string;
  name: string;
  order: number;
  isWon: boolean;
  isLost: boolean;
  pipelineId: string;
}

// Las descripciones van en cada llamada al modelo: cortas. Que nada cambia hasta que la
// persona confirma lo dicen las instrucciones y, en el momento justo, el resultado de proponer.
const CLIENT_ARG = { type: "string", description: "El cliente: su chat (/?c=<id>, lo más seguro), su teléfono o su nombre." };
const CLIENTS_ARG = {
  type: "array",
  items: { type: "string" },
  minItems: 1,
  maxItems: COPILOT_MAX_ACTIONS,
  description: "Los clientes: de cada uno, su chat (/?c=<id>, lo más seguro), su teléfono o su nombre.",
};

const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const list = (v: unknown, max: number) =>
  (Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]).map((x) => text(x, 120)).filter(Boolean).slice(0, max);
const quote = (names: string[]) => names.map((n) => `«${n}»`).join(", ");
const money = (value: unknown, currency: string) => (value === null || value === undefined ? null : `${Number(value)} ${currency}`);
const uniq = (names: string[]) => {
  const seen = new Set<string>();
  return names.filter((n) => (seen.has(n.toLowerCase()) ? false : (seen.add(n.toLowerCase()), true)));
};

/**
 * Lo que el copiloto puede HACER, que es proponerlo: mover y crear
 * oportunidades, asignar chats, etiquetar, dejar notas y borradores y agendar
 * citas.
 *
 * Dos mitades que no se fían una de otra:
 *
 *  - PROPONER (lo llama el modelo): resuelve de quién se habla y qué cambiaría,
 *    con el alcance de quien pregunta, y devuelve la acción lista. No escribe
 *    nada. Si duda (dos clientes con ese nombre, una etapa que no existe), lo
 *    dice para que pregunte en vez de elegir.
 *  - HACER (lo llama la persona con un botón): recibe la acción desde el
 *    navegador, la vuelve a comprobar entera y la ejecuta por los mismos
 *    servicios que la app, firmada como esa persona.
 *
 * Nunca envía mensajes a un cliente ni borra nada. Lo que al hacerse dispara
 * una automatización de la empresa (una etapa con flujo, una cita con
 * confirmación) se avisa antes y no ofrece «Deshacer»: lo enviado no vuelve.
 */
@Injectable()
export class CopilotActionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly pipeline: PipelineService,
    private readonly messaging: MessagingService,
    private readonly bookings: BookingsService,
    private readonly events: EventEmitter2,
  ) {}

  has(name: string): boolean {
    return (NAMES as readonly string[]).includes(name);
  }

  definitions(viewer: CopilotViewer): LlmTool[] {
    const all: LlmTool[] = [
      {
        name: "propose_move_deal",
        description: "Prepara mover la oportunidad de uno o varios clientes a otra etapa, o marcarla ganada o perdida.",
        input_schema: {
          type: "object",
          properties: {
            clientes: CLIENTS_ARG,
            etapa: { type: "string", description: "El nombre de la etapa, o «ganada» / «perdida»." },
            oportunidad: { type: "string", description: "Su título; solo si ese cliente tiene varias." },
            motivo: { type: "string", description: "Por qué se perdió." },
          },
          required: ["clientes", "etapa"],
          additionalProperties: false,
        },
      },
      {
        name: "propose_new_deal",
        description: "Prepara crear una oportunidad para un cliente.",
        input_schema: {
          type: "object",
          properties: {
            cliente: CLIENT_ARG,
            titulo: { type: "string", description: "Qué se le vende, en pocas palabras." },
            valor: { type: "number", minimum: 0, description: "Cuánto vale, si lo dijeron. Nunca lo inventes." },
            etapa: { type: "string", description: "Etapa inicial; por defecto, la primera." },
          },
          required: ["cliente", "titulo"],
          additionalProperties: false,
        },
      },
      {
        name: "propose_assign",
        description: "Prepara asignar el chat de uno o varios clientes a alguien del equipo.",
        input_schema: {
          type: "object",
          properties: {
            clientes: CLIENTS_ARG,
            vendedor: { type: "string", description: "Su nombre o correo; «yo» para quien pregunta; «nadie» para dejarlo sin asignar." },
          },
          required: ["clientes", "vendedor"],
          additionalProperties: false,
        },
      },
      {
        name: "propose_tags",
        description: "Prepara poner o quitar etiquetas a uno o varios clientes.",
        input_schema: {
          type: "object",
          properties: {
            clientes: CLIENTS_ARG,
            poner: { type: "array", items: { type: "string" }, maxItems: 10 },
            quitar: { type: "array", items: { type: "string" }, maxItems: 10 },
          },
          required: ["clientes"],
          additionalProperties: false,
        },
      },
      {
        name: "propose_note",
        description: "Prepara una nota interna en el chat de un cliente: la ve el equipo, nunca el cliente.",
        input_schema: {
          type: "object",
          properties: { cliente: CLIENT_ARG, texto: { type: "string" } },
          required: ["cliente", "texto"],
          additionalProperties: false,
        },
      },
      {
        name: "propose_draft",
        description:
          "Prepara un borrador de respuesta en el chat de un cliente: lo ve quien lo atiende, con un botón para usarlo, y lo envía esa persona. Lee antes ese chat (read_conversation).",
        input_schema: {
          type: "object",
          properties: {
            cliente: CLIENT_ARG,
            texto: { type: "string", description: "El mensaje listo para enviar: en el idioma y el tono del cliente, corto y sin huecos por rellenar." },
          },
          required: ["cliente", "texto"],
          additionalProperties: false,
        },
      },
      {
        name: "propose_booking",
        description: "Prepara agendar una cita a un cliente. Si esa hora no está libre, devuelve las libres de ese día.",
        input_schema: {
          type: "object",
          properties: {
            cliente: CLIENT_ARG,
            servicio: { type: "string", description: "El nombre del servicio; vacío si no lo sabes (te dirá cuáles hay)." },
            fecha: { type: "string", description: "AAAA-MM-DD" },
            hora: { type: "string", description: "En 24 h, como 16:30." },
            con: { type: "string", description: "Con quién del equipo; sin esto, la primera persona libre." },
          },
          required: ["cliente", "fecha", "hora"],
          additionalProperties: false,
        },
      },
    ];
    return all.filter((t) => !PIPELINE_ONLY.has(t.name) || viewer.perms.sections.pipeline);
  }

  // ══ Proponer ════════════════════════════════════════════════

  async propose(name: string, input: Record<string, unknown>, viewer: CopilotViewer, ctx: ProposeContext): Promise<ProposeOutcome> {
    const room = COPILOT_MAX_ACTIONS - ctx.proposed;
    if (room <= 0) {
      return this.say(`Ya hay ${COPILOT_MAX_ACTIONS} acciones preparadas, que es el máximo de una vez. Dile a la persona que confirme esas y pida el resto después.`);
    }
    if (PIPELINE_ONLY.has(name) && !viewer.perms.sections.pipeline) {
      return this.say("Esta persona no tiene acceso al embudo de ventas en Driony: se lo tiene que dar un administrador.");
    }
    let out: ProposeOutcome;
    try {
      switch (name) {
        case "propose_move_deal":
          out = await this.proposeMove(input, viewer);
          break;
        case "propose_new_deal":
          out = await this.proposeNewDeal(input, viewer);
          break;
        case "propose_assign":
          out = await this.proposeAssign(input, viewer);
          break;
        case "propose_tags":
          out = await this.proposeTags(input, viewer);
          break;
        case "propose_note":
          out = await this.proposeNote(input, viewer);
          break;
        case "propose_draft":
          out = await this.proposeDraft(input, viewer, ctx);
          break;
        case "propose_booking":
          out = await this.proposeBooking(input, viewer);
          break;
        default:
          return this.say(`La herramienta ${name} no existe.`);
      }
    } catch (e) {
      return this.say(`No se pudo preparar: ${(e as Error).message}`);
    }
    if (out.proposals.length > room) {
      const left = out.proposals.length - room;
      out.proposals = out.proposals.slice(0, room);
      out.text += ` Solo cupieron ${room}: ${left} quedaron fuera por pasar el máximo de ${COPILOT_MAX_ACTIONS} de una vez; dilo.`;
    }
    return out;
  }

  private say(textOut: string, choices: CopilotChoice[] = []): ProposeOutcome {
    return { text: textOut, proposals: [], choices };
  }

  /** El texto que cierra una propuesta: lo preparado, lo que no se pudo y el recordatorio de que falta confirmar. */
  private done(proposals: CopilotProposal[], lines: string[], skipped: string[], choices: CopilotChoice[] = []): ProposeOutcome {
    const parts: string[] = [];
    if (proposals.length) {
      parts.push(`Preparado, falta que la persona lo confirme en la tarjeta (no digas que ya está hecho): ${lines.join("; ")}.`);
      const warned = proposals.filter((p) => p.warning).map((p) => p.warning!);
      if (warned.length) parts.push(`Aviso que verá en la tarjeta: ${[...new Set(warned)].join(" ")}`);
    }
    if (skipped.length) parts.push(`No se preparó: ${skipped.join(" ")}`);
    return { text: parts.join(" ") || "No había nada que cambiar.", proposals, choices: proposals.length ? [] : choices };
  }

  // ── Mover una oportunidad ───────────────────────────────────
  private async proposeMove(input: Record<string, unknown>, viewer: CopilotViewer): Promise<ProposeOutcome> {
    const wanted = text(input.etapa, 80);
    if (!wanted) return this.say("Falta decir a qué etapa.");
    const title = text(input.oportunidad, 160);
    const reason = text(input.motivo, 120) || null;
    const proposals: CopilotProposal[] = [];
    const lines: string[] = [];
    const skipped: string[] = [];
    let choices: CopilotChoice[] = [];

    for (const said of list(input.clientes, COPILOT_MAX_ACTIONS)) {
      const who = await this.customer(said, viewer);
      if (!("one" in who)) {
        const miss = this.notOne(who, said, viewer);
        skipped.push(miss.text);
        choices = miss.choices;
        continue;
      }
      const c = who.one;
      const deals = await this.prisma.deal.findMany({
        where: { contactId: c.contactId, discardedAt: null },
        orderBy: { updatedAt: "desc" },
        take: 8,
        select: {
          id: true,
          title: true,
          value: true,
          currency: true,
          stageId: true,
          stage: { select: { name: true, isWon: true, isLost: true, pipelineId: true } },
        },
      });
      const open = deals.filter((d) => !d.stage.isWon && !d.stage.isLost);
      let pool = open.length ? open : deals;
      if (title) {
        const named = pool.filter((d) => fold(d.title).includes(fold(title)));
        if (named.length) pool = named;
      }
      if (!pool.length) {
        skipped.push(`${c.label} no tiene ninguna oportunidad (se le puede crear una con propose_new_deal).`);
        continue;
      }
      if (pool.length > 1) {
        skipped.push(
          `${c.label} tiene ${pool.length} oportunidades: ${pool.map((d) => `«${d.title}» (en «${d.stage.name}»)`).join(", ")}. Pregunta cuál; no elijas tú.`,
        );
        choices = pool.map((d) => ({ label: d.title, hint: d.stage.name, send: `La oportunidad «${d.title}» de ${c.label}` }));
        continue;
      }
      const deal = pool[0]!;
      const stages = await this.stagesOf(deal.stage.pipelineId);
      const stage = this.pickStage(stages, wanted);
      if (!stage) {
        skipped.push(`En el embudo de ${c.label} no hay una etapa «${wanted}». Las que hay: ${quote(stages.map((s) => s.name))}. Pregunta cuál.`);
        choices = stages.filter((s) => s.id !== deal.stageId).map((s) => ({ label: s.name, send: `A la etapa «${s.name}»` }));
        continue;
      }
      if (stage.id === deal.stageId) {
        skipped.push(`«${deal.title}» de ${c.label} ya está en «${stage.name}».`);
        continue;
      }
      const warning = await this.stageWarning(stage);
      proposals.push({
        action: { type: "move_deal", dealId: deal.id, stageId: stage.id, ...(stage.isLost && reason ? { lostReason: reason } : {}) },
        subject: `${c.label} · ${deal.title}`,
        from: deal.stage.name,
        to: stage.name,
        ...(stage.isLost && reason ? { detail: `Motivo: ${reason}` } : {}),
        ...(warning ? { warning } : {}),
        ...(c.chatId ? { link: `/?c=${c.chatId}` } : {}),
      });
      lines.push(`mover «${deal.title}» de ${c.label} de «${deal.stage.name}» a «${stage.name}»`);
    }
    return this.done(proposals, lines, skipped, choices);
  }

  // ── Crear una oportunidad ───────────────────────────────────
  private async proposeNewDeal(input: Record<string, unknown>, viewer: CopilotViewer): Promise<ProposeOutcome> {
    const said = text(input.cliente, 120);
    const title = text(input.titulo, 160);
    if (!title) return this.say("Falta el título de la oportunidad: qué se le vende.");
    const who = await this.customer(said, viewer);
    if (!("one" in who)) {
      const miss = this.notOne(who, said, viewer);
      return this.say(miss.text, miss.choices);
    }
    const c = who.one;
    const raw = Number(input.valor);
    const value = input.valor !== undefined && input.valor !== null && input.valor !== "" && Number.isFinite(raw) && raw >= 0 ? raw : undefined;

    const wanted = text(input.etapa, 80);
    let stage: StageRow | null = null;
    const pipeline = await this.prisma.pipeline.findFirst({
      orderBy: [{ isDefault: "desc" }, { order: "asc" }],
      select: { id: true, name: true },
    });
    if (!pipeline) return this.say("Esta empresa todavía no tiene un embudo: lo crea un administrador en Pipeline.");
    const stages = await this.stagesOf(pipeline.id);
    if (wanted) {
      stage = this.pickStage(stages, wanted);
      if (!stage) {
        return this.say(
          `En el embudo «${pipeline.name}» no hay una etapa «${wanted}». Las que hay: ${quote(stages.map((s) => s.name))}. Pregunta cuál.`,
          stages.map((s) => ({ label: s.name, send: `En la etapa «${s.name}»` })),
        );
      }
    } else {
      stage = stages[0] ?? null;
    }
    if (!stage) return this.say(`El embudo «${pipeline.name}» no tiene etapas: las crea un administrador en Pipeline.`);

    const [contact, already] = await Promise.all([
      this.prisma.contact.findUnique({ where: { id: c.contactId }, select: { currency: true } }),
      this.prisma.deal.findFirst({
        where: { contactId: c.contactId, discardedAt: null, stage: { isWon: false, isLost: false } },
        select: { title: true, stage: { select: { name: true } } },
      }),
    ]);
    const warning = await this.stageWarning(stage);
    const worth = value === undefined ? null : `${value}${contact?.currency ? ` ${contact.currency}` : ""}`;
    const detail = already ? `Ya tiene abierta «${already.title}» en «${already.stage.name}».` : undefined;
    const proposal: CopilotProposal = {
      action: { type: "create_deal", contactId: c.contactId, title, ...(value !== undefined ? { value } : {}), stageId: stage.id },
      subject: c.label,
      to: [title, worth, `en «${stage.name}»`].filter(Boolean).join(" · "),
      ...(detail ? { detail } : {}),
      ...(warning ? { warning } : {}),
      ...(c.chatId ? { link: `/?c=${c.chatId}` } : {}),
    };
    const line = `crear la oportunidad «${title}» para ${c.label} en «${stage.name}»${detail ? ` (ojo: ${detail.toLowerCase()} Dilo.)` : ""}`;
    return this.done([proposal], [line], []);
  }

  // ── Asignar un chat ─────────────────────────────────────────
  private async proposeAssign(input: Record<string, unknown>, viewer: CopilotViewer): Promise<ProposeOutcome> {
    const target = await this.teamMember(text(input.vendedor, 120), viewer);
    if ("none" in target) return this.say(target.none);
    if ("many" in target) {
      return this.say(
        `Hay ${target.many.length} personas que coinciden: ${target.many.map((u) => u.label).join(", ")}. Pregunta cuál.`,
        target.many.map((u) => ({ label: u.label, send: `A ${u.label}` })),
      );
    }
    const to = target.one;
    if (to?.id !== viewer.userId && !viewer.perms.actions.reassign) {
      return this.say("Esta persona no tiene permiso para asignar chats a otros (solo puede tomarlos para sí): se lo da un administrador.");
    }
    const proposals: CopilotProposal[] = [];
    const lines: string[] = [];
    const skipped: string[] = [];
    let choices: CopilotChoice[] = [];
    for (const said of list(input.clientes, COPILOT_MAX_ACTIONS)) {
      const who = await this.customer(said, viewer);
      if (!("one" in who)) {
        const miss = this.notOne(who, said, viewer);
        skipped.push(miss.text);
        choices = miss.choices;
        continue;
      }
      const c = who.one;
      if (!c.chatId) {
        skipped.push(`${c.label} no tiene un chat que esta persona pueda abrir.`);
        continue;
      }
      const conv = await this.prisma.conversation.findUnique({
        where: { id: c.chatId },
        select: { assignedAgentId: true, assignedAgent: { select: { name: true, email: true } } },
      });
      if ((conv?.assignedAgentId ?? null) === (to?.id ?? null)) {
        skipped.push(`El chat de ${c.label} ya está ${to ? `asignado a ${to.label}` : "sin asignar"}.`);
        continue;
      }
      proposals.push({
        action: { type: "assign_chat", conversationId: c.chatId, userId: to?.id ?? null },
        subject: c.label,
        from: personLabel(conv?.assignedAgent) ?? null,
        to: to?.label ?? null,
        link: `/?c=${c.chatId}`,
      });
      lines.push(to ? `asignar el chat de ${c.label} a ${to.label}` : `dejar sin asignar el chat de ${c.label}`);
    }
    return this.done(proposals, lines, skipped, choices);
  }

  // ── Etiquetas ───────────────────────────────────────────────
  private async proposeTags(input: Record<string, unknown>, viewer: CopilotViewer): Promise<ProposeOutcome> {
    const add = uniq(list(input.poner, 10).map((t) => t.slice(0, 60)));
    const remove = uniq(list(input.quitar, 10).map((t) => t.slice(0, 60)));
    if (!add.length && !remove.length) return this.say("Falta decir qué etiqueta poner o quitar.");
    // El nombre tal como ya existe en la cuenta: «vip» es la «VIP» de siempre, no una nueva.
    const existing = await this.prisma.tag.findMany({ select: { name: true } });
    const known = new Map(existing.map((t) => [t.name.toLowerCase(), t.name]));
    const canon = (n: string) => known.get(n.toLowerCase()) ?? n;
    const fresh = add.filter((n) => !known.has(n.toLowerCase()));
    const warning = await this.tagWarning([...add, ...remove].map(canon));

    const proposals: CopilotProposal[] = [];
    const lines: string[] = [];
    const skipped: string[] = [];
    let choices: CopilotChoice[] = [];
    for (const said of list(input.clientes, COPILOT_MAX_ACTIONS)) {
      const who = await this.customer(said, viewer);
      if (!("one" in who)) {
        const miss = this.notOne(who, said, viewer);
        skipped.push(miss.text);
        choices = miss.choices;
        continue;
      }
      const c = who.one;
      const rows = await this.prisma.contactTag.findMany({ where: { contactId: c.contactId }, select: { tag: { select: { name: true } } } });
      const has = new Set(rows.map((r) => r.tag.name.toLowerCase()));
      const toAdd = add.filter((n) => !has.has(n.toLowerCase())).map(canon);
      const toRemove = remove.filter((n) => has.has(n.toLowerCase())).map(canon);
      if (!toAdd.length && !toRemove.length) {
        skipped.push(`Las etiquetas de ${c.label} ya estaban así.`);
        continue;
      }
      const isNew = toAdd.filter((n) => fresh.some((f) => f.toLowerCase() === n.toLowerCase()));
      proposals.push({
        action: { type: "tag_contact", contactId: c.contactId, add: toAdd, remove: toRemove },
        subject: c.label,
        ...(isNew.length ? { detail: `${isNew.length === 1 ? "Etiqueta nueva" : "Etiquetas nuevas"}: ${isNew.join(", ")}` } : {}),
        ...(warning ? { warning } : {}),
        ...(c.chatId ? { link: `/?c=${c.chatId}` } : {}),
      });
      lines.push(
        [toAdd.length ? `poner ${quote(toAdd)}` : "", toRemove.length ? `quitar ${quote(toRemove)}` : ""].filter(Boolean).join(" y ") + ` a ${c.label}`,
      );
    }
    return this.done(proposals, lines, skipped, choices);
  }

  // ── Nota interna ────────────────────────────────────────────
  private async proposeNote(input: Record<string, unknown>, viewer: CopilotViewer): Promise<ProposeOutcome> {
    const body = text(input.texto, 2000);
    if (!body) return this.say("Falta el texto de la nota.");
    const said = text(input.cliente, 120);
    const who = await this.customer(said, viewer);
    if (!("one" in who)) {
      const miss = this.notOne(who, said, viewer);
      return this.say(miss.text, miss.choices);
    }
    const c = who.one;
    if (!c.chatId) return this.say(`${c.label} no tiene un chat que esta persona pueda abrir: la nota va en el chat.`);
    return this.done(
      [{ action: { type: "add_note", conversationId: c.chatId, body }, subject: c.label, text: body, link: `/?c=${c.chatId}` }],
      [`dejar una nota interna en el chat de ${c.label}`],
      [],
    );
  }

  // ── Borrador de respuesta ───────────────────────────────────
  private async proposeDraft(input: Record<string, unknown>, viewer: CopilotViewer, ctx: ProposeContext): Promise<ProposeOutcome> {
    const body = text(input.texto, REPLY_DRAFT_MAX);
    if (!body) return this.say("Falta el texto del borrador.");
    const said = text(input.cliente, 120);
    const who = await this.customer(said, viewer);
    if (!("one" in who)) {
      const miss = this.notOne(who, said, viewer);
      return this.say(miss.text, miss.choices);
    }
    const c = who.one;
    if (!c.chatId) return this.say(`${c.label} no tiene un chat que esta persona pueda abrir.`);
    // Sin leer el chat no sabe qué preguntó ni si todavía se le puede escribir.
    if (!ctx.readChats.has(c.chatId)) {
      return this.say(
        `Antes de dejarle un borrador a ${c.label}, lee su chat con read_conversation (conversationId "${c.chatId}"): la respuesta tiene que salir de lo que escribió. Después vuelve a llamar a propose_draft.`,
      );
    }
    const conv = await this.prisma.conversation.findUnique({
      where: { id: c.chatId },
      select: { channelKind: true, windowExpiresAt: true, replyDraft: { select: { by: true } } },
    });
    const window = conv ? replyWindow(conv) : null;
    if (window?.startsWith("cerrada")) {
      return this.say(
        `A ${c.label} no se le puede escribir un mensaje libre: su ventana está ${window}. No le dejes un borrador; dilo y, si es WhatsApp, di qué debería decir la plantilla.`,
      );
    }
    const loose = ungroundedFigures([body], ctx.evidence);
    if (loose.length) {
      return this.say(
        `Estas cifras del borrador no salen de nada que hayas consultado: ${loose.join(", ")}. Compruébalas con products o search_knowledge; si no aparecen, quítalas, di qué dato falta y vuelve a llamar a propose_draft.`,
      );
    }
    const detail = conv?.replyDraft ? `Reemplaza el borrador que dejó «${conv.replyDraft.by}».` : undefined;
    return this.done(
      [
        {
          action: { type: "save_draft", conversationId: c.chatId, text: body },
          subject: c.label,
          text: body,
          ...(detail ? { detail } : {}),
          link: `/?c=${c.chatId}`,
        },
      ],
      [`dejar un borrador de respuesta en el chat de ${c.label} (no repitas el texto en tu respuesta: la tarjeta lo enseña)`],
      [],
    );
  }

  // ── Agendar una cita ────────────────────────────────────────
  private async proposeBooking(input: Record<string, unknown>, viewer: CopilotViewer): Promise<ProposeOutcome> {
    const said = text(input.cliente, 120);
    const who = await this.customer(said, viewer);
    if (!("one" in who)) {
      const miss = this.notOne(who, said, viewer);
      return this.say(miss.text, miss.choices);
    }
    const c = who.one;
    const services = await this.prisma.bookingService.findMany({
      where: { isActive: true, staff: { some: { user: { isActive: true } } } },
      orderBy: [{ order: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true, durationMin: true },
    });
    if (!services.length) return this.say("La Agenda no tiene servicios activos con alguien que los atienda: los configura un administrador en Ajustes › Agenda.");
    const wanted = fold(text(input.servicio, 120));
    const hits = wanted
      ? services.filter((s) => fold(s.name) === wanted).length === 1
        ? services.filter((s) => fold(s.name) === wanted)
        : services.filter((s) => fold(s.name).includes(wanted) || wanted.includes(fold(s.name)))
      : services.length === 1
        ? services
        : [];
    if (hits.length !== 1) {
      return this.say(
        `${wanted ? `No hay un único servicio «${text(input.servicio, 120)}».` : "Falta decir qué servicio."} Los que hay: ${quote(services.map((s) => s.name))}. Pregunta cuál.`,
        services.map((s) => ({ label: s.name, hint: `${s.durationMin} min`, send: `El servicio «${s.name}»` })),
      );
    }
    const service = hits[0]!;
    const date = text(input.fecha, 10);
    const time = text(input.hora, 5).padStart(5, "0");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      return this.say("La fecha va como AAAA-MM-DD y la hora en 24 h como 16:30. Si la persona no dijo día u hora, pregúntaselo.");
    }
    let staff: Member | null = null;
    const withWho = text(input.con, 120);
    if (withWho) {
      const target = await this.teamMember(withWho, viewer);
      if ("none" in target) return this.say(target.none);
      if ("many" in target) return this.say(`Hay varias personas que coinciden con «${withWho}»: ${target.many.map((u) => u.label).join(", ")}. Pregunta cuál.`);
      staff = target.one;
    }
    const settings = await this.bookings.settings();
    const start = zonedToUtc(date, time, settings.timezone);
    if (!(start.getTime() > Date.now())) return this.say(`Esa hora (${date} ${time}, hora del negocio) ya pasó. Pregunta otra.`);
    const slots = await this.bookings.slots({ serviceId: service.id, ...(staff ? { userId: staff.id } : {}), from: date, days: 1 });
    const slot = slots.find((s) => new Date(s.start).getTime() === start.getTime());
    if (!slot) {
      const free = slots.filter((s) => s.date === date).map((s) => s.time);
      return this.say(
        free.length
          ? `El ${date} a las ${time} no está libre${staff ? ` con ${staff.label}` : ""}. Libres ese día: ${free.slice(0, 14).join(", ")}${free.length > 14 ? "…" : ""}. Pregunta cuál prefiere.`
          : `El ${date} no hay horas libres para «${service.name}»${staff ? ` con ${staff.label}` : ""}. Pregunta por otro día.`,
        free.slice(0, 8).map((t) => ({ label: t, send: `A las ${t}` })),
      );
    }
    const when = localTime(start, settings.timezone);
    return this.done(
      [
        {
          action: {
            type: "book",
            contactId: c.contactId,
            serviceId: service.id,
            userId: staff?.id ?? null,
            startAt: start.toISOString(),
            conversationId: c.chatId,
          },
          subject: c.label,
          to: [service.name, when, `con ${staff?.label ?? slot.staff.name}`].join(" · "),
          detail: "Se cambia o se cancela desde Agenda.",
          ...(settings.confirmOnCreate ? { warning: "Al agendarla, Driony le envía la confirmación al cliente." } : {}),
          ...(c.chatId ? { link: `/?c=${c.chatId}` } : {}),
        },
      ],
      [`agendar «${service.name}» a ${c.label} el ${when} (hora del negocio)`],
      [],
    );
  }

  // ══ Resolver de quién y de qué se habla ═════════════════════

  /**
   * El cliente que nombra el modelo, dentro de lo que esta persona puede ver:
   * por el chat (lo más seguro), por teléfono o por nombre. Si hay varios, se
   * devuelven todos: elegir es cosa de la persona, no del modelo.
   */
  private async customer(raw: string, viewer: CopilotViewer): Promise<Found<Customer>> {
    const said = raw.trim().replace(/^[«"'(]+|[»"')]+$/g, "");
    if (!said) return { none: "Falta decir de qué cliente." };
    const scope = viewer.conversationWhere ? { AND: [viewer.conversationWhere] } : {};

    const linked = /[?&]c=([A-Za-z0-9_-]{1,64})/.exec(said)?.[1];
    const bare = /^[A-Za-z0-9_-]{8,64}$/.test(said) && /\d/.test(said) && /[A-Za-z]/.test(said) ? said : undefined;
    const chatId = linked ?? bare;
    if (chatId) {
      const conv = await this.prisma.conversation.findFirst({
        where: { id: chatId, ...scope },
        select: { id: true, contact: { select: { id: true, name: true, phone: true, lastMessageAt: true } } },
      });
      if (conv) {
        return {
          one: {
            contactId: conv.contact.id,
            label: contactLabel(viewer, conv.contact),
            phone: phoneFor(viewer, conv.contact.phone),
            chatId: conv.id,
            lastMessageAt: conv.contact.lastMessageAt,
          },
        };
      }
      if (linked) return { none: `No encontré el chat /?c=${linked}, o no está en el alcance de esta persona.` };
    }

    const digits = said.replace(/\D/g, "");
    const byPhone = digits.length >= 6 && !/\p{L}/u.test(said);
    const words = said.split(/\s+/).filter((w) => w.length >= 2).slice(0, 5);
    if (!byPhone && !words.length) return { none: `«${said}» es muy corto para buscar un cliente: pide su nombre o su teléfono.` };
    const named = (ws: string[]): Prisma.ContactWhereInput[] => ws.map((w) => ({ name: { contains: w, mode: "insensitive" as const } }));
    const find = (match: Prisma.ContactWhereInput[]) =>
      this.prisma.contact.findMany({
        where: { AND: [...(viewer.contactWhere ? [viewer.contactWhere] : []), ...match] },
        orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } },
        take: 6,
        select: {
          id: true,
          name: true,
          phone: true,
          lastMessageAt: true,
          conversations: {
            where: viewer.conversationWhere ?? {},
            orderBy: { lastMessageAt: { sort: "desc" as const, nulls: "last" as const } },
            take: 1,
            select: { id: true },
          },
        },
      });
    let rows = await find(byPhone ? [{ phone: { contains: digits } }] : named(words));
    // «José» guardado como «Jose»: se prueba también sin tildes.
    if (!rows.length && !byPhone && words.some((w) => fold(w) !== w.toLowerCase())) rows = await find(named(words.map((w) => fold(w))));
    if (!rows.length) return { none: `No encontré a ningún cliente «${said}» en lo que esta persona puede ver. Pide su teléfono o búscalo con find_contacts.` };

    const all: Customer[] = rows.map((r) => ({
      contactId: r.id,
      label: contactLabel(viewer, r),
      phone: phoneFor(viewer, r.phone),
      chatId: r.conversations[0]?.id ?? null,
      lastMessageAt: r.lastMessageAt,
    }));
    if (all.length === 1) return { one: all[0]! };
    const exact = byPhone ? [] : rows.map((r, i) => (fold(r.name ?? "") === fold(said) ? all[i]! : null)).filter((x): x is Customer => !!x);
    if (exact.length === 1) return { one: exact[0]! };
    return { many: all.slice(0, 5) };
  }

  /** Cuando no hay un único cliente: qué decirle al modelo y qué opciones enseñar. */
  private notOne(found: { none: string } | { many: Customer[] }, said: string, _viewer: CopilotViewer): { text: string; choices: CopilotChoice[] } {
    if ("none" in found) return { text: found.none, choices: [] };
    const now = Date.now();
    const line = (c: Customer) =>
      `${c.label} (${[c.phone !== c.label ? c.phone : null, c.lastMessageAt ? `último mensaje ${ago(c.lastMessageAt, now)}` : "sin mensajes", c.chatId ? `chat /?c=${c.chatId}` : "sin chat"].filter(Boolean).join(", ")})`;
    return {
      text: `Hay ${found.many.length} clientes que coinciden con «${said}»: ${found.many.map(line).join("; ")}. Pregunta cuál, nombrándolos con el enlace a su chat; no elijas tú.`,
      choices: found.many.map((c) => ({
        label: c.label,
        hint: [c.phone !== c.label ? c.phone : null, c.lastMessageAt ? ago(c.lastMessageAt, now) : null].filter(Boolean).join(" · ") || undefined,
        send: c.chatId ? `${c.label} (chat /?c=${c.chatId})` : `${c.label}, ${c.phone}`,
      })),
    };
  }

  /** La persona del equipo que se nombra; `one: null` es «nadie» (dejar sin asignar). */
  private async teamMember(raw: string, viewer: CopilotViewer): Promise<{ one: Member | null } | { none: string } | { many: Member[] }> {
    const want = fold(raw.replace(/^(a|para|con)\s+/i, ""));
    if (!want) return { none: "Falta decir a quién del equipo." };
    if (/^(nadie|ninguno|ninguna|sin asignar|sin asignacion|libre|liberar|liberarlo|quitar)$/.test(want)) return { one: null };
    const users = await this.prisma.user.findMany({ where: { isActive: true }, select: { id: true, name: true, email: true } });
    const as = (u: { id: string; name: string | null; email: string }): Member => ({ id: u.id, label: u.name?.trim() || u.email });
    if (/^(yo|mi|mi mismo|mi misma|me|mio|mia)$/.test(want)) {
      const me = users.find((u) => u.id === viewer.userId);
      return me ? { one: as(me) } : { none: "No encontré a quien pregunta en el equipo." };
    }
    const exact = users.filter((u) => fold(u.name ?? "") === want || u.email.toLowerCase() === want);
    if (exact.length === 1) return { one: as(exact[0]!) };
    const part = users.filter((u) => fold(u.name ?? "").includes(want) || u.email.toLowerCase().startsWith(`${want}@`));
    if (part.length === 1) return { one: as(part[0]!) };
    if (!part.length) {
      return { none: `No hay nadie activo en el equipo que se llame «${raw}». El equipo: ${users.map((u) => as(u).label).slice(0, 20).join(", ")}.` };
    }
    return { many: part.map(as).slice(0, 6) };
  }

  private stagesOf(pipelineId: string): Promise<StageRow[]> {
    return this.prisma.pipelineStage.findMany({
      where: { pipelineId },
      orderBy: { order: "asc" },
      select: { id: true, name: true, order: true, isWon: true, isLost: true, pipelineId: true },
    });
  }

  /** La etapa que se nombra, o null si no hay una sola que encaje. */
  private pickStage(stages: StageRow[], raw: string): StageRow | null {
    const want = fold(raw.replace(/[«»"']/g, "")).replace(/^(la |a la |a |etapa |la etapa )+/, "");
    if (!want) return null;
    const exact = stages.filter((s) => fold(s.name) === want);
    if (exact.length === 1) return exact[0]!;
    if (/^(ganad[ao]s?|won|venta ganada|cerrad[ao] ganad[ao]|vendid[ao])$/.test(want)) return stages.find((s) => s.isWon) ?? null;
    if (/^(perdid[ao]s?|lost|venta perdida|cerrad[ao] perdid[ao])$/.test(want)) return stages.find((s) => s.isLost) ?? null;
    const part = stages.filter((s) => fold(s.name).includes(want) || want.includes(fold(s.name)));
    return part.length === 1 ? part[0]! : null;
  }

  // ══ Lo que se dispara y no tiene vuelta atrás ═══════════════

  /** Los flujos activos con un disparador de ese tipo que encaja. */
  private async flowsOn(type: string, fits: (config: Record<string, unknown>) => boolean): Promise<string[]> {
    const flows = await this.prisma.flow.findMany({
      where: { isActive: true, triggers: { array_contains: [{ type }] } },
      select: { name: true, triggers: true },
    });
    const names: string[] = [];
    for (const f of flows) {
      const triggers = Array.isArray(f.triggers) ? (f.triggers as { type?: unknown; config?: unknown }[]) : [];
      if (triggers.some((t) => t?.type === type && fits((t.config && typeof t.config === "object" ? t.config : {}) as Record<string, unknown>))) {
        names.push(f.name);
      }
    }
    return names;
  }

  /** Lo que arranca cuando una oportunidad ENTRA en esa etapa; null si nada. */
  private async stageWarning(stage: { id: string; name: string }): Promise<string | null> {
    const ids = (c: Record<string, unknown>) => (Array.isArray(c.stageIds) ? (c.stageIds as unknown[]).map(String) : []);
    const [autos, flows, row] = await Promise.all([
      this.prisma.stageAutomation.findMany({
        where: { stageId: stage.id, enabled: true, trigger: "enters_stage" },
        select: { flow: { select: { name: true } } },
      }),
      this.flowsOn("deal_stage", (c) => ids(c).length === 0 || ids(c).includes(stage.id)),
      this.prisma.pipelineStage.findUnique({ where: { id: stage.id }, select: { conversionEvents: true } }),
    ]);
    const names = [...new Set([...autos.map((a) => a.flow.name), ...flows])];
    // La etapa puede tener eventos de Meta de fábrica: solo cuentan si la empresa
    // tiene las conversiones encendidas en algún número o página.
    const meta = Array.isArray(row?.conversionEvents) && row.conversionEvents.length > 0 && (await this.metaConversionsOn());
    if (!names.length && !meta) return null;
    const parts: string[] = [];
    if (names.length) {
      parts.push(
        `arranca ${names.length === 1 ? "la automatización" : "las automatizaciones"} ${quote(names.slice(0, 3))}${names.length > 3 ? " y más" : ""}, que puede escribirle al cliente`,
      );
    }
    if (meta) parts.push("si llegó por un anuncio, se avisa a Meta de la conversión");
    return `Al entrar en «${stage.name}» ${parts.join(" y ")}. Eso no se deshace.`;
  }

  /** ¿Hay algún número o página con las conversiones de Meta encendidas? */
  private async metaConversionsOn(): Promise<boolean> {
    const [numbers, pages] = await Promise.all([
      this.prisma.whatsappConnection.count({ where: { capiEnabled: true } }),
      this.prisma.metaPage.count({ where: { capiEnabled: true } }),
    ]);
    return numbers + pages > 0;
  }

  /** Lo que arranca al poner o quitar esas etiquetas; null si nada. */
  private async tagWarning(names: string[]): Promise<string | null> {
    if (!names.length) return null;
    const lower = names.map((n) => n.toLowerCase());
    const fits = (c: Record<string, unknown>) => {
      const tags = Array.isArray(c.tags) ? (c.tags as unknown[]).map((t) => String(t).toLowerCase()) : [];
      return tags.length === 0 || tags.some((t) => lower.includes(t));
    };
    const flows = [...new Set([...(await this.flowsOn("tag_added", fits)), ...(await this.flowsOn("tag_removed", fits))])];
    if (!flows.length) return null;
    return `Con ${names.length === 1 ? "esta etiqueta" : "estas etiquetas"} arranca ${flows.length === 1 ? "el flujo" : "los flujos"} ${quote(flows.slice(0, 3))}${flows.length > 3 ? " y más" : ""}, que puede escribirle al cliente. Eso no se deshace.`;
  }

  // ══ Hacer (lo confirmó la persona) ══════════════════════════

  /**
   * Ejecuta una acción confirmada. Lo que llega del navegador no es de fiar:
   * todo se vuelve a buscar con el alcance y los permisos de quien confirma.
   */
  async run(action: CopilotAction, viewer: CopilotViewer): Promise<CopilotActionResult> {
    const op = await this.execute(action, viewer);
    if (!op) return { ok: true, undo: null, undoUntil: null };
    const { token, until } = signUndo(this.tenant.orgId(), viewer.userId, op);
    return { ok: true, undo: token, undoUntil: until.toISOString() };
  }

  private async execute(action: CopilotAction, viewer: CopilotViewer): Promise<UndoOp | null> {
    switch (action.type) {
      case "move_deal": {
        this.needPipeline(viewer);
        const deal = await this.prisma.deal.findFirst({
          where: { id: action.dealId, discardedAt: null, ...(viewer.contactWhere ? { contact: viewer.contactWhere } : {}) },
          select: { id: true, stageId: true, lostReason: true },
        });
        if (!deal) throw new NotFoundException("Esa oportunidad ya no existe o no está en tu alcance");
        if (deal.stageId === action.stageId) throw new BadRequestException("Ya estaba en esa etapa");
        const stage = await this.prisma.pipelineStage.findUnique({ where: { id: action.stageId }, select: { id: true, name: true } });
        if (!stage) throw new BadRequestException("Esa etapa ya no existe");
        const warning = await this.stageWarning(stage);
        await this.pipeline.moveDeal(deal.id, {
          stageId: stage.id,
          ...(action.lostReason !== undefined ? { lostReason: action.lostReason } : {}),
        });
        return warning ? null : { t: "move_deal", dealId: deal.id, to: stage.id, back: deal.stageId, lostReason: deal.lostReason };
      }
      case "create_deal": {
        this.needPipeline(viewer);
        const contact = await this.contactInScope(action.contactId, viewer);
        // La etapa tiene que ser de esta empresa: el id viene del navegador.
        if (action.stageId && !(await this.prisma.pipelineStage.findUnique({ where: { id: action.stageId }, select: { id: true } }))) {
          throw new BadRequestException("Esa etapa ya no existe");
        }
        const deal = await this.pipeline.createDeal({
          contactId: contact.id,
          title: action.title,
          ...(action.value !== undefined ? { value: action.value } : {}),
          ...(action.stageId ? { stageId: action.stageId } : {}),
        });
        const stage = await this.prisma.pipelineStage.findUnique({ where: { id: deal.stageId }, select: { id: true, name: true } });
        const warning = stage ? await this.stageWarning(stage) : null;
        return warning ? null : { t: "create_deal", dealId: deal.id, stageId: deal.stageId };
      }
      case "assign_chat": {
        const conv = await this.chatInScope(action.conversationId, viewer);
        // Tomar un chat para uno mismo siempre se puede; dárselo a otro (o soltarlo), con permiso.
        if (action.userId !== viewer.userId && !viewer.perms.actions.reassign) {
          throw new ForbiddenException("No tienes permiso para asignar chats a otras personas");
        }
        if (action.userId) {
          const user = await this.prisma.user.findFirst({ where: { id: action.userId, isActive: true }, select: { id: true } });
          if (!user) throw new BadRequestException("Esa persona ya no está activa en el equipo");
        }
        if (conv.assignedAgentId === action.userId) throw new BadRequestException("Ya estaba asignado así");
        await this.messaging.assignConversation(conv.id, action.userId);
        return { t: "assign_chat", conversationId: conv.id, to: action.userId, back: conv.assignedAgentId };
      }
      case "tag_contact": {
        const contact = await this.contactInScope(action.contactId, viewer);
        const { added, removed } = await this.setTags(contact.id, uniq(action.add), uniq(action.remove));
        if (!added.length && !removed.length) throw new BadRequestException("Sus etiquetas ya estaban así");
        const warning = await this.tagWarning([...added, ...removed]);
        return warning ? null : { t: "tag_contact", contactId: contact.id, added, removed };
      }
      case "add_note": {
        const conv = await this.chatInScope(action.conversationId, viewer);
        const note = await this.messaging.addNote(conv.id, viewer.userId, action.body);
        return { t: "add_note", noteId: note.id };
      }
      case "save_draft": {
        const conv = await this.chatInScope(action.conversationId, viewer);
        const prev = await this.prisma.replyDraft.findUnique({ where: { conversationId: conv.id }, select: { text: true, by: true } });
        await this.prisma.replyDraft.upsert({
          where: { conversationId: conv.id },
          create: { orgId: conv.orgId, conversationId: conv.id, text: action.text, by: COPILOT_DRAFT_BY },
          update: { text: action.text, by: COPILOT_DRAFT_BY, createdAt: new Date() },
        });
        // La bandeja abierta lo enseña al momento.
        this.events.emit("inbox.changed", { orgId: conv.orgId, conversationId: conv.id });
        return { t: "save_draft", conversationId: conv.id, text: action.text, prev };
      }
      case "book": {
        const contact = await this.contactInScope(action.contactId, viewer);
        if (action.conversationId) await this.chatInScope(action.conversationId, viewer);
        await this.bookings.create(
          {
            contactId: contact.id,
            serviceId: action.serviceId,
            userId: action.userId ?? null,
            startAt: action.startAt,
            conversationId: action.conversationId ?? null,
          },
          "manual",
          viewer.userId,
        );
        // Una cita avisa al cliente y puede mover su oportunidad: se cancela en Agenda, no aquí.
        return null;
      }
    }
  }

  private needPipeline(viewer: CopilotViewer): void {
    if (!viewer.perms.sections.pipeline) throw new ForbiddenException("No tienes acceso al embudo de ventas");
  }

  private async contactInScope(id: string, viewer: CopilotViewer): Promise<{ id: string }> {
    const contact = await this.prisma.contact.findFirst({
      where: { AND: [{ id }, ...(viewer.contactWhere ? [viewer.contactWhere] : [])] },
      select: { id: true },
    });
    if (!contact) throw new NotFoundException("Ese contacto ya no existe o no está en tu alcance");
    return contact;
  }

  private async chatInScope(id: string, viewer: CopilotViewer): Promise<{ id: string; orgId: string; assignedAgentId: string | null }> {
    const conv = await this.prisma.conversation.findFirst({
      where: { AND: [{ id }, ...(viewer.conversationWhere ? [viewer.conversationWhere] : [])] },
      select: { id: true, orgId: true, assignedAgentId: true },
    });
    if (!conv) throw new NotFoundException("Ese chat ya no existe o no está en tu alcance");
    return conv;
  }

  /**
   * Pone y quita etiquetas de un contacto y avisa de cada cambio, igual que
   * cuando se hace desde su ficha: los flujos con «etiqueta añadida» arrancan.
   * Devuelve solo lo que cambió de verdad.
   */
  private async setTags(contactId: string, add: string[], remove: string[]): Promise<{ added: string[]; removed: string[] }> {
    const orgId = this.tenant.orgId();
    const rows = await this.prisma.contactTag.findMany({ where: { contactId }, select: { tag: { select: { id: true, name: true } } } });
    const has = new Map(rows.map((r) => [r.tag.name.toLowerCase(), r.tag]));
    const added: string[] = [];
    const removed: string[] = [];
    for (const raw of add) {
      const name = raw.trim();
      if (!name || has.has(name.toLowerCase())) continue;
      const tag =
        (await this.prisma.tag.findFirst({ where: { name: { equals: name, mode: "insensitive" } }, select: { id: true, name: true } })) ??
        (await this.prisma.tag.create({ data: { orgId, name }, select: { id: true, name: true } }));
      await this.prisma.contactTag.upsert({
        where: { contactId_tagId: { contactId, tagId: tag.id } },
        create: { contactId, tagId: tag.id },
        update: {},
      });
      has.set(tag.name.toLowerCase(), tag);
      added.push(tag.name);
    }
    for (const raw of remove) {
      const tag = has.get(raw.trim().toLowerCase());
      // Una que se acaba de poner en esta misma acción no se quita: sería pedir las dos cosas.
      if (!tag || added.includes(tag.name)) continue;
      await this.prisma.contactTag.deleteMany({ where: { contactId, tagId: tag.id } });
      removed.push(tag.name);
    }
    for (const tag of added) this.events.emit("contact.tagged", { orgId, contactId, tag });
    for (const tag of removed) this.events.emit("contact.untagged", { orgId, contactId, tag });
    return { added, removed };
  }

  // ══ Deshacer ════════════════════════════════════════════════

  /**
   * Deshace una acción recién confirmada, si todo sigue como quedó: si alguien
   * (o una automatización) ya lo cambió después, no se pisa.
   */
  async undo(token: string, viewer: CopilotViewer): Promise<{ ok: true }> {
    const op = readUndo(token, this.tenant.orgId(), viewer.userId);
    if (!op) throw new BadRequestException("Ya no se puede deshacer: pasó el tiempo");
    switch (op.t) {
      case "move_deal": {
        const deal = await this.prisma.deal.findUnique({ where: { id: op.dealId }, select: { stageId: true, discardedAt: true } });
        if (!deal || deal.discardedAt || deal.stageId !== op.to) throw new BadRequestException("La oportunidad cambió después: no se deshizo");
        await this.pipeline.moveDeal(op.dealId, { stageId: op.back, lostReason: op.lostReason }, { silent: true });
        break;
      }
      case "create_deal": {
        const deal = await this.prisma.deal.findUnique({ where: { id: op.dealId }, select: { stageId: true, discardedAt: true } });
        if (!deal) break;
        if (deal.discardedAt || deal.stageId !== op.stageId) throw new BadRequestException("La oportunidad cambió después: no se deshizo");
        await this.pipeline.removeJustCreated(op.dealId);
        break;
      }
      case "assign_chat": {
        const conv = await this.prisma.conversation.findUnique({ where: { id: op.conversationId }, select: { assignedAgentId: true } });
        if (!conv || conv.assignedAgentId !== op.to) throw new BadRequestException("El chat se reasignó después: no se deshizo");
        const back = op.back
          ? await this.prisma.user.findFirst({ where: { id: op.back, isActive: true }, select: { id: true } })
          : null;
        await this.messaging.assignConversation(op.conversationId, back?.id ?? null);
        break;
      }
      case "tag_contact": {
        const contact = await this.prisma.contact.findUnique({ where: { id: op.contactId }, select: { id: true } });
        if (!contact) break;
        await this.setTags(op.contactId, op.removed, op.added);
        break;
      }
      case "add_note": {
        await this.prisma.note.deleteMany({ where: { id: op.noteId, authorId: viewer.userId } });
        break;
      }
      case "save_draft": {
        const now = await this.prisma.replyDraft.findUnique({ where: { conversationId: op.conversationId }, select: { text: true } });
        if (!now || now.text !== op.text) throw new BadRequestException("El borrador ya se usó o se cambió: no se deshizo");
        if (op.prev) {
          await this.prisma.replyDraft.update({ where: { conversationId: op.conversationId }, data: { text: op.prev.text, by: op.prev.by } });
        } else {
          await this.prisma.replyDraft.deleteMany({ where: { conversationId: op.conversationId } });
        }
        this.events.emit("inbox.changed", { orgId: this.tenant.orgId(), conversationId: op.conversationId });
        break;
      }
    }
    return { ok: true };
  }
}
