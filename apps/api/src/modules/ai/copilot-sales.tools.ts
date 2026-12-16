import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { SECTION_LABELS, type PermissionSection } from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { KnowledgeService, isRelevant } from "../knowledge/knowledge.service";
import { memoryText } from "./agent.service";
import { MediaUnderstandingService } from "./media-understanding.service";
import type { LlmTool } from "./llm.types";
import {
  ago,
  clientDayWords,
  contactLabel,
  dayKey,
  daysSince,
  localDate,
  localTime,
  personLabel,
  phoneFor,
  replyWindow,
  type CopilotViewer,
} from "./copilot-viewer";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Una oportunidad que sigue en juego: ni ganada, ni perdida, ni descartada. */
const OPEN_DEAL = { discardedAt: null, stage: { isWon: false, isLost: false } } satisfies Prisma.DealWhereInput;
/** Sin mensajes en estos días, una oportunidad cuenta como parada. */
const STALLED_DAYS = 3;
/** Una ventana de 24 h que se cierra dentro de estas horas es para escribir ya. */
const WINDOW_SOON_HOURS = 6;
/** Mensajes del chat que se leen, y cuánto texto se le pasa al modelo (lo último manda). */
const CHAT_MESSAGES = 60;
const CHAT_BUDGET = 8_000;
const MESSAGE_MAX = 500;

/** La sección de Driony que abre cada consulta; las que no están aquí son de la bandeja, que tiene todo el equipo. */
const SECTION_OF: Record<string, PermissionSection> = {
  open_deals: "pipeline",
  sales_results: "dashboard",
  products: "products",
  search_knowledge: "knowledge",
};

const NAMES = ["my_day", "read_conversation", "open_deals", "sales_results", "products", "search_knowledge"] as const;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
const money = (value: unknown, currency: string) => (value === null || value === undefined ? null : `${Number(value)} ${currency}`);
const int = (raw: unknown, fallback: number, min: number, max: number) => {
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && raw !== undefined && raw !== null && raw !== "" ? Math.min(max, Math.max(min, n)) : fallback;
};

/** Suma por moneda: nunca se mezclan dólares con soles. */
function addValue(acc: Record<string, number>, value: unknown, currency: string): void {
  if (value === null || value === undefined) return;
  acc[currency] = (acc[currency] ?? 0) + Number(value);
}

const SCOPE_ARG = {
  type: "string",
  enum: ["mio", "equipo"],
  description:
    "«mio»: lo de la persona que pregunta (y lo que nadie tiene asignado). «equipo»: todo lo que esa persona puede ver. Si no se indica: «mio» para un vendedor, «equipo» para un administrador. Para un administrador, «tengo» o «mis» suelen referirse a la empresa: usa «mio» solo si pide lo que lleva él mismo.",
};

/**
 * Las consultas de ventas del copiloto: qué atender hoy, leer un chat, las
 * oportunidades abiertas, los resultados, el catálogo y el conocimiento.
 *
 * TODAS leen y ninguna escribe ni envía: el copiloto recomienda y redacta, la
 * persona decide. Y ninguna se sale del alcance de quien pregunta: cada
 * consulta de chats, contactos, oportunidades o citas lleva sus condiciones
 * (CopilotViewer), y el teléfono va enmascarado si no puede verlo.
 */
@Injectable()
export class CopilotSalesTools {
  constructor(
    private readonly prisma: PrismaService,
    private readonly knowledge: KnowledgeService,
  ) {}

  has(name: string): boolean {
    return (NAMES as readonly string[]).includes(name);
  }

  private allowed(name: string, viewer: CopilotViewer): boolean {
    const section = SECTION_OF[name];
    return !section || viewer.perms.sections[section];
  }

  definitions(viewer: CopilotViewer): LlmTool[] {
    const all: LlmTool[] = [
      {
        name: "my_day",
        description:
          "Qué atender ahora (para un administrador, de todo el equipo; cada chat dice a quién está asignado): un resumen con los totales y, de cada grupo, lo más urgente: chats que esperan respuesta (lo más antiguo primero), ventanas de 24 h de WhatsApp a punto de cerrarse, chats que la IA pasó a una persona, oportunidades abiertas sin mensajes en días y citas de las próximas 48 h. Úsalo para «¿a quién le escribo?», «¿qué tengo pendiente?» o «¿cómo está la bandeja?».",
        // Un administrador lleva la bandeja de todo el equipo: «lo mío» le escondería casi todo.
        input_schema: viewer.isAdmin
          ? { type: "object", properties: {}, additionalProperties: false }
          : { type: "object", properties: { alcance: SCOPE_ARG }, additionalProperties: false },
      },
      {
        name: "read_conversation",
        description:
          "Lee un chat: quién es el cliente, lo que la IA recuerda de él, sus oportunidades, las notas del equipo, si la ventana de 24 h sigue abierta y los últimos mensajes. Úsalo antes de aconsejar qué responder o cómo cerrar. El id viene en los enlaces /?c=<id> y en el chat que la persona tiene abierto.",
        input_schema: {
          type: "object",
          properties: { conversationId: { type: "string", description: "Id de la conversación" } },
          required: ["conversationId"],
          additionalProperties: false,
        },
      },
      {
        name: "open_deals",
        description:
          `Oportunidades abiertas del embudo: cuántas y cuánto valen por etapa, y la lista (las de más valor primero) con su contacto, responsable, días en la etapa y cuándo fue el último mensaje. Con diasSinMovimiento, la lista y «sinMovimiento» son solo las paradas. Para «paradas», «estancadas», «sin movimiento» o «frías», usa diasSinMovimiento: ${STALLED_DAYS} (el mismo criterio de my_day), salvo que la persona diga otro plazo.`,
        input_schema: {
          type: "object",
          properties: {
            alcance: SCOPE_ARG,
            embudo: { type: "string", description: "Nombre del embudo, si solo interesa uno" },
            diasSinMovimiento: { type: "integer", minimum: 1, maximum: 365, description: "Solo las que llevan al menos estos días sin mensajes" },
          },
          additionalProperties: false,
        },
      },
      {
        name: "sales_results",
        description:
          "Resultados de ventas de un periodo: oportunidades ganadas y su valor, perdidas y por qué, tasa de cierre, días que tarda en cerrarse una venta, oportunidades nuevas, y la comparación con el periodo anterior. Con alcance «equipo», también por vendedor.",
        input_schema: {
          type: "object",
          properties: {
            dias: { type: "integer", minimum: 1, maximum: 180, description: "Días hacia atrás; por defecto 30" },
            alcance: SCOPE_ARG,
          },
          additionalProperties: false,
        },
      },
      {
        name: "products",
        description:
          "Catálogo de productos y servicios: precio de hoy, precio normal y hasta cuándo vale el descuento si lo hay, precios en otras monedas, descripción y sus datos (duración, talla…). Consúltalo antes de decir un precio o armar una oferta.",
        input_schema: {
          type: "object",
          properties: { query: { type: "string", description: "Nombre, parte del nombre o SKU; vacío para listar el catálogo" } },
          additionalProperties: false,
        },
      },
      {
        name: "search_knowledge",
        description:
          "Busca en el conocimiento del negocio (políticas, condiciones, envíos, garantías, preguntas frecuentes): lo mismo que usa el agente de IA para responder a los clientes.",
        input_schema: {
          type: "object",
          properties: { query: { type: "string", description: "Lo que se quiere saber" } },
          required: ["query"],
          additionalProperties: false,
        },
      },
    ];
    return all.filter((t) => this.allowed(t.name, viewer));
  }

  /** Cómo se le enseña a la persona lo que se consultó. */
  label(name: string, input: Record<string, unknown>): string {
    const q = String(input.query ?? "").trim().slice(0, 40);
    switch (name) {
      case "my_day":
        return "Qué atender hoy";
      case "read_conversation":
        return "El chat con el cliente";
      case "open_deals":
        return "Oportunidades abiertas";
      case "sales_results":
        return "Resultados de ventas";
      case "products":
        return q ? `Productos: «${q}»` : "Catálogo de productos";
      case "search_knowledge":
        return q ? `Conocimiento: «${q}»` : "Conocimiento del negocio";
      default:
        return name;
    }
  }

  run(name: string, input: Record<string, unknown>, viewer: CopilotViewer): Promise<unknown> | unknown {
    if (!this.allowed(name, viewer)) {
      return `No tienes acceso a ${SECTION_LABELS[SECTION_OF[name]!].toLowerCase()} en Driony: pídeselo a un administrador.`;
    }
    switch (name) {
      case "my_day":
        return this.myDay(input, viewer);
      case "read_conversation":
        return this.readConversation(String(input.conversationId ?? ""), viewer);
      case "open_deals":
        return this.openDeals(input, viewer);
      case "sales_results":
        return this.salesResults(input, viewer);
      case "products":
        return this.products(String(input.query ?? ""), viewer);
      case "search_knowledge":
        return this.searchKnowledge(String(input.query ?? ""));
      default:
        return `La herramienta ${name} no existe.`;
    }
  }

  // ── Alcance ─────────────────────────────────────────────────

  /** «Lo mío» o todo lo que puede ver: lo que pidió o, si no dijo, según quién pregunta. */
  private mine(input: Record<string, unknown>, viewer: CopilotViewer): boolean {
    if (input.alcance === "equipo") return false;
    if (input.alcance === "mio") return true;
    return !viewer.isAdmin;
  }

  private scopeText(mine: boolean): string {
    return mine ? "lo tuyo y lo que nadie tiene asignado" : "todo lo que puedes ver";
  }

  private convScope(viewer: CopilotViewer, mine: boolean): Prisma.ConversationWhereInput[] {
    const and: Prisma.ConversationWhereInput[] = [];
    if (viewer.conversationWhere) and.push(viewer.conversationWhere);
    if (mine) and.push({ OR: [{ assignedAgentId: viewer.userId }, { assignedAgentId: null }] });
    return and;
  }

  /** Oportunidades de los contactos que ve; «las mías», las que lleva o las de sus chats sin responsable. */
  private dealScope(viewer: CopilotViewer, mine: boolean): Prisma.DealWhereInput[] {
    const and: Prisma.DealWhereInput[] = [];
    if (viewer.contactWhere) and.push({ contact: viewer.contactWhere });
    if (mine) {
      and.push({
        OR: [
          { ownerId: viewer.userId },
          { ownerId: null, contact: { conversations: { some: { assignedAgentId: viewer.userId } } } },
        ],
      });
    }
    return and;
  }

  /** El chat más reciente del contacto que esta persona puede abrir, para enlazarlo. */
  private chatOf(viewer: CopilotViewer) {
    return {
      where: viewer.conversationWhere ?? {},
      orderBy: { lastMessageAt: "desc" as const },
      take: 1,
      select: { id: true },
    };
  }

  // ── Qué atender hoy ─────────────────────────────────────────
  private async myDay(input: Record<string, unknown>, viewer: CopilotViewer) {
    // Para un administrador, siempre todo el equipo: cada chat dice a quién está asignado.
    const mine = !viewer.isAdmin && this.mine(input, viewer);
    const now = Date.now();
    const scope = this.convScope(viewer, mine);
    const live = { status: { not: "CLOSED" as const } };

    const convSelect = {
      id: true,
      channelKind: true,
      aiMode: true,
      lastInboundAt: true,
      windowExpiresAt: true,
      handoffAt: true,
      handoffReason: true,
      assignedAgent: { select: { name: true, email: true } },
      contact: {
        select: {
          name: true,
          phone: true,
          deals: {
            where: OPEN_DEAL,
            orderBy: { createdAt: "desc" as const },
            take: 1,
            select: { title: true, value: true, currency: true, stage: { select: { name: true } } },
          },
        },
      },
      messages: {
        where: { direction: "INBOUND" as const },
        orderBy: { createdAt: "desc" as const },
        take: 1,
        select: { type: true, content: true, transcript: true, note: true },
      },
    } satisfies Prisma.ConversationSelect;

    const waitingWhere: Prisma.ConversationWhereInput = { AND: [...scope, { ...live, awaitingReply: true }] };
    const stalledWhere: Prisma.DealWhereInput = {
      AND: [
        ...this.dealScope(viewer, mine),
        {
          ...OPEN_DEAL,
          contact: { OR: [{ lastMessageAt: { lt: new Date(now - STALLED_DAYS * DAY) } }, { lastMessageAt: null }] },
        },
      ],
    };
    const [waiting, waitingTotal, closing, handoffs, stalled, bookings, stalledTotal] = await Promise.all([
      this.prisma.conversation.findMany({ where: waitingWhere, orderBy: { lastInboundAt: "asc" }, take: 15, select: convSelect }),
      this.prisma.conversation.count({ where: waitingWhere }),
      // Ya se le respondió y no contestó: antes de que se cierre la ventana aún se le puede escribir libre.
      this.prisma.conversation.findMany({
        where: {
          AND: [
            ...scope,
            {
              ...live,
              awaitingReply: false,
              channelKind: "whatsapp",
              windowExpiresAt: { gt: new Date(now), lt: new Date(now + WINDOW_SOON_HOURS * HOUR) },
              contact: { deals: { some: OPEN_DEAL } },
            },
          ],
        },
        orderBy: { windowExpiresAt: "asc" },
        take: 10,
        select: convSelect,
      }),
      this.prisma.conversation.findMany({
        where: { AND: [...scope, { ...live, handoffAt: { not: null } }] },
        orderBy: { handoffAt: "desc" },
        take: 10,
        select: convSelect,
      }),
      this.prisma.deal.findMany({
        where: stalledWhere,
        orderBy: [{ value: { sort: "desc", nulls: "last" } }, { stageEnteredAt: "asc" }],
        take: 10,
        select: {
          title: true,
          value: true,
          currency: true,
          stageEnteredAt: true,
          owner: { select: { name: true, email: true } },
          stage: { select: { name: true, pipeline: { select: { name: true } } } },
          contact: { select: { name: true, phone: true, lastMessageAt: true, conversations: this.chatOf(viewer) } },
        },
      }),
      this.prisma.booking.findMany({
        where: {
          AND: [
            ...(viewer.contactWhere ? [{ contact: viewer.contactWhere }] : []),
            ...(mine ? [{ OR: [{ userId: viewer.userId }, { userId: null }] }] : []),
            { status: "CONFIRMED", startAt: { gte: new Date(now), lt: new Date(now + 2 * DAY) } },
          ],
        },
        orderBy: { startAt: "asc" },
        take: 10,
        select: {
          startAt: true,
          serviceName: true,
          conversationId: true,
          contact: { select: { name: true, phone: true } },
          user: { select: { name: true, email: true } },
        },
      }),
      this.prisma.deal.count({ where: stalledWhere }),
    ]);

    type Conv = (typeof waiting)[number];
    const chat = (c: Conv) => {
      const deal = c.contact.deals[0];
      const last = c.messages[0];
      return {
        contacto: contactLabel(viewer, c.contact),
        enlace: `/?c=${c.id}`,
        espera: ago(c.lastInboundAt, now),
        ultimoMensaje: last ? clip(MediaUnderstandingService.historyTextOf(last), 200) : null,
        asignadoA: personLabel(c.assignedAgent),
        canal: c.channelKind,
        respondeLaIA: c.aiMode === "AUTOPILOT",
        ventana: replyWindow(c, now),
        oportunidad: deal ? [deal.title, deal.stage.name, money(deal.value, deal.currency)].filter(Boolean).join(" · ") : null,
      };
    };

    // Los totales primero: la lista es corta y, sin ellos, la respuesta se queda en cinco nombres.
    const upTo = (list: unknown[], max: number) => (list.length >= max ? `${max} o más` : String(list.length));
    const one = (n: number | string) => n === 1 || n === "1";
    const resumen =
      [
        waitingTotal
          ? `${waitingTotal} ${one(waitingTotal) ? "chat espera" : "chats esperan"} respuesta${waiting[0]?.lastInboundAt ? ` (el que más, ${ago(waiting[0].lastInboundAt, now)})` : ""}`
          : "Ningún chat espera respuesta",
        `${upTo(closing, 10)} ${one(upTo(closing, 10)) ? "ventana de WhatsApp se cierra" : "ventanas de WhatsApp se cierran"} en menos de ${WINDOW_SOON_HOURS} h`,
        `${upTo(handoffs, 10)} ${one(upTo(handoffs, 10)) ? "chat" : "chats"} que la IA pasó a una persona`,
        `${stalledTotal} ${one(stalledTotal) ? "oportunidad abierta" : "oportunidades abiertas"} con ${STALLED_DAYS} días o más sin mensajes`,
        `${upTo(bookings, 10)} ${one(upTo(bookings, 10)) ? "cita" : "citas"} en las próximas 48 h`,
      ].join("; ") + ".";

    return {
      alcance: this.scopeText(mine),
      ahora: localTime(new Date(now), viewer.timeZone),
      resumen,
      esperanRespuesta: { total: waitingTotal, lista: waiting.map(chat) },
      ventanasQueSeCierran: closing.map(chat),
      pasadosPorLaIA: handoffs.map((c) => ({ ...chat(c), cuando: ago(c.handoffAt, now), motivo: c.handoffReason })),
      oportunidadesSinMovimiento: stalled.map((d) => ({
        titulo: d.title,
        contacto: contactLabel(viewer, d.contact),
        embudo: d.stage.pipeline.name,
        etapa: d.stage.name,
        valor: money(d.value, d.currency),
        responsable: personLabel(d.owner),
        diasEnEtapa: daysSince(d.stageEnteredAt, now),
        ultimoMensaje: ago(d.contact.lastMessageAt, now) ?? "nunca",
        enlace: d.contact.conversations[0] ? `/?c=${d.contact.conversations[0].id}` : null,
      })),
      citasProximas: bookings.map((b) => ({
        cuando: localTime(b.startAt, viewer.timeZone),
        servicio: b.serviceName,
        contacto: contactLabel(viewer, b.contact),
        con: personLabel(b.user),
        enlace: b.conversationId ? `/?c=${b.conversationId}` : null,
      })),
      nota: `Sin movimiento = ${STALLED_DAYS} días o más sin mensajes. Las ventanas son las que se cierran en menos de ${WINDOW_SOON_HOURS} h con una oportunidad abierta. «ultimoMensaje» es lo que el cliente escribió hace lo que dice «espera»: si dice «hoy» o «mañana», habla de ese día, no de hoy.`,
    };
  }

  // ── Leer un chat ────────────────────────────────────────────
  private async readConversation(rawId: string, viewer: CopilotViewer) {
    const id = rawId.trim();
    if (!id) return "Falta el id de la conversación: viene en los enlaces /?c=<id>.";
    const now = Date.now();
    const conv = await this.prisma.conversation.findFirst({
      where: { id, ...(viewer.conversationWhere ? { AND: [viewer.conversationWhere] } : {}) },
      select: {
        id: true,
        status: true,
        channelKind: true,
        aiMode: true,
        awaitingReply: true,
        windowExpiresAt: true,
        handoffReason: true,
        assignedAgent: { select: { name: true, email: true } },
        contact: {
          select: {
            name: true,
            phone: true,
            aiMemory: true,
            source: { select: { name: true } },
            tags: { select: { tag: { select: { name: true } } } },
            deals: {
              orderBy: { createdAt: "desc" },
              take: 5,
              select: {
                title: true,
                value: true,
                currency: true,
                discardedAt: true,
                lostReason: true,
                stageEnteredAt: true,
                stage: { select: { name: true, isWon: true, isLost: true, pipeline: { select: { name: true } } } },
              },
            },
          },
        },
        notes: { orderBy: { createdAt: "desc" }, take: 8, select: { body: true, createdAt: true, author: { select: { name: true } } } },
        bookings: {
          where: { status: "CONFIRMED", startAt: { gte: new Date(now) } },
          orderBy: { startAt: "asc" },
          take: 3,
          select: { startAt: true, serviceName: true },
        },
        messages: {
          orderBy: { createdAt: "desc" },
          take: CHAT_MESSAGES,
          select: { direction: true, author: true, type: true, content: true, transcript: true, note: true, createdAt: true },
        },
      },
    });
    // Fuera de su alcance es, para esta persona, como si no existiera.
    if (!conv) return "No encontré esa conversación, o no está en tu alcance.";

    // Del más nuevo hacia atrás hasta llenar lo que cabe: lo último es lo que hay que responder.
    const lines: string[] = [];
    let used = 0;
    for (const m of conv.messages) {
      const who = m.direction === "INBOUND" ? "Cliente" : m.author === "AI" ? "IA" : "Equipo";
      const body = clip(MediaUnderstandingService.historyTextOf(m).replace(/\s*\n\s*/g, " / "), MESSAGE_MAX);
      const line = `[${localTime(m.createdAt, viewer.timeZone)}] ${who}: ${body}`;
      if (lines.length && used + line.length > CHAT_BUDGET) break;
      lines.push(line);
      used += line.length;
    }
    const partial = lines.length < conv.messages.length || conv.messages.length === CHAT_MESSAGES;
    const ct = conv.contact;
    // «Hoy en la tarde» escrito hace dos días no es hoy: el modelo lo repite si no se le dice.
    const lastInbound = conv.messages.find((m) => m.direction === "INBOUND");
    const otherDay = lastInbound && dayKey(lastInbound.createdAt, viewer.timeZone) !== dayKey(new Date(now), viewer.timeZone);

    return {
      enlace: `/?c=${conv.id}`,
      cliente: {
        nombre: ct.name,
        telefono: phoneFor(viewer, ct.phone),
        fuente: ct.source?.name ?? null,
        etiquetas: ct.tags.map((t) => t.tag.name),
        memoria: memoryText(ct.aiMemory) || null,
      },
      estado: {
        situacion: conv.status === "CLOSED" ? "cerrada" : conv.status === "PENDING" ? "pendiente" : "abierta",
        canal: conv.channelKind,
        asignadaA: personLabel(conv.assignedAgent),
        ia: conv.aiMode === "AUTOPILOT" ? "responde sola" : conv.aiMode === "COPILOT" ? "sugiere, no envía" : "apagada",
        esperaRespuesta: conv.awaitingReply,
        ventana: replyWindow(conv, now),
        motivoPaseAHumano: conv.handoffReason,
      },
      oportunidades: ct.deals.map((d) => ({
        titulo: d.title,
        embudo: d.stage.pipeline.name,
        etapa: d.stage.name,
        estado: d.discardedAt ? "descartada" : d.stage.isWon ? "ganada" : d.stage.isLost ? `perdida${d.lostReason ? `: ${d.lostReason}` : ""}` : "abierta",
        valor: money(d.value, d.currency),
        diasEnEtapa: daysSince(d.stageEnteredAt, now),
      })),
      notasDelEquipo: conv.notes.map((n) => `${n.author.name ?? "Equipo"}: ${clip(n.body, 300)}`),
      citas: conv.bookings.map((b) => `${b.serviceName}, ${localTime(b.startAt, viewer.timeZone)}`),
      mensajes: lines.reverse().join("\n") || "(sin mensajes)",
      ...(otherDay
        ? {
            fechaDelCliente: this.clientDays(
              lastInbound.createdAt,
              MediaUnderstandingService.historyTextOf(lastInbound),
              now,
              viewer.timeZone,
            ),
          }
        : {}),
      ...(partial ? { nota: `Solo los últimos ${lines.length} mensajes: el chat es más largo.` } : {}),
    };
  }

  /**
   * Cuándo escribió el cliente frente a hoy, con los días de por medio en lista: el
   * modelo repite «hoy en la tarde» de hace dos días o da por pasado «el sábado» que
   * aún no llega si tiene que sacar la cuenta él.
   */
  private clientDays(wrote: Date, text: string, now: number, timeZone: string): string {
    const clock = new Intl.DateTimeFormat("es", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(now));
    const today = dayKey(new Date(now), timeZone);
    const days: string[] = [];
    let last = "";
    // De 12 en 12 horas: así no se salta ni repite un día por la hora o por un cambio de horario.
    for (let t = wrote.getTime(); days.length < 9; t += DAY / 2) {
      const d = new Date(Math.min(t, now));
      const key = dayKey(d, timeZone);
      if (key === last) continue;
      last = key;
      const label = localDate(d, timeZone);
      if (key === today) {
        days.push(`${label} (hoy; ahora son las ${clock})`);
        break;
      }
      days.push(days.length === 0 ? `${label} (cuando escribió)` : label);
    }
    const list =
      days.length < 9
        ? `Los días desde entonces: ${days.join(" · ")}.`
        : `Escribió el ${localDate(wrote, timeZone)}; hoy es ${localDate(new Date(now), timeZone)} y son las ${clock}.`;
    const words = clientDayWords(text, wrote, now, timeZone);
    return (
      `El cliente escribió por última vez ${ago(wrote, now)}, otro día. ${list} ` +
      (words.length ? `En su último mensaje, ya puesto en fecha: ${words.join("; ")}. ` : "") +
      "Lo que dijo con «hoy», «mañana», «esta tarde» o un día con nombre («el sábado») se cuenta desde el día en que escribió, no desde hoy. " +
      "Si ya pasó, no lo repitas como si fuera hoy y propón un día y una hora nuevos; si es hoy más tarde o un día que aún no llega, sigue en pie."
    );
  }

  // ── Oportunidades abiertas ──────────────────────────────────
  private async openDeals(input: Record<string, unknown>, viewer: CopilotViewer) {
    const mine = this.mine(input, viewer);
    const now = Date.now();
    const stalledDays = int(input.diasSinMovimiento, 0, 1, 365);
    const pipeline = String(input.embudo ?? "").trim().slice(0, 80);
    const MAX = 500;

    const rows = await this.prisma.deal.findMany({
      where: {
        AND: [
          ...this.dealScope(viewer, mine),
          {
            discardedAt: null,
            stage: {
              isWon: false,
              isLost: false,
              ...(pipeline ? { pipeline: { name: { contains: pipeline, mode: "insensitive" as const } } } : {}),
            },
          },
        ],
      },
      orderBy: [{ value: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      take: MAX,
      select: {
        title: true,
        value: true,
        currency: true,
        stageEnteredAt: true,
        owner: { select: { name: true, email: true } },
        stage: { select: { name: true, order: true, pipeline: { select: { name: true } } } },
        contact: { select: { name: true, phone: true, lastMessageAt: true, conversations: this.chatOf(viewer) } },
      },
    });

    const stages = new Map<string, { embudo: string; etapa: string; order: number; oportunidades: number; valor: Record<string, number> }>();
    for (const d of rows) {
      const key = `${d.stage.pipeline.name}\u0000${d.stage.name}`;
      const s = stages.get(key) ?? { embudo: d.stage.pipeline.name, etapa: d.stage.name, order: d.stage.order, oportunidades: 0, valor: {} };
      s.oportunidades += 1;
      addValue(s.valor, d.value, d.currency);
      stages.set(key, s);
    }

    const cutoff = now - stalledDays * DAY;
    const list = rows
      .filter((d) => !stalledDays || !d.contact.lastMessageAt || d.contact.lastMessageAt.getTime() <= cutoff)
      .sort((a, b) => Number(b.value ?? -1) - Number(a.value ?? -1));
    const stalledValue: Record<string, number> = {};
    if (stalledDays) for (const d of list) addValue(stalledValue, d.value, d.currency);

    // A nombre de un administrador suele haber poco o nada: que eso no se lea como «la empresa no tiene».
    const team = mine && viewer.isAdmin ? await this.teamOpenDeals(viewer, pipeline, stalledDays ? cutoff : null) : null;
    const notes: string[] = [];
    if (team && team.abiertas > rows.length) {
      notes.push(
        `Esto es lo que lleva quien pregunta y lo que nadie tiene asignado. En todo el equipo hay ${team.abiertas} abiertas${
          stalledDays ? `, ${team.sinMovimiento} de ellas con ${stalledDays} días o más sin mensajes` : ""
        }: dilo, y si pregunta por la empresa, consulta con alcance «equipo».`,
      );
    }
    if (list.length > 20) notes.push(`Se muestran 20 de ${list.length}, las de más valor.`);

    return {
      alcance: this.scopeText(mine),
      abiertas: {
        total: rows.length,
        porEtapa: [...stages.values()]
          .sort((a, b) => a.embudo.localeCompare(b.embudo) || a.order - b.order)
          .map(({ order: _order, ...s }) => s),
      },
      ...(stalledDays
        ? { sinMovimiento: { criterio: `${stalledDays} días o más sin mensajes`, total: list.length, valor: stalledValue } }
        : {}),
      lista: list.slice(0, 20).map((d) => ({
        titulo: d.title,
        contacto: contactLabel(viewer, d.contact),
        embudo: d.stage.pipeline.name,
        etapa: d.stage.name,
        valor: money(d.value, d.currency),
        responsable: personLabel(d.owner),
        diasEnEtapa: daysSince(d.stageEnteredAt, now),
        ultimoMensaje: ago(d.contact.lastMessageAt, now) ?? "nunca",
        enlace: d.contact.conversations[0] ? `/?c=${d.contact.conversations[0].id}` : null,
      })),
      ...(team && team.abiertas > rows.length ? { enElEquipo: stalledDays ? team : { abiertas: team.abiertas } } : {}),
      ...(notes.length ? { nota: notes.join(" ") } : {}),
      ...(rows.length === MAX ? { aviso: `Hay más de ${MAX} oportunidades abiertas: los totales son de las ${MAX} de más valor.` } : {}),
    };
  }

  /** Lo abierto de todo el equipo que esta persona ve (y lo parado, si se pidió), sin el filtro de «lo mío». */
  private async teamOpenDeals(viewer: CopilotViewer, pipeline: string, stalledBefore: number | null) {
    const open: Prisma.DealWhereInput = {
      discardedAt: null,
      stage: {
        isWon: false,
        isLost: false,
        ...(pipeline ? { pipeline: { name: { contains: pipeline, mode: "insensitive" as const } } } : {}),
      },
    };
    const scope = this.dealScope(viewer, false);
    const [abiertas, sinMovimiento] = await Promise.all([
      this.prisma.deal.count({ where: { AND: [...scope, open] } }),
      stalledBefore === null
        ? Promise.resolve(0)
        : this.prisma.deal.count({
            where: {
              AND: [
                ...scope,
                { ...open, contact: { OR: [{ lastMessageAt: { lte: new Date(stalledBefore) } }, { lastMessageAt: null }] } },
              ],
            },
          }),
    ]);
    return { abiertas, sinMovimiento };
  }

  // ── Resultados ──────────────────────────────────────────────
  private async salesResults(input: Record<string, unknown>, viewer: CopilotViewer) {
    const mine = this.mine(input, viewer);
    const days = int(input.dias, 30, 1, 180);
    const now = Date.now();
    const from = new Date(now - days * DAY);
    const prevFrom = new Date(now - 2 * days * DAY);
    const scope = this.dealScope(viewer, mine);

    // Un solo viaje para los dos periodos: el actual y el anterior, con el que se compara.
    const [closed, created, openNow] = await Promise.all([
      this.prisma.deal.findMany({
        where: { AND: [...scope, { closedAt: { gte: prevFrom }, discardedAt: null }] },
        take: 5000,
        select: {
          value: true,
          currency: true,
          lostReason: true,
          closedAt: true,
          createdAt: true,
          ownerId: true,
          owner: { select: { name: true, email: true } },
          stage: { select: { isWon: true, isLost: true } },
        },
      }),
      this.prisma.deal.count({ where: { AND: [...scope, { createdAt: { gte: from } }] } }),
      this.prisma.deal.count({ where: { AND: [...scope, OPEN_DEAL] } }),
    ]);

    const totals = () => ({ won: 0, wonValue: {} as Record<string, number>, lost: 0 });
    const cur = totals();
    const prev = totals();
    const reasons = new Map<string, number>();
    const sellers = new Map<string, { vendedor: string; ganadas: number; valor: Record<string, number>; perdidas: number }>();
    let closeDays = 0;

    for (const d of closed) {
      if (!d.closedAt || (!d.stage.isWon && !d.stage.isLost)) continue;
      const current = d.closedAt.getTime() >= from.getTime();
      const t = current ? cur : prev;
      if (d.stage.isWon) {
        t.won += 1;
        addValue(t.wonValue, d.value, d.currency);
      } else t.lost += 1;
      if (!current) continue;

      const key = d.ownerId ?? "";
      const s = sellers.get(key) ?? { vendedor: personLabel(d.owner) ?? "Sin responsable", ganadas: 0, valor: {}, perdidas: 0 };
      if (d.stage.isWon) {
        s.ganadas += 1;
        addValue(s.valor, d.value, d.currency);
        closeDays += (d.closedAt.getTime() - d.createdAt.getTime()) / DAY;
      } else {
        s.perdidas += 1;
        const reason = d.lostReason?.trim() || "Sin motivo";
        reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      }
      sellers.set(key, s);
    }

    const decided = cur.won + cur.lost;
    // Como en las oportunidades: «cómo voy» de un administrador no debe quedarse en un cero engañoso.
    let team: { ganadas: number; perdidas: number } | null = null;
    if (mine && viewer.isAdmin) {
      const teamScope = this.dealScope(viewer, false);
      const period = { closedAt: { gte: from }, discardedAt: null };
      const [ganadas, perdidas] = await Promise.all([
        this.prisma.deal.count({ where: { AND: [...teamScope, { ...period, stage: { isWon: true } }] } }),
        this.prisma.deal.count({ where: { AND: [...teamScope, { ...period, stage: { isLost: true } }] } }),
      ]);
      if (ganadas + perdidas > decided) team = { ganadas, perdidas };
    }
    return {
      periodo: `últimos ${days} días`,
      alcance: mine ? "tus oportunidades" : "todo lo que puedes ver",
      ganadas: { cantidad: cur.won, valor: cur.wonValue },
      perdidas: {
        cantidad: cur.lost,
        motivos: [...reasons.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([motivo, veces]) => ({ motivo, veces })),
      },
      // Sin cierres no hay tasa: mejor nada que un 0 % que no significa nada.
      tasaDeCierre: decided ? `${Math.round((cur.won / decided) * 100)} %` : null,
      diasPromedioParaCerrar: cur.won ? Math.round((closeDays / cur.won) * 10) / 10 : null,
      oportunidadesNuevas: created,
      abiertasAhora: openNow,
      periodoAnterior: { ganadas: { cantidad: prev.won, valor: prev.wonValue }, perdidas: prev.lost },
      ...(team
        ? {
            enElEquipo: team,
            nota: `Esto es lo de quien pregunta. En el mismo periodo el equipo ganó ${team.ganadas} y perdió ${team.perdidas}: dilo, y si pregunta por la empresa, consulta con alcance «equipo».`,
          }
        : {}),
      ...(mine
        ? {}
        : {
            porVendedor: [...sellers.values()].sort((a, b) => b.ganadas - a.ganadas || a.perdidas - b.perdidas).slice(0, 12),
          }),
    };
  }

  // ── Catálogo ────────────────────────────────────────────────
  private async products(rawQuery: string, viewer: CopilotViewer) {
    const q = rawQuery.trim().slice(0, 80);
    const active = { isActive: true };
    const select = {
      name: true,
      sku: true,
      description: true,
      price: true,
      regularPrice: true,
      saleEndsAt: true,
      currency: true,
      attributes: true,
      prices: { select: { currency: true, amount: true, regularAmount: true } },
    } satisfies Prisma.ProductSelect;
    const like = (text: string) => ({ contains: text, mode: "insensitive" as const });
    const find = (where: Prisma.ProductWhereInput) =>
      this.prisma.product.findMany({ where, orderBy: { name: "asc" }, take: 12, select });

    const [fields, total] = await Promise.all([
      this.prisma.productField.findMany({ orderBy: { order: "asc" }, select: { key: true, label: true, unit: true } }),
      this.prisma.product.count({ where: active }),
    ]);

    let rows = await find(q ? { ...active, OR: [{ name: like(q) }, { sku: like(q) }, { description: like(q) }] } : active);
    // «curso de excel avanzado» no está escrito así en ningún sitio: se prueba palabra por palabra.
    const words = q.split(/\s+/).filter((w) => w.length >= 3);
    if (q && !rows.length && words.length > 1) rows = await find({ ...active, OR: words.map((w) => ({ name: like(w) })) });

    if (q && !rows.length) {
      const names = await this.prisma.product.findMany({ where: active, orderBy: { name: "asc" }, take: 40, select: { name: true } });
      return {
        enCatalogo: total,
        productos: [],
        nota: `Ningún producto coincide con «${q}».`,
        catalogo: names.map((p) => p.name),
      };
    }

    return {
      enCatalogo: total,
      productos: rows.map((p) => {
        const onSale = p.regularPrice !== null && Number(p.regularPrice) > Number(p.price);
        const attrs = p.attributes && typeof p.attributes === "object" ? (p.attributes as Record<string, unknown>) : {};
        const data: Record<string, string> = {};
        for (const f of fields) {
          const v = attrs[f.key];
          if (v === null || v === undefined || v === "") continue;
          data[f.label] = `${Array.isArray(v) ? v.join(", ") : String(v)}${f.unit ? ` ${f.unit}` : ""}`;
        }
        return {
          nombre: p.name,
          sku: p.sku,
          precio: money(p.price, p.currency),
          ...(onSale ? { precioNormal: money(p.regularPrice, p.currency) } : {}),
          ...(onSale && p.saleEndsAt ? { descuentoHasta: localDate(p.saleEndsAt, viewer.timeZone) } : {}),
          otrosPrecios: p.prices.map((x) =>
            x.regularAmount !== null && Number(x.regularAmount) > Number(x.amount)
              ? `${money(x.amount, x.currency)} (normal ${money(x.regularAmount, x.currency)})`
              : `${money(x.amount, x.currency)}`,
          ),
          descripcion: p.description ? clip(p.description, 400) : null,
          datos: data,
        };
      }),
      ...(rows.length === 12 && total > 12 ? { nota: "Hay más productos: busca por nombre para afinar." } : {}),
    };
  }

  // ── Conocimiento ────────────────────────────────────────────
  private async searchKnowledge(rawQuery: string) {
    const q = rawQuery.trim().slice(0, 300);
    if (q.length < 2) return "Escribe qué quieres buscar en el conocimiento.";
    const hits = (await this.knowledge.search(q, 5)).filter(isRelevant);
    if (!hits.length) return `No hay nada en el conocimiento sobre «${q}».`;
    return { resultados: hits.map((h) => ({ documento: h.docTitle, texto: clip(h.content, 1500) })) };
  }
}
