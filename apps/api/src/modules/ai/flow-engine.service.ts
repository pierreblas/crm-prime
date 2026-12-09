import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import {
  AiMode,
  ConversationStatus,
  MessageAuthor,
  MessageType,
  contactCurrency,
  countryFromPhone,
  delayToMs,
  FLOW_RETRY_TEXT,
  formatBookingDay,
  interpolateVars,
  nextLocalTime,
  validateFlowAnswer,
  type FlowBranch,
  type FlowEdge,
  type FlowNode,
  type FlowRule,
  type FlowTrigger,
  type FlowTriggerType,
  templateVarCount,
  currentUtms,
  type UtmKey,
} from "@crm/shared";
import { isWithinHours } from "../../common/utils/business-hours";
import { containsLoosely, equalsLoosely, fold, startsLoosely } from "../../common/utils/fold";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { findOrOpenConversation, withContactLock } from "../../infra/prisma/contact-lock";
import { runAsActor } from "../../infra/tenant/actor";
import { currentOrgId } from "../../infra/tenant/tenant.context";
import { TenantService } from "../../infra/tenant/tenant.service";
import { QUEUE_FLOW } from "../../infra/queue/queue.constants";
import { MessagingService } from "../messaging/messaging.service";
import { EmailService } from "../email/email.service";
import { BookingsService } from "../bookings/bookings.service";
import { AutopilotService } from "./autopilot.service";
import { parseTriggers } from "./flow.service";
import { MediaUnderstandingService } from "./media-understanding.service";

const MAX_STEPS = 50; // cortafuegos anti-bucle

/**
 * Una pregunta o unos botones sin contestar en 24 h (la ventana de WhatsApp)
 * se dan por abandonados: lo que escriba el cliente después ya no se toma
 * como su respuesta y otros flujos pueden arrancar. Pulsar un botón de ese
 * mensaje sigue valiendo.
 */
const WAIT_TTL_MS = 24 * 60 * 60 * 1000;

type Vars = Record<string, string>;

/**
 * Las variables del contacto ({{nombre}}, {{telefono}} y sus campos) van en
 * una propiedad oculta de las variables del recorrido: los textos las leen,
 * pero no se guardan en la sesión (JSON solo copia lo visible) y se leen
 * frescas de la ficha en cada tramo.
 */
const CONTACT_VARS = Symbol("contactVars");

/** Estados del registro de un arranque que ya terminó. */
const RUN_ENDED = new Set(["completed", "silent", "handed_off", "stopped"]);

/** Lo que se le cuenta al registro (FlowRun) al guardar la sesión. */
interface RunUpdate {
  status?: "running" | "waiting" | "completed" | "silent" | "handed_off" | "stopped";
  lastNodeId?: string | null;
  note?: string;
}

/** Salidas que solo se toman en su caso: nunca hacen de salida normal. */
const SPECIAL_EXITS = new Set(["invalid", "error", "timeout", "none", "else"]);
/** Lo que se espera a una Petición HTTP antes de darla por fallida (no deja al motor colgado). */
const HTTP_TIMEOUT_MS = 15_000;
type WithContact = Vars & { [CONTACT_VARS]?: Vars };

type SessionState = { status: string; currentNodeId: string | null; updatedAt: Date };
/** Espera la respuesta del cliente (pregunta, botones, lista o carrusel). */
const waitsAnswer = (s: SessionState) => s.status === "running" && !!s.currentNodeId;
const waitIsFresh = (s: SessionState) => Date.now() - s.updatedAt.getTime() < WAIT_TTL_MS;
/** Bloques que esperan que elija una opción. */
const CHOICE_NODES = new Set(["buttons", "list", "carousel", "booking"]);

/** Lo último que escribió el contacto: texto y, si pulsó un botón, su id. */
interface Inbound {
  text: string;
  payload: string | null;
  /** El mensaje llegó tras un clic en un anuncio Click-to-WhatsApp. */
  fromAd?: boolean;
  /** Cuándo llegó. */
  at?: Date;
}

/** Todo lo que puede mirar una condición, cargado una vez por bloque. */
interface CondCtx {
  text: string;
  vars: Vars;
  contact: { name: string | null; phone: string; tags: string[]; sourceId: string | null; fields: Record<string, string> };
  convo: { status: string; assignedAgentId: string | null; channelId: string | null; aiMode: string };
  stageId: string | null;
  /** Valor de su oportunidad abierta, o null. */
  dealValue: number | null;
  /** Responsable de su oportunidad abierta, o null. */
  dealOwnerId: string | null;
  inboundCount: number;
  /** País por el prefijo del teléfono (código ISO), o null si no se reconoce. */
  country: string | null;
  /** El anuncio de Meta por el que llegó a esta conversación, o null. */
  ad: { id: string | null; text: string } | null;
}

// Qué decir cuando la respuesta no pasa la validación: FLOW_RETRY_TEXT (compartido con el simulador).
const RETRY_TEXT = FLOW_RETRY_TEXT;

/**
 * Motor de ejecución de flujos visuales. Recorre el grafo (nodos + aristas)
 * por cada conversación, manteniendo el estado en FlowSession:
 *  - envía mensajes, hace preguntas (y espera la respuesta), ramifica por
 *    condición y ejecuta acciones (IA, handoff, etiqueta, mover deal).
 * Tiene prioridad sobre el autopilot mientras la sesión está activa.
 */
@Injectable()
export class FlowEngineService {
  private readonly logger = new Logger("FlowEngine");

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly messaging: MessagingService,
    private readonly autopilot: AutopilotService,
    @InjectQueue(QUEUE_FLOW) private readonly flowQueue: Queue,
    private readonly events: EventEmitter2,
    private readonly email: EmailService,
    // Global (BookingsModule): consultar horarios y reservar desde «Agendar cita».
    @Optional() private readonly bookings?: BookingsService,
  ) {}

  // ── Conversación nueva: ¿arranca un flujo "al iniciar"? ─────
  async onCreated(conversationId: string, messageId?: string): Promise<boolean> {
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { contact: true },
    });
    // Responde a un mensaje del cliente: la baja no lo frena (sí los flujos programados).
    if (!convo) return false;
    const text = await this.lastInboundText(conversationId, messageId);
    const ctx = () => this.condCtx(conversationId, text, {});

    // Nace desde un anuncio Click-to-WhatsApp: ese disparador va primero.
    if (convo.referral) {
      const ad = await this.firstPassing(await this.candidates(convo.channelId, "ad_click"), ctx);
      if (ad) {
        await this.startFlow(ad.flow, conversationId, text);
        return true;
      }
    }

    // El primer mensaje trae una palabra clave («promo», el texto de un enlace
    // wa.me): manda su flujo, que es más concreto que el «al iniciar».
    const keyword = await this.keywordHit(convo.channelId, text, ctx);
    const hit = keyword ?? (await this.firstPassing(await this.candidates(convo.channelId, "conversation_start"), ctx));
    if (!hit) return false;
    await this.startFlow(hit.flow, conversationId, text);
    return true;
  }

  // ── Disparadores por eventos del CRM (no por un mensaje) ────
  /** Lead nuevo: de un formulario de Meta Lead Ads, o por webhook/API. */
  async onLead(
    contactId: string,
    via: "meta" | "webhook" | "api",
    form: { formName: string | null; formId: string | null },
  ): Promise<void> {
    const type: FlowTriggerType = via === "meta" ? "meta_lead" : "lead_webhook";
    await this.onContactEvent(contactId, type, (t) => {
      if (type !== "meta_lead" || t.config.forms.length === 0) return true;
      const wanted = t.config.forms.map((x) => x.toLowerCase());
      return [form.formName, form.formId].some((v) => !!v && wanted.includes(v.toLowerCase()));
    });
  }

  async onTagAdded(contactId: string, tag: string): Promise<void> {
    await this.onContactEvent(contactId, "tag_added", (t) => tagMatches(t, tag), { tag });
  }

  async onTagRemoved(contactId: string, tag: string): Promise<void> {
    await this.onContactEvent(contactId, "tag_removed", (t) => tagMatches(t, tag), { tag });
  }

  async onDealStage(contactId: string, stageId: string): Promise<void> {
    await this.onContactEvent(
      contactId,
      "deal_stage",
      (t) => t.config.stageIds.length === 0 || t.config.stageIds.includes(stageId),
      { stageId },
    );
  }

  /** Cambió el responsable de su oportunidad (a mano, en bloque, la IA). */
  async onOwnerChanged(contactId: string, ownerId: string | null): Promise<void> {
    await this.onContactEvent(contactId, "owner_changed", () => true, { ownerId });
  }

  /** Llamada telefónica que nadie contestó: p. ej. escribirle por WhatsApp. */
  async onMissedCall(contactId: string): Promise<void> {
    await this.onContactEvent(contactId, "missed_call", () => true);
  }

  /** Se le reservó o canceló una cita (a mano, por la IA o por el enlace). */
  async onBooking(contactId: string, type: "booking_created" | "booking_cancelled"): Promise<void> {
    await this.onContactEvent(contactId, type, () => true);
  }

  async onClosed(conversationId: string): Promise<void> {
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { contact: true },
    });
    if (!convo || !convo.contact.optIn) return;
    const hits = await this.candidates(convo.channelId, "conversation_closed");
    for (const h of hits.filter((x) => x.trigger.delayMin > 0)) {
      await this.scheduleTrigger(h, convo.orgId, convo.contactId, conversationId, {});
    }
    const now = await this.firstPassing(
      hits.filter((x) => x.trigger.delayMin === 0),
      () => this.condCtx(conversationId, "", {}),
    );
    if (now) await this.startIfIdle(now.flow, conversationId);
  }

  /**
   * Le escribimos (una persona, la IA o un flujo): por cada disparador «sin
   * respuesta», se programa la comprobación para dentro de sus horas. Sus
   * condiciones y su horario se miran al vencer, que es cuando arrancaría.
   */
  async onOutbound(conversationId: string, messageId: string, _author: string): Promise<void> {
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { channelId: true, orgId: true },
    });
    if (!convo) return;
    for (const h of await this.candidates(convo.channelId, "no_reply")) {
      await this.flowQueue.add(
        "no_reply",
        { conversationId, orgId: convo.orgId, messageId, flowId: h.flow.id, triggerId: h.trigger.id },
        { delay: h.trigger.config.hours * 3600_000, jobId: `no-reply-${messageId}-${h.flow.id}-${h.trigger.id}` },
      );
    }
  }

  /** Venció el plazo: ¿sigue sin contestar y sigue siendo nuestro último mensaje? */
  async checkNoReply(conversationId: string, messageId: string, flowId?: string, triggerId?: string): Promise<void> {
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { contact: true },
    });
    if (!convo || !convo.contact.optIn || convo.status === ConversationStatus.CLOSED) return;
    // Desempate por id (cuid, creciente): dos mensajes en el mismo milisegundo
    // no deben decidir al azar cuál fue el último.
    const last = await this.prisma.message.findFirst({
      where: { conversationId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    // Respondió, o le escribimos otra vez (ese mensaje trae su propio aviso).
    if (!last || last.id !== messageId) return;
    // El flujo y el disparador que lo programaron, si siguen ahí; los trabajos
    // anteriores no los traen y se busca como antes.
    const programmed = flowId ? await this.loadFlow(flowId) : null;
    const hit: Hit | null = programmed
      ? (() => {
          const trigger = programmed.triggers.find((t) => t.type === "no_reply" && (!triggerId || t.id === triggerId));
          return trigger ? { flow: programmed, trigger } : null;
        })()
      : ((await this.candidates(convo.channelId, "no_reply"))[0] ?? null);
    if (!hit) return;
    if (!(await this.firstPassing([hit], () => this.condCtx(conversationId, "", {})))) return;
    const flow = hit.flow;
    // Una vez por silencio: si este flujo ya corrió desde el último mensaje
    // del cliente, no se repite (si no, se dispararía con sus propios mensajes).
    const [session, lastInbound] = await Promise.all([
      this.prisma.flowSession.findUnique({ where: { conversationId } }),
      this.prisma.message.findFirst({
        where: { conversationId, direction: "INBOUND" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { createdAt: true },
      }),
    ]);
    if (session && session.flowId === flow.id && (!lastInbound || session.updatedAt > lastInbound.createdAt)) return;
    await this.startIfIdle(flow, conversationId);
  }

  /**
   * Un evento del contacto (lead, etiqueta, etapa, responsable) se atiende en
   * su conversación abierta más reciente; si no tiene, se abre una. Así el
   * flujo puede etiquetar, mover el embudo, avisar por HTTP o mandarle una
   * plantilla. Los disparadores con espera se programan; los demás arrancan
   * ya, el primero que cumpla sus condiciones y su horario.
   */
  private async onContactEvent(
    contactId: string,
    type: FlowTriggerType,
    pick: (t: FlowTrigger) => boolean,
    event: TriggerEvent = {},
  ): Promise<void> {
    const contact = await this.prisma.contact.findUnique({
      where: { id: contactId },
      select: { optIn: true, orgId: true },
    });
    if (!contact?.optIn) return;
    const open = await this.prisma.conversation.findFirst({
      where: { contactId, status: { not: ConversationStatus.CLOSED } },
      orderBy: { updatedAt: "desc" },
      select: { id: true, channelId: true },
    });
    const hits = await this.candidates(open?.channelId ?? null, type, pick);
    if (!hits.length) return;
    for (const h of hits.filter((x) => x.trigger.delayMin > 0)) {
      await this.scheduleTrigger(h, contact.orgId, contactId, open?.id ?? null, event);
    }
    const now = await this.firstPassing(
      hits.filter((x) => x.trigger.delayMin === 0),
      () => this.contactCtx(contactId),
    );
    if (!now) return;
    const conversationId =
      open?.id ??
      (
        await findOrOpenConversation(this.prisma, contactId, { orgId: contact.orgId, status: ConversationStatus.OPEN }, { updatedAt: "desc" })
      ).conversation.id;
    await this.startIfIdle(now.flow, conversationId);
  }

  /** «A los 10 min», «al día siguiente»: el arranque queda en la cola. */
  private async scheduleTrigger(
    h: Hit,
    orgId: string,
    contactId: string,
    conversationId: string | null,
    event: TriggerEvent,
  ): Promise<void> {
    const job: DelayedTriggerJob = { orgId, flowId: h.flow.id, triggerId: h.trigger.id, contactId, conversationId, event };
    await this.flowQueue.add("trigger_delay", job, {
      delay: h.trigger.delayMin * 60_000,
      jobId: `trg-${h.flow.id}-${h.trigger.id}-${contactId}-${Date.now()}`,
    });
  }

  /**
   * Venció la espera de un disparador: arranca si el flujo sigue activo con
   * ese disparador, si el evento sigue valiendo (sigue en la etapa, sigue con
   * o sin la etiqueta, mismo responsable) y si cumple sus condiciones y su
   * horario ahora.
   */
  async runDelayedTrigger(d: DelayedTriggerJob): Promise<boolean> {
    const flow = await this.loadFlow(d.flowId);
    const trigger = flow?.triggers.find((t) => t.id === d.triggerId);
    if (!flow || !trigger) return false;
    const contact = await this.prisma.contact.findUnique({
      where: { id: d.contactId },
      select: { optIn: true, orgId: true },
    });
    if (!contact?.optIn) return false;
    if (!(await this.stillHolds(trigger, d))) return false;
    if (!(await this.firstPassing([{ flow, trigger }], () => this.contactCtx(d.contactId)))) return false;
    const reuse = d.conversationId
      ? await this.prisma.conversation.findUnique({ where: { id: d.conversationId }, select: { id: true } })
      : null;
    const open =
      reuse ??
      (await this.prisma.conversation.findFirst({
        where: { contactId: d.contactId, status: { not: ConversationStatus.CLOSED } },
        orderBy: { updatedAt: "desc" },
        select: { id: true },
      }));
    const conversationId =
      open?.id ??
      (
        await findOrOpenConversation(this.prisma, d.contactId, { orgId: contact.orgId, status: ConversationStatus.OPEN }, { updatedAt: "desc" })
      ).conversation.id;
    return this.startIfIdle(flow, conversationId);
  }

  private async stillHolds(t: FlowTrigger, d: DelayedTriggerJob): Promise<boolean> {
    if (t.type === "deal_stage" || t.type === "owner_changed") {
      const deal = await this.prisma.deal.findFirst({
        where: { contactId: d.contactId, discardedAt: null },
        orderBy: { updatedAt: "desc" },
        select: { stageId: true, ownerId: true },
      });
      return t.type === "deal_stage" ? deal?.stageId === d.event.stageId : (deal?.ownerId ?? null) === (d.event.ownerId ?? null);
    }
    if ((t.type === "tag_added" || t.type === "tag_removed") && d.event.tag) {
      const has = await this.prisma.contactTag.count({
        where: { contactId: d.contactId, tag: { name: { equals: d.event.tag, mode: "insensitive" } } },
      });
      return t.type === "tag_added" ? has > 0 : has === 0;
    }
    return true;
  }

  /**
   * De los disparadores candidatos (ya filtrados por su evento), el primero
   * que está en su horario y cumple sus condiciones. El contexto de las
   * condiciones se carga una sola vez y solo si alguna lo necesita.
   */
  private async firstPassing(hits: Hit[], ctx: () => Promise<CondCtx>): Promise<Hit | null> {
    let loaded: CondCtx | null = null;
    for (const h of hits) {
      if (h.trigger.activeHours && !isWithinHours(h.trigger.activeHours)) continue;
      const { rules, match } = h.trigger.conditions;
      if (rules.length) {
        loaded ??= await ctx();
        const results = rules.map((r) => this.ruleMatches(r, loaded!));
        if (!(match === "any" ? results.some(Boolean) : results.every(Boolean))) continue;
      }
      return h;
    }
    return null;
  }

  /** Contexto de las condiciones para un contacto: su conversación más reciente o, sin ella, su ficha. */
  private async contactCtx(contactId: string): Promise<CondCtx> {
    const convo = await this.prisma.conversation.findFirst({
      where: { contactId },
      orderBy: { updatedAt: "desc" },
      select: { id: true },
    });
    return convo ? this.condCtx(convo.id, "", {}) : this.contactOnlyCtx(contactId);
  }

  /**
   * Un flujo concreto para un contacto, venga de donde venga la orden
   * (automatizaciones de etapa, webhooks). Corre en su conversación abierta
   * más reciente o en una nueva. true si arrancó.
   */
  async runFlowForContact(flowId: string, contactId: string, vars: Vars = {}): Promise<boolean> {
    const flow = await this.loadFlow(flowId);
    if (!flow) return false;
    const contact = await this.prisma.contact.findUnique({
      where: { id: contactId },
      select: { optIn: true, orgId: true },
    });
    if (!contact?.optIn) return false;
    const open = await this.prisma.conversation.findFirst({
      where: { contactId, status: { not: ConversationStatus.CLOSED } },
      orderBy: { updatedAt: "desc" },
      select: { id: true },
    });
    const conversationId =
      open?.id ??
      (
        await findOrOpenConversation(this.prisma, contactId, { orgId: contact.orgId, status: ConversationStatus.OPEN }, { updatedAt: "desc" })
      ).conversation.id;
    return this.startIfIdle(flow, conversationId, vars);
  }

  /** Arranca el flujo salvo que otro esté a medias (esperando respuesta o un temporizador). */
  private async startIfIdle(flow: FlowRow, conversationId: string, vars: Vars = {}): Promise<boolean> {
    const session = await this.prisma.flowSession.findUnique({ where: { conversationId } });
    const busy = !!session && (session.status === "waiting_timer" || (waitsAnswer(session) && waitIsFresh(session)));
    if (busy) {
      this.logger.log(`Flujo "${flow.name}" no arranca en ${conversationId}: hay otro flujo a medias`);
      return false;
    }
    await this.startFlow(flow, conversationId, await this.lastInboundText(conversationId), vars, "event");
    return true;
  }

  // ── Entrante: reanudar sesión o disparar flujo por palabra ──
  // Devuelve true si el flujo manejó el mensaje (el autopilot no debe correr).
  // `messageId` es el mensaje que se atiende; sin él, el último del cliente.
  async onInbound(conversationId: string, messageId?: string): Promise<boolean> {
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { contact: true },
    });
    // Responde a un mensaje del cliente: la baja no lo frena (sí los flujos programados).
    if (!convo) return false;

    const inbound = await this.lastInbound(conversationId, messageId);
    const text = inbound.text;
    const session = await this.prisma.flowSession.findUnique({
      where: { conversationId },
    });
    const ctx = () => this.condCtx(conversationId, text, {});
    // Las palabras clave se buscan una vez: deciden si un flujo a medias cede y cuál arranca.
    let keywordSearch: Promise<Hit | null> | null = null;
    const keyword = () => (keywordSearch ??= this.keywordHit(convo.channelId, text, ctx));

    // Flujo pausado en un «Esperar»: una palabra clave arranca su flujo; los
    // demás mensajes se ignoran hasta que venza el temporizador.
    if (session && session.status === "waiting_timer") {
      const hit = await keyword();
      if (hit) await this.startFlow(hit.flow, conversationId, text);
      return true;
    }

    // Sesión esperando respuesta (pregunta, botones, lista o carrusel). Si
    // sigue esperando, su propia palabra clave no la vuelve a empezar.
    let waitingFlowId: string | null = null;
    if (session && waitsAnswer(session)) {
      // Un mensaje de antes de que se pusiera a esperar (el que arrancó el
      // flujo, si llega tarde) no es la respuesta: ya está atendido.
      if (inbound.at && inbound.at < session.updatedAt) return true;
      const flow = await this.loadFlow(session.flowId);
      const node = flow?.nodes.find((n) => n.id === session.currentNodeId);
      if (flow && node) {
        const vars = { ...((session.variables as Vars | null) ?? {}) };
        const fresh = waitIsFresh(session);
        const choice = CHOICE_NODES.has(node.type);
        // Eligió una opción: es la respuesta, aunque el menú sea de hace días.
        if (choice && this.pickedOption(node, inbound, fresh, vars)) {
          await this.resume(flow, conversationId, node.id, inbound, vars);
          return true;
        }
        // La palabra clave de otro flujo lo arranca: el cliente cambió de tema.
        // La de este mismo flujo no lo vuelve a empezar (repetiría el menú cada
        // vez que el cliente la escribe), salvo que la espera ya caducara.
        const hit = await keyword();
        if (hit && (hit.flow.id !== flow.id || !fresh)) {
          await this.startFlow(hit.flow, conversationId, text);
          return true;
        }
        // Lo que no es una opción va por «otra respuesta», si está conectada.
        // En «Agendar cita» la salida normal es «reservó»: solo vale la «otra respuesta» conectada.
        const elseLinked = node.type === "booking" ? flow.edges.some((e) => e.source === node.id && e.sourceHandle === "else") : !!this.nextNodeId(flow.edges, node.id, "else");
        if (fresh && (!choice || elseLinked)) {
          await this.resume(flow, conversationId, node.id, inbound, vars);
          return true;
        }
        // Si no, el mensaje no es para este flujo y sigue como cualquier otro
        // (la IA puede contestarlo); los botones del menú siguen valiendo.
        if (fresh) waitingFlowId = flow.id;
      }
    }

    // De vuelta por un anuncio con el chat ya abierto: su flujo «desde un
    // anuncio». En una conversación nueva ya lo arrancó onCreated.
    if (inbound.fromAd) {
      const inbounds = await this.prisma.message.count({ where: { conversationId, direction: "INBOUND" } });
      const ad = inbounds > 1 ? await this.firstPassing(await this.candidates(convo.channelId, "ad_click"), ctx) : null;
      if (ad) {
        await this.startFlow(ad.flow, conversationId, text);
        return true;
      }
    }

    // ¿Algún flujo por palabra clave coincide?
    const hit = await keyword();
    if (hit && hit.flow.id !== waitingFlowId) {
      await this.startFlow(hit.flow, conversationId, text);
      return true;
    }

    // «Llega un mensaje del cliente»: cualquiera, con una pausa mínima entre
    // arranques del mismo flujo en esta conversación.
    const recent = (h: Hit) =>
      !!session &&
      session.flowId === h.flow.id &&
      !!session.startedAt &&
      Date.now() - session.startedAt.getTime() < h.trigger.config.cooldownMin * 60_000;
    const any = await this.firstPassing(
      (await this.candidates(convo.channelId, "inbound_message")).filter((h) => !recent(h)),
      ctx,
    );
    if (any) {
      await this.startFlow(any.flow, conversationId, text);
      return true;
    }
    return false;
  }

  // ── Arranque / reanudación ──────────────────────────────────
  private async startFlow(
    flow: FlowRow,
    conversationId: string,
    lastText: string,
    vars: Vars = {},
    /** Lo arrancó un mensaje del cliente (espera respuesta) o un evento (etiqueta, etapa, lead…). */
    origin: "customer" | "event" = "customer",
  ): Promise<void> {
    const runId = await this.openRun(flow, conversationId, origin);
    await this.prisma.flowSession.upsert({
      where: { conversationId },
      create: {
        conversationId,
        flowId: flow.id,
        variables: vars,
        status: "running",
        startedAt: new Date(),
        runId,
      },
      update: {
        flowId: flow.id,
        variables: vars,
        status: "running",
        currentNodeId: null,
        startedAt: new Date(),
        runId,
      },
    });
    const start = flow.nodes.find((n) => n.type === "start");
    const firstId = start
      ? this.nextNodeId(flow.edges, start.id)
      : (flow.nodes[0]?.id ?? null);
    this.logger.log(`Flujo "${flow.name}" iniciado en ${conversationId}`);
    try {
      await this.walk(flow, conversationId, firstId, lastText, { ...vars }, {
        fromCustomer: origin === "customer",
        deadEnd: firstId ? undefined : "«Inicio» no está conectado a ningún bloque",
      });
    } catch (e) {
      // Un bloque que falla (p. ej. un mensaje fuera de la ventana de 24 h)
      // no deja la sesión colgada en "running": queda parada, en el log y,
      // para que el equipo sepa por qué no siguió, como nota en el chat.
      await this.stopped(flow, conversationId, {}, e);
    }
  }

  private async resume(
    flow: FlowRow,
    conversationId: string,
    waitingNodeId: string,
    inbound: Inbound,
    vars: Vars,
  ): Promise<void> {
    const node = flow.nodes.find((n) => n.id === waitingNodeId);
    const text = inbound.text;
    try {
      if (node?.type === "askQuestion") {
        const check = this.validateAnswer(node, text);
        if (!check.ok) {
          // Respuesta que no vale: se repite la pregunta hasta agotar los
          // intentos; después sigue por la salida "no válida" (o la normal).
          const tries = Number(vars.__retries ?? 0) + 1;
          const max = node.data.maxRetries ?? 2;
          if (tries <= max) {
            vars.__retries = String(tries);
            const retry = node.data.retryText?.trim() || RETRY_TEXT[node.data.validate ?? "any"]!;
            await this.send(conversationId, this.interpolate(retry, vars));
            // Contestó (mal): el plazo de «si no responde» vuelve a empezar.
            await this.waitForAnswer(flow, conversationId, node, vars);
            return;
          }
          delete vars.__retries;
          if (node.data.variable) vars[node.data.variable] = text;
          await this.walk(flow, conversationId, this.nextNodeId(flow.edges, node.id, "invalid"), text, vars);
          return;
        }
        delete vars.__retries;
        if (node.data.variable) vars[node.data.variable] = check.value;
      }
      if (node?.type === "booking") {
        await this.bookChosenSlot(flow, conversationId, node, inbound, vars);
        return;
      }
      if (node?.type === "buttons" || node?.type === "list" || node?.type === "carousel") {
        const handle = node.type === "carousel" ? this.matchCard(node, inbound) : this.matchButton(node, inbound);
        if (node.data.variable) vars[node.data.variable] = text;
        const next = this.nextNodeId(flow.edges, node.id, handle);
        await this.walk(flow, conversationId, next, text, vars, { fromCustomer: true, deadEnd: next ? undefined : this.exitLabel(node, handle) });
        return;
      }
      const nextId = node ? this.nextNodeId(flow.edges, node.id) : null;
      await this.walk(flow, conversationId, nextId, text, vars, { fromCustomer: true });
    } catch (e) {
      await this.stopped(flow, conversationId, vars, e);
    }
  }

  /** Reserva el horario elegido y sigue por «reservó»; si ya no está libre, lo dice y vuelve a ofrecer. */
  private async bookChosenSlot(flow: FlowRow, conversationId: string, node: FlowNode, inbound: Inbound, vars: Vars): Promise<void> {
    const slot = this.matchSlot(vars, inbound);
    if (!slot) {
      const other = flow.edges.find((e) => e.source === node.id && e.sourceHandle === "else")?.target ?? null;
      delete vars.__slots;
      await this.walk(flow, conversationId, other, inbound.text, vars, { fromCustomer: true, deadEnd: other ? undefined : "«otra respuesta» de «Agendar cita» no tiene nada conectado" });
      return;
    }
    const convo = await this.prisma.conversation.findUnique({ where: { id: conversationId }, select: { contactId: true } });
    if (!convo || !this.bookings || !node.data.serviceId) return;
    try {
      vars.cita = await this.bookings.flowBook(convo.contactId, conversationId, node.data.serviceId, slot.staffId, slot.start);
    } catch (e) {
      const err = e as Error & { response?: unknown };
      this.logger.warn(`Cita no reservada en ${conversationId}: ${err.name} ${err.message || JSON.stringify(err.response ?? "")}`);
      await this.send(conversationId, "Ese horario ya no está libre. Te paso los que quedan:");
      await this.walk(flow, conversationId, node.id, inbound.text, vars, { fromCustomer: true, alreadySent: true });
      return;
    }
    delete vars.__slots;
    await this.walk(flow, conversationId, this.nextNodeId(flow.edges, node.id), inbound.text, vars, { fromCustomer: true });
  }

  private async stopped(flow: FlowRow, conversationId: string, vars: Vars, e: unknown): Promise<void> {
    const reason = (e as Error).message;
    this.logger.warn(`Flujo "${flow.name}" se detuvo en ${conversationId}: ${reason}`);
    await this.persist(conversationId, null, vars, "stopped", { status: "stopped", note: `se detuvo: ${reason}` }).catch(() => undefined);
    await this.addNote(flow, conversationId, `se detuvo: ${reason}`).catch(() => undefined);
  }

  /** ¿La respuesta pasa la validación del bloque? Devuelve el valor normalizado (misma regla que el simulador). */
  private validateAnswer(node: FlowNode, text: string): { ok: boolean; value: string } {
    return validateFlowAnswer(node.data.validate, node.data.pattern, text);
  }

  /**
   * Qué botón pulsó: por id (webhook), por título (sin tildes: «si» es «Sí»)
   * o por número de opción. `byNumber` en falso: «2 polos» no elige la 2.
   */
  private matchButton(node: FlowNode, inbound: Inbound, byNumber = true): string {
    const buttons = node.data.buttons ?? [];
    if (inbound.payload) {
      const byId = buttons.find((b) => b.id === inbound.payload);
      if (byId) return byId.id;
    }
    const t = fold(inbound.text);
    const byTitle = t ? buttons.find((b) => equalsLoosely(inbound.text, b.title)) : undefined;
    if (byTitle) return byTitle.id;
    const n = byNumber ? Number.parseInt(t, 10) : NaN;
    if (n >= 1 && buttons[n - 1]) return buttons[n - 1]!.id;
    return "else";
  }

  private matchCard(node: FlowNode, inbound: Inbound, byNumber = true): string {
    const cards = node.data.cards ?? [];
    if (inbound.payload) {
      const byId = cards.find((c) => c.id === inbound.payload);
      if (byId) return byId.id;
    }
    const t = fold(inbound.text);
    const byTitle = t ? cards.find((c) => (c.buttonTitle && equalsLoosely(inbound.text, c.buttonTitle)) || (c.text && equalsLoosely(inbound.text, c.text))) : undefined;
    if (byTitle) return byTitle.id;
    const n = byNumber ? Number.parseInt(t, 10) : NaN;
    if (n >= 1 && cards[n - 1]) return cards[n - 1]!.id;
    return "else";
  }

  /**
   * ¿El mensaje elige una opción de los botones, la lista o el carrusel? En
   * un menú de hace más de un día solo cuenta pulsarla o escribir su título.
   */
  private pickedOption(node: FlowNode, inbound: Inbound, fresh: boolean, vars: Vars = {}): boolean {
    if (node.type === "booking") return this.matchSlot(vars, inbound, fresh) !== null;
    const handle = node.type === "carousel" ? this.matchCard(node, inbound, fresh) : this.matchButton(node, inbound, fresh);
    return handle !== "else";
  }

  /** El horario que eligió de los que se le ofrecieron: al pulsarlo, por su texto o por su número. */
  private matchSlot(vars: Vars, inbound: Inbound, byNumber = true): OfferedSlot | null {
    let slots: OfferedSlot[] = [];
    try {
      slots = JSON.parse(vars.__slots ?? "[]") as OfferedSlot[];
    } catch {
      return null;
    }
    if (inbound.payload) {
      const byId = slots.find((x) => x.id === inbound.payload);
      if (byId) return byId;
    }
    const byTitle = slots.find((x) => equalsLoosely(inbound.text, x.title));
    if (byTitle) return byTitle;
    const n = byNumber ? Number.parseInt(fold(inbound.text), 10) : NaN;
    return n >= 1 && slots[n - 1] ? slots[n - 1]! : null;
  }

  /**
   * Ofrece los próximos horarios libres del servicio como una lista y guarda
   * cuáles ofreció (para reconocer el elegido). false si no hay ninguno.
   */
  private async offerSlots(flow: FlowRow, conversationId: string, node: FlowNode, vars: Vars): Promise<boolean> {
    const d = node.data;
    if (!d.serviceId || !this.bookings) return false;
    let slots: Awaited<ReturnType<BookingsService["flowSlots"]>> = [];
    try {
      slots = await this.bookings.flowSlots({ serviceId: d.serviceId, userId: d.staffId || undefined, days: d.bookingDays ?? 7 });
    } catch (e) {
      await this.addNote(flow, conversationId, `no pudo consultar la agenda: ${(e as Error).message}`).catch(() => undefined);
      return false;
    }
    const picked = slots.slice(0, Math.min(10, d.bookingSlots ?? 6));
    if (!picked.length) return false;
    const rows = picked.map((x, i) => ({
      id: `slot_${i + 1}`,
      title: slotTitle(x.date, x.time).slice(0, 24),
      description: `${formatBookingDay(x.date)}${x.staff?.name ? ` · con ${x.staff.name}` : ""}`.slice(0, 72),
    }));
    const offered: OfferedSlot[] = picked.map((x, i) => ({ id: rows[i]!.id, start: x.start, staffId: x.staff?.id ?? null, title: rows[i]!.title }));
    vars.__slots = JSON.stringify(offered);
    const text = this.interpolate(d.text, vars).trim() || "¿Qué horario te queda mejor?";
    try {
      await this.messaging.queueInteractive({ conversationId, body: text, buttons: [], list: { button: "Ver horarios", rows } }, MessageAuthor.AI);
    } catch (e) {
      this.logger.warn(`Horarios no enviados como lista en ${conversationId} (${(e as Error).message}); van como texto`);
      await this.send(conversationId, `${text}\n\n${rows.map((r, i) => `${i + 1}. ${r.title}`).join("\n")}`);
    }
    return true;
  }

  // ── Recorrido del grafo ─────────────────────────────────────
  private async walk(
    flow: FlowRow,
    conversationId: string,
    startId: string | null,
    lastText: string,
    vars: Vars,
    opts: WalkOptions = {},
  ): Promise<void> {
    // Lo que cambie en las oportunidades queda firmado con este flujo.
    return runAsActor(`flow:${flow.id}`, () => this.walkGraph(flow, conversationId, startId, lastText, vars, opts));
  }

  private async walkGraph(
    flow: FlowRow,
    conversationId: string,
    startId: string | null,
    lastText: string,
    vars: Vars,
    opts: WalkOptions = {},
  ): Promise<void> {
    let current = startId;
    let steps = 0;
    // Si el cliente escribió y el flujo acaba en una salida sin conectar sin
    // haberle dicho nada, el chat se queda en silencio: queda una nota que dice
    // dónde (antes no quedaba rastro y no se sabía por qué «no mandaba»).
    let sent = opts.alreadySent ?? false;
    let deadEnd: string | null = startId ? null : (opts.deadEnd ?? null);
    // El último bloque por el que pasó: donde terminó, para el registro.
    let lastVisited: string | null = null;
    if (current) await this.attachContactVars(conversationId, vars);

    while (current && steps < MAX_STEPS) {
      steps++;
      const node = flow.nodes.find((n) => n.id === current);
      if (!node) break;
      if (node.type !== "start") lastVisited = node.id;

      if (node.type === "start") {
        current = this.nextNodeId(flow.edges, node.id);
        continue;
      }

      if (node.type === "sendMessage") {
        await this.sendMessageNode(conversationId, node, vars);
        sent = true;
        current = this.nextNodeId(flow.edges, node.id);
        continue;
      }

      if (node.type === "buttons") {
        await this.sendButtons(conversationId, node, vars);
        // Esperar a que pulse (o escriba): persistir el nodo actual y parar.
        await this.waitForAnswer(flow, conversationId, node, vars);
        return;
      }

      if (node.type === "list") {
        await this.sendList(conversationId, node, vars);
        await this.waitForAnswer(flow, conversationId, node, vars);
        return;
      }

      if (node.type === "carousel") {
        await this.sendCarousel(conversationId, node, vars);
        sent = true;
        // Con enlaces no hay nada que esperar: sigue. Con respuestas, espera la elección.
        if ((node.data.cardMode ?? "reply") === "url") {
          current = this.nextNodeId(flow.edges, node.id);
          continue;
        }
        await this.waitForAnswer(flow, conversationId, node, vars);
        return;
      }

      if (node.type === "setField") {
        await this.setField(conversationId, node, vars);
        current = this.nextNodeId(flow.edges, node.id);
        continue;
      }

      if (node.type === "booking") {
        if (await this.offerSlots(flow, conversationId, node, vars)) {
          sent = true;
          await this.waitForAnswer(flow, conversationId, node, vars);
          return;
        }
        // Sin horarios libres: solo vale «sin horarios» (la normal es «reservó»).
        current = flow.edges.find((e) => e.source === node.id && e.sourceHandle === "none")?.target ?? null;
        if (!current) deadEnd = "no hay horarios libres para la cita y «sin horarios» no tiene nada conectado";
        continue;
      }

      if (node.type === "setVar") {
        if (node.data.variable) vars[node.data.variable] = this.interpolate(node.data.value, vars);
        current = this.nextNodeId(flow.edges, node.id);
        continue;
      }

      if (node.type === "addNote") {
        await this.addNote(flow, conversationId, this.interpolate(node.data.text, vars));
        current = this.nextNodeId(flow.edges, node.id);
        continue;
      }

      if (node.type === "setStatus") {
        if (node.data.status) {
          await this.messaging
            .setStatus(conversationId, node.data.status as ConversationStatus)
            .catch(() => undefined);
        }
        current = this.nextNodeId(flow.edges, node.id);
        continue;
      }

      if (node.type === "split") {
        const handle = this.pickSplit(node);
        current = this.nextNodeId(flow.edges, node.id, handle);
        if (!current) deadEnd = this.exitLabel(node, handle);
        continue;
      }

      if (node.type === "schedule") {
        const inside = node.data.hours ? isWithinHours(node.data.hours) : true;
        current = this.nextNodeId(flow.edges, node.id, inside ? "in" : "out");
        if (!current) deadEnd = this.exitLabel(node, inside ? "in" : "out");
        continue;
      }

      if (node.type === "sendTemplate") {
        await this.sendTemplate(flow, conversationId, node, vars);
        sent = true;
        current = this.nextNodeId(flow.edges, node.id);
        continue;
      }

      if (node.type === "sendEmail") {
        await this.sendEmail(flow, conversationId, node, vars);
        current = this.nextNodeId(flow.edges, node.id);
        continue;
      }

      if (node.type === "askQuestion") {
        await this.send(conversationId, this.interpolate(node.data.text, vars));
        // Esperar la respuesta: persistir el nodo actual y parar.
        await this.waitForAnswer(flow, conversationId, node, vars);
        return;
      }

      if (node.type === "condition") {
        const ctx = await this.condCtx(conversationId, lastText, vars);
        const handle = this.evalCondition(node, ctx);
        current = this.nextNodeId(flow.edges, node.id, handle);
        if (!current) deadEnd = this.exitLabel(node, handle);
        continue;
      }

      if (node.type === "action") {
        const stop = await this.execAction(flow, node, conversationId, vars);
        if (stop) {
          await this.persist(conversationId, null, vars, "stopped", {
            status: "handed_off",
            lastNodeId: node.id,
            note: node.data.action === "ai" ? "pasó al agente de IA" : "pasó a una persona",
          });
          return;
        }
        current = this.nextNodeId(flow.edges, node.id);
        continue;
      }

      if (node.type === "delay") {
        // Pausar: persistir el siguiente nodo y programar la reanudación.
        const nextId = this.nextNodeId(flow.edges, node.id);
        const ms = this.delayMs(node);
        if (!nextId || ms <= 0) {
          current = nextId;
          continue;
        }
        await this.persist(conversationId, nextId, vars, "waiting_timer", { lastNodeId: node.id });
        // Qué arranque espera: si una palabra clave lanza otro flujo durante la
        // pausa, este trabajo no debe reanudar al nuevo.
        const run = await this.prisma.flowSession.findUnique({ where: { conversationId }, select: { startedAt: true } });
        await this.flowQueue.add(
          "resume",
          // La empresa viaja en el trabajo: el worker no tiene otra forma de
          // saberla sin consultar la conversación.
          { conversationId, orgId: currentOrgId() ?? undefined, run: run?.startedAt?.toISOString() },
          { delay: ms },
        );
        return;
      }

      if (node.type === "http") {
        const res = await this.execHttp(node, vars);
        const onError = res.ok ? undefined : flow.edges.find((e) => e.source === node.id && e.sourceHandle === "error");
        // Sin «si falla» conectada sigue por la normal, como siempre, pero que se sepa.
        if (!res.ok && !onError) {
          await this.addNote(flow, conversationId, `la petición HTTP falló: ${res.reason}. Siguió por la salida normal.`).catch(() => undefined);
        }
        current = onError ? onError.target : this.nextNodeId(flow.edges, node.id);
        continue;
      }

      if (node.type === "assign") {
        if (node.data.agentId) {
          await this.messaging
            .assignConversation(conversationId, node.data.agentId)
            .catch(() => undefined);
        }
        current = this.nextNodeId(flow.edges, node.id);
        continue;
      }

      if (node.type === "jumpToFlow") {
        const target = node.data.flowId
          ? await this.loadFlow(node.data.flowId)
          : null;
        if (!target) break;
        await this.prisma.flowSession.update({
          where: { conversationId },
          data: { flowId: target.id },
        });
        const start = target.nodes.find((n) => n.type === "start");
        const firstId = start
          ? this.nextNodeId(target.edges, start.id)
          : (target.nodes[0]?.id ?? null);
        await this.walk(target, conversationId, firstId, lastText, vars, { ...opts, alreadySent: sent });
        return;
      }

      break;
    }

    // Fin del flujo (sin más nodos): completado. Si el cliente escribió y no se
    // le dijo nada, cuenta aparte («sin responder») y queda nota de dónde.
    const silent = !!(opts.fromCustomer && !sent && deadEnd);
    await this.persist(conversationId, null, vars, "completed", {
      status: silent ? "silent" : "completed",
      lastNodeId: lastVisited,
      note: silent ? `terminó sin responder al cliente: ${deadEnd}` : undefined,
    });
    if (silent) {
      await this.addNote(flow, conversationId, `terminó sin responder al cliente: ${deadEnd}.`).catch(() => undefined);
    }
  }

  /** Cómo se llama una salida de un bloque, para decir en una nota dónde terminó el flujo. */
  private exitLabel(node: FlowNode, handle: string): string {
    const d = node.data;
    switch (node.type) {
      case "condition": {
        if (handle === "else") return "«en otro caso» de la condición no tiene nada conectado";
        const b = d.branches?.find((x) => x.id === handle);
        return `la rama «${b?.label?.trim() || "sin nombre"}» de la condición no tiene nada conectado`;
      }
      case "split":
        return `la variante «${d.splits?.find((x) => x.id === handle)?.label?.trim() || handle}» de «Dividir al azar» no tiene nada conectado`;
      case "schedule":
        return `la salida «${handle === "in" ? "en horario" : "fuera de horario"}» no tiene nada conectado`;
      case "buttons":
      case "list": {
        const b = d.buttons?.find((x) => x.id === handle);
        return b ? `la opción «${b.title}» no tiene nada conectado` : "«otra respuesta» no tiene nada conectado";
      }
      case "carousel": {
        const c = d.cards?.find((x) => x.id === handle);
        return c ? `la tarjeta «${c.buttonTitle || c.text || "sin título"}» no tiene nada conectado` : "«otra respuesta» no tiene nada conectado";
      }
      case "booking":
        return handle === "none" ? "«sin horarios» de «Agendar cita» no tiene nada conectado" : "«otra respuesta» de «Agendar cita» no tiene nada conectado";
      default:
        return "su salida no tiene nada conectado";
    }
  }

  // Reanuda un flujo tras vencer un bloque "Esperar". `run` es el arranque que
  // lo programó (los trabajos anteriores no lo traen).
  async resumeTimer(conversationId: string, run?: string): Promise<void> {
    const session = await this.prisma.flowSession.findUnique({
      where: { conversationId },
    });
    if (!session || session.status !== "waiting_timer" || !session.currentNodeId) {
      return;
    }
    if (run && session.startedAt?.toISOString() !== run) return;
    const flow = await this.loadFlow(session.flowId);
    if (!flow) return;
    const text = await this.lastInboundText(conversationId);
    await this.persist(
      conversationId,
      session.currentNodeId,
      { ...((session.variables as Vars | null) ?? {}) },
      "running",
    );
    await this.walk(
      flow,
      conversationId,
      session.currentNodeId,
      text,
      { ...((session.variables as Vars | null) ?? {}) },
    );
  }

  /**
   * Se pone a esperar la respuesta en este bloque. Si tiene «si no responde»
   * con tiempo y conectada, programa ese aviso: al vencer, si sigue esperando
   * aquí sin cambios, el flujo sigue por esa salida (answerTimeout).
   */
  private async waitForAnswer(flow: FlowRow, conversationId: string, node: FlowNode, vars: Vars): Promise<void> {
    await this.persist(conversationId, node.id, vars, "running");
    const ms = delayToMs(node.data.noReplyValue, node.data.noReplyUnit);
    if (!ms || !flow.edges.some((e) => e.source === node.id && e.sourceHandle === "timeout")) return;
    const s = await this.prisma.flowSession.findUnique({ where: { conversationId }, select: { startedAt: true, updatedAt: true } });
    const job: AnswerTimeoutJob = {
      conversationId,
      orgId: currentOrgId() ?? undefined,
      nodeId: node.id,
      run: s?.startedAt?.toISOString(),
      since: s?.updatedAt ? new Date(s.updatedAt).toISOString() : new Date().toISOString(),
    };
    await this.flowQueue.add("answer_timeout", job, { delay: ms });
  }

  /** Venció «si no responde»: sigue por esa salida si el cliente no contestó desde que se programó. */
  async answerTimeout(job: AnswerTimeoutJob): Promise<void> {
    const session = await this.prisma.flowSession.findUnique({ where: { conversationId: job.conversationId } });
    if (!session || session.status !== "running" || session.currentNodeId !== job.nodeId) return;
    if (job.run && session.startedAt?.toISOString() !== job.run) return;
    // Algo pasó después (contestó, se repitió la pregunta): este aviso ya no vale.
    if (new Date(session.updatedAt).getTime() > new Date(job.since).getTime()) return;
    // Escribió algo que no era una respuesta (lo atendió la IA o una persona): ya no está «sin responder».
    const last = await this.lastInbound(job.conversationId);
    if (last.at && last.at.getTime() > new Date(job.since).getTime()) return;
    const flow = await this.loadFlow(session.flowId);
    const target = flow?.edges.find((e) => e.source === job.nodeId && e.sourceHandle === "timeout")?.target ?? null;
    if (!flow || !target) return;
    const vars = { ...((session.variables as Vars | null) ?? {}) };
    delete vars.__retries;
    await this.persist(job.conversationId, target, vars, "running");
    try {
      await this.walk(flow, job.conversationId, target, await this.lastInboundText(job.conversationId), vars);
    } catch (e) {
      await this.stopped(flow, job.conversationId, vars, e);
    }
  }

  private delayMs(node: FlowNode): number {
    const d = node.data;
    if (d.delayMode === "until" && d.untilTime) {
      return Math.max(0, nextLocalTime(d.untilTime, d.timezone || "America/Lima", !!d.untilWeekdays).getTime() - Date.now());
    }
    return delayToMs(d.delayValue, d.delayUnit);
  }

  // Petición HTTP a una API/webhook externa (p. ej. n8n). Dice si funcionó:
  // una respuesta 2xx. Un error de red, un 4xx/5xx o pasar el tiempo máximo, no.
  private async execHttp(node: FlowNode, vars: Vars): Promise<{ ok: boolean; reason?: string }> {
    const url = this.interpolate(node.data.url, vars);
    if (!url) return { ok: true };
    try {
      let headers: Record<string, string> = { "Content-Type": "application/json" };
      if (node.data.headers?.trim()) {
        headers = { ...headers, ...JSON.parse(node.data.headers) };
      }
      const method = node.data.method ?? "POST";
      const body =
        method === "GET" || method === "DELETE"
          ? undefined
          : this.interpolate(node.data.httpBody, vars) || JSON.stringify(vars);
      const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
      const responseText = (await res.text()).slice(0, 2000);
      if (node.data.saveAs) vars[node.data.saveAs] = responseText;
      return res.ok ? { ok: true } : { ok: false, reason: `respondió ${res.status}` };
    } catch (e) {
      const err = e as Error;
      this.logger.warn(`HTTP del flujo falló: ${err.message}`);
      if (node.data.saveAs) vars[node.data.saveAs] = "";
      return { ok: false, reason: err.name === "TimeoutError" ? `no respondió en ${HTTP_TIMEOUT_MS / 1000} s` : err.message };
    }
  }

  // ── Acciones del nodo "action" ──────────────────────────────
  // Devuelve true si el flujo debe detenerse tras la acción.
  private async execAction(
    flow: FlowRow,
    node: FlowNode,
    conversationId: string,
    vars: Vars,
  ): Promise<boolean> {
    const action = node.data.action;
    if (action === "notify") {
      await this.notifyTeam(flow, conversationId, node, vars);
      return false;
    }
    if (action === "opt_out" || action === "opt_in") {
      await this.setOptIn(conversationId, action === "opt_in");
      return false;
    }
    if (action === "ai") {
      await this.messaging.setAiMode(conversationId, AiMode.AUTOPILOT);
      // Persistir antes de delegar para no pisar el estado.
      await this.persist(conversationId, null, vars, "stopped", { status: "handed_off", lastNodeId: node.id, note: "pasó al agente de IA" });
      await this.autopilot.run(conversationId);
      return true;
    }
    if (action === "handoff") {
      await this.messaging.setStatus(conversationId, ConversationStatus.PENDING);
      return true;
    }
    if (action === "tag" && node.data.tag?.trim()) {
      await this.applyTag(conversationId, node.data.tag.trim());
      return false;
    }
    if (action === "move_deal" && node.data.stageId) {
      await this.moveDeal(conversationId, node.data.stageId);
      return false;
    }
    if (action === "untag" && node.data.tag?.trim()) {
      await this.removeTag(conversationId, node.data.tag.trim());
      return false;
    }
    if (action === "create_deal" && node.data.stageId) {
      await this.createDeal(conversationId, node, vars);
      return false;
    }
    return false;
  }

  /**
   * Avisa a alguien del equipo: una persona concreta o el responsable del chat
   * (sin responsable, los administradores). Queda una nota en el chat y el
   * aviso le llega en la web y en el celular (ver PushService y el gateway).
   */
  private async notifyTeam(flow: FlowRow, conversationId: string, node: FlowNode, vars: Vars): Promise<void> {
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { orgId: true, assignedAgentId: true, contact: { select: { name: true, phone: true } } },
    });
    if (!convo) return;
    const who = node.data.notifyUserId || "assigned";
    const wanted = who === "assigned" ? convo.assignedAgentId : who;
    let users = wanted
      ? await this.prisma.user.findMany({ where: { id: { in: [wanted] }, isActive: true }, select: { id: true, name: true, email: true } })
      : [];
    if (!users.length) {
      users = await this.prisma.user.findMany({ where: { orgId: convo.orgId, role: "ADMIN", isActive: true }, select: { id: true, name: true, email: true } });
    }
    if (!users.length) return;
    const text = this.interpolate(node.data.notifyText, vars).trim() || "Un flujo te pide revisar este chat";
    const contactName = convo.contact.name ?? convo.contact.phone;
    for (const u of users) {
      this.events.emit("flow.notice", { orgId: convo.orgId, userId: u.id, conversationId, contactName, text });
    }
    const names = users.map((u) => u.name ?? u.email ?? "el equipo").join(", ");
    await this.addNote(flow, conversationId, `avisó a ${names}: ${text}`);
  }

  /** Dar de baja o volver a suscribir: si se le pueden mandar difusiones y flujos programados. */
  private async setOptIn(conversationId: string, optIn: boolean): Promise<void> {
    const convo = await this.prisma.conversation.findUnique({ where: { id: conversationId }, select: { contactId: true } });
    if (!convo) return;
    await this.prisma.contact.update({ where: { id: convo.contactId }, data: { optIn } });
  }

  private async removeTag(conversationId: string, name: string): Promise<void> {
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { contactId: true, orgId: true },
    });
    if (!convo) return;
    const tag = await this.prisma.tag.findFirst({ where: { name: { equals: name, mode: "insensitive" } } });
    if (!tag) return;
    const r = await this.prisma.contactTag.deleteMany({ where: { contactId: convo.contactId, tagId: tag.id } });
    if (r.count) this.events.emit("contact.untagged", { orgId: convo.orgId, contactId: convo.contactId, tag: tag.name });
  }

  /** Oportunidad nueva en la etapa indicada; si ya tiene una abierta en ese embudo, no duplica. */
  private async createDeal(conversationId: string, node: FlowNode, vars: Vars): Promise<void> {
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { contact: { select: { id: true, name: true, phone: true, currency: true } } },
    });
    const stage = await this.prisma.pipelineStage.findUnique({
      where: { id: node.data.stageId! },
      select: { id: true, pipelineId: true },
    });
    if (!convo || !stage) return;
    const deal = await withContactLock(this.prisma, convo.contactId, async (tx) => {
      const open = await tx.deal.findFirst({
        where: { contactId: convo.contactId, discardedAt: null, stage: { pipelineId: stage.pipelineId } },
        select: { id: true },
      });
      if (open) return null;
      return tx.deal.create({
        data: {
          orgId: convo.orgId,
          contactId: convo.contactId,
          stageId: stage.id,
          title:
            this.interpolate(node.data.dealTitle, vars).trim() ||
            `Oportunidad: ${convo.contact.name ?? convo.contact.phone}`,
          currency: contactCurrency(convo.contact) ?? "USD",
        },
      });
    });
    if (!deal) return;
    this.events.emit("pipeline.changed", { orgId: convo.orgId, dealId: deal.id });
    this.events.emit("deal.stage_changed", {
      orgId: convo.orgId,
      dealId: deal.id,
      contactId: convo.contactId,
      stageId: stage.id,
    });
  }

  /** Guarda un valor en la ficha del contacto: su nombre o un campo personalizado. */
  private async setField(conversationId: string, node: FlowNode, vars: Vars): Promise<void> {
    const key = node.data.fieldKey?.trim();
    if (!key) return;
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { contactId: true },
    });
    if (!convo) return;
    const value = this.interpolate(node.data.value, vars).trim();
    if (key === "name") {
      await this.prisma.contact.update({ where: { id: convo.contactId }, data: { name: value || null } });
      return;
    }
    const contact = await this.prisma.contact.findUnique({
      where: { id: convo.contactId },
      select: { metadata: true },
    });
    const metadata = {
      ...((contact?.metadata as Record<string, unknown> | null) ?? {}),
      [key]: value,
    };
    await this.prisma.contact.update({
      where: { id: convo.contactId },
      data: { metadata: metadata as Prisma.InputJsonObject },
    });
  }

  /**
   * Nota interna firmada por el flujo. La nota necesita un autor del equipo:
   * va a nombre del primer administrador de la empresa, con el flujo delante.
   */
  private async addNote(flow: FlowRow, conversationId: string, text: string): Promise<void> {
    if (!text.trim()) return;
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { orgId: true },
    });
    if (!convo) return;
    const author =
      (await this.prisma.user.findFirst({ where: { orgId: convo.orgId, role: "ADMIN" }, orderBy: { createdAt: "asc" } })) ??
      (await this.prisma.user.findFirst({ where: { orgId: convo.orgId }, orderBy: { createdAt: "asc" } }));
    if (!author) return;
    await this.messaging.addNote(conversationId, author.id, `🤖 Flujo «${flow.name}»: ${text.trim()}`);
  }

  /** Salida al azar del bloque «Dividir», ponderada por los pesos. */
  private pickSplit(node: FlowNode): string {
    const splits = (node.data.splits ?? []).filter((s) => s.weight > 0);
    if (!splits.length) return node.data.splits?.[0]?.id ?? "else";
    const total = splits.reduce((s, x) => s + x.weight, 0);
    let r = Math.random() * total;
    for (const s of splits) {
      r -= s.weight;
      if (r <= 0) return s.id;
    }
    return splits[splits.length - 1]!.id;
  }

  /** Mensaje con botones de respuesta; fuera de la ventana de 24 h, como texto numerado. */
  private async sendButtons(conversationId: string, node: FlowNode, vars: Vars): Promise<void> {
    const text = this.interpolate(node.data.text, vars).trim();
    const buttons = (node.data.buttons ?? [])
      .filter((b) => b.title.trim())
      .slice(0, 3)
      .map((b) => ({ id: b.id, title: b.title.trim().slice(0, 20) }));
    if (!buttons.length) {
      await this.send(conversationId, text);
      return;
    }
    try {
      const media = node.data.mediaUrl && node.data.mediaKind && node.data.mediaKind !== "AUDIO" ? node.data.mediaKind : null;
      await this.messaging.queueInteractive(
        {
          conversationId,
          body: text || "Elige una opción:",
          buttons,
          ...(media ? { headerMedia: { kind: media, mediaUrl: node.data.mediaUrl!, ...(node.data.mediaName ? { fileName: node.data.mediaName } : {}) } } : {}),
          ...(node.data.footer?.trim() ? { footer: node.data.footer.trim() } : {}),
        },
        MessageAuthor.AI,
      );
    } catch (e) {
      this.logger.warn(`Botones no enviados en ${conversationId} (${(e as Error).message}); van como texto`);
      await this.send(conversationId, `${text}\n\n${buttons.map((b, i) => `${i + 1}. ${b.title}`).join("\n")}`);
    }
  }

  /** Mensaje de texto o, si el bloque lleva adjunto, la imagen/documento con el texto de pie. */
  private async sendMessageNode(conversationId: string, node: FlowNode, vars: Vars): Promise<void> {
    const text = this.interpolate(node.data.text, vars);
    if (node.data.mediaUrl) {
      const kind = node.data.mediaKind ?? "IMAGE";
      // El audio no lleva pie: el texto, si hay, va después en su propio mensaje.
      const caption = kind !== "AUDIO" && text.trim() ? text.trim().slice(0, 1024) : undefined;
      await this.messaging.queueOutbound(
        {
          conversationId,
          type: MessageType[kind],
          mediaUrl: node.data.mediaUrl,
          ...(caption ? { caption } : {}),
        },
        MessageAuthor.AI,
      );
      if (kind === "AUDIO" && text.trim()) await this.send(conversationId, text);
      return;
    }
    await this.send(conversationId, text);
  }

  /** Lista de opciones de WhatsApp (hasta 10); fuera de la ventana de 24 h, como texto numerado. */
  private async sendList(conversationId: string, node: FlowNode, vars: Vars): Promise<void> {
    const text = this.interpolate(node.data.text, vars).trim() || "Elige una opción:";
    const rows = (node.data.buttons ?? [])
      .filter((b) => b.title.trim())
      .slice(0, 10)
      .map((b) => ({ id: b.id, title: b.title.trim().slice(0, 24), ...(b.description?.trim() ? { description: b.description.trim().slice(0, 72) } : {}) }));
    if (!rows.length) {
      await this.send(conversationId, text);
      return;
    }
    try {
      await this.messaging.queueInteractive(
        {
          conversationId,
          body: text,
          buttons: [],
          list: { button: node.data.listButton?.trim() || "Ver opciones", rows },
          ...(node.data.footer?.trim() ? { footer: node.data.footer.trim() } : {}),
        },
        MessageAuthor.AI,
      );
    } catch (e) {
      this.logger.warn(`Lista no enviada en ${conversationId} (${(e as Error).message}); va como texto`);
      await this.send(conversationId, `${text}\n\n${rows.map((r, i) => `${i + 1}. ${r.title}`).join("\n")}`);
    }
  }

  /**
   * Carrusel de 2 a 10 tarjetas con imagen o video. Cada tarjeta lleva un
   * botón: una respuesta (y entonces es una salida del bloque) o un enlace.
   * Fuera de la ventana de 24 h, como texto con las opciones o los enlaces.
   */
  private async sendCarousel(conversationId: string, node: FlowNode, vars: Vars): Promise<void> {
    const text = this.interpolate(node.data.text, vars).trim() || "Mira estas opciones:";
    const urlMode = (node.data.cardMode ?? "reply") === "url";
    const cards = (node.data.cards ?? [])
      .filter((c) => c.mediaUrl)
      .slice(0, 10)
      .map((c, i) => ({
        id: c.id,
        kind: c.mediaKind === "VIDEO" ? ("VIDEO" as const) : ("IMAGE" as const),
        mediaUrl: c.mediaUrl!,
        ...(c.text?.trim() ? { body: this.interpolate(c.text, vars).trim().slice(0, 160) } : {}),
        button: {
          title: (c.buttonTitle?.trim() || (urlMode ? "Ver más" : `Elegir ${i + 1}`)).slice(0, 20),
          ...(urlMode && c.url?.trim() ? { url: c.url.trim() } : {}),
        },
      }));
    const asText = () =>
      `${text}\n\n${cards
        .map((c, i) => `${i + 1}. ${c.body ?? c.button.title}${urlMode && c.button.url ? ` ${c.button.url}` : ""}`)
        .join("\n")}`;
    if (cards.length < 2) {
      await this.send(conversationId, asText());
      return;
    }
    try {
      await this.messaging.queueInteractive({ conversationId, body: text, buttons: [], carousel: { cards } }, MessageAuthor.AI);
    } catch (e) {
      this.logger.warn(`Carrusel no enviado en ${conversationId} (${(e as Error).message}); va como texto`);
      await this.send(conversationId, asText());
    }
  }

  private async applyTag(conversationId: string, name: string): Promise<void> {
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { orgId: true, contactId: true },
    });
    if (!convo) return;
    const tag = await this.prisma.tag.upsert({
      where: { orgId_name: { orgId: convo.orgId, name } },
      create: { orgId: convo.orgId, name },
      update: {},
    });
    const added = await this.prisma.contactTag
      .create({ data: { contactId: convo.contactId, tagId: tag.id } })
      .then(() => true)
      .catch(() => false); // ya existía
    if (added) {
      this.events.emit("contact.tagged", { orgId: convo.orgId, contactId: convo.contactId, tag: name });
    }
  }

  private async moveDeal(conversationId: string, stageId: string): Promise<void> {
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { contactId: true },
    });
    if (!convo) return;
    const deal = await this.prisma.deal.findFirst({
      where: { contactId: convo.contactId, discardedAt: null },
      orderBy: { updatedAt: "desc" },
    });
    if (deal) {
      await this.prisma.deal.update({
        where: { id: deal.id },
        data: { stageId },
      });
      this.events.emit("deal.stage_changed", {
        orgId: deal.orgId,
        dealId: deal.id,
        contactId: convo.contactId,
        stageId,
      });
    }
  }

  // ── Utilidades del grafo ────────────────────────────────────
  private nextNodeId(
    edges: FlowEdge[],
    nodeId: string,
    handle?: string,
  ): string | null {
    const outgoing = edges.filter((e) => e.source === nodeId);
    if (handle) {
      const byHandle = outgoing.find((e) => e.sourceHandle === handle);
      if (byHandle) return byHandle.target;
      // "else": acepta la rama explícita o la arista sin handle.
      const fallback = outgoing.find(
        (e) => e.sourceHandle === "else" || !e.sourceHandle,
      );
      return fallback?.target ?? null;
    }
    // La salida normal es la conexión sin handle. Antes se tomaba la primera,
    // y en «Preguntar y guardar» con «no válida» conectada antes, una respuesta
    // válida se iba por «no válida».
    const plain = outgoing.find((e) => !e.sourceHandle);
    if (plain) return plain.target;
    return outgoing.find((e) => !SPECIAL_EXITS.has(e.sourceHandle ?? ""))?.target ?? null;
  }

  private evalCondition(node: FlowNode, ctx: CondCtx): string {
    const hit = (node.data.branches ?? []).find((b) => this.branchMatches(b, ctx));
    return hit?.id ?? "else";
  }

  /**
   * ¿Se cumplen estas condiciones en la conversación? Lo usan las versiones de
   * una respuesta por palabra clave del agente (mismas reglas que «Condición»).
   */
  async rulesMatch(conversationId: string, rules: FlowRule[], match: "all" | "any", text: string): Promise<boolean> {
    if (!rules.length) return false;
    const ctx = await this.condCtx(conversationId, text, {});
    const results = rules.map((r) => this.ruleMatches(r, ctx));
    return match === "any" ? results.some(Boolean) : results.every(Boolean);
  }

  /**
   * ¿Cumple el contacto estas condiciones? Para los filtros de las
   * automatizaciones de etapa: mira su conversación más reciente (o solo su
   * ficha si aún no tiene). Sin reglas, sí.
   */
  async contactRulesMatch(contactId: string, rules: FlowRule[], match: "all" | "any"): Promise<boolean> {
    if (!rules.length) return true;
    const convo = await this.prisma.conversation.findFirst({
      where: { contactId },
      orderBy: { updatedAt: "desc" },
      select: { id: true },
    });
    const ctx = convo ? await this.condCtx(convo.id, "", {}) : await this.contactOnlyCtx(contactId);
    const results = rules.map((r) => this.ruleMatches(r, ctx));
    return match === "any" ? results.some(Boolean) : results.every(Boolean);
  }

  private async contactOnlyCtx(contactId: string): Promise<CondCtx> {
    const [contact, deal] = await Promise.all([
      this.prisma.contact.findUnique({
        where: { id: contactId },
        include: { tags: { include: { tag: { select: { name: true } } } } },
      }),
      this.prisma.deal.findFirst({
        where: { contactId, discardedAt: null },
        orderBy: { updatedAt: "desc" },
        select: { stageId: true, value: true, ownerId: true },
      }),
    ]);
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries((contact?.metadata as Record<string, unknown> | null) ?? {})) {
      if (v != null) fields[k] = String(v);
    }
    return {
      text: "",
      vars: {},
      contact: {
        name: contact?.name ?? null,
        phone: contact?.phone ?? "",
        tags: contact?.tags.map((t) => t.tag.name) ?? [],
        sourceId: contact?.sourceId ?? null,
        fields,
      },
      convo: { status: "", assignedAgentId: null, channelId: null, aiMode: "" },
      stageId: deal?.stageId ?? null,
      dealValue: deal?.value != null ? Number(deal.value) : null,
      dealOwnerId: deal?.ownerId ?? null,
      inboundCount: 0,
      country: contact ? (countryFromPhone(contact.phone)?.code ?? null) : null,
      ad: null,
    };
  }

  private async condCtx(conversationId: string, text: string, vars: Vars): Promise<CondCtx> {
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { contact: { include: { tags: { include: { tag: { select: { name: true } } } } } } },
    });
    const empty: CondCtx = {
      text,
      vars,
      contact: { name: null, phone: "", tags: [], sourceId: null, fields: {} },
      convo: { status: "", assignedAgentId: null, channelId: null, aiMode: "" },
      stageId: null,
      dealValue: null,
      dealOwnerId: null,
      inboundCount: 0,
      country: null,
      ad: null,
    };
    if (!convo) return empty;
    const [deal, inboundCount] = await Promise.all([
      this.prisma.deal.findFirst({
        where: { contactId: convo.contactId, discardedAt: null },
        orderBy: { updatedAt: "desc" },
        select: { stageId: true, value: true, ownerId: true },
      }),
      this.prisma.message.count({ where: { conversationId, direction: "INBOUND" } }),
    ]);
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries((convo.contact.metadata as Record<string, unknown> | null) ?? {})) {
      if (v != null) fields[k] = String(v);
    }
    return {
      text,
      vars,
      contact: {
        name: convo.contact.name,
        phone: convo.contact.phone,
        tags: convo.contact.tags.map((t) => t.tag.name),
        sourceId: convo.contact.sourceId,
        fields,
      },
      convo: {
        status: convo.status,
        assignedAgentId: convo.assignedAgentId,
        channelId: convo.channelId,
        aiMode: convo.aiMode,
      },
      stageId: deal?.stageId ?? null,
      dealValue: deal?.value != null ? Number(deal.value) : null,
      dealOwnerId: deal?.ownerId ?? null,
      inboundCount,
      country: countryFromPhone(convo.contact.phone)?.code ?? null,
      ad: adOf(convo.referral),
    };
  }

  /** Reglas efectivas de una rama: las nuevas, o las palabras clave antiguas como "mensaje contiene". */
  private rulesOf(b: FlowBranch): FlowRule[] {
    if (b.rules?.length) return b.rules;
    if (b.keywords?.length) return [{ id: "legacy", field: "message", op: "contains", value: b.keywords.join(",") }];
    return [];
  }

  private branchMatches(b: FlowBranch, ctx: CondCtx): boolean {
    const rules = this.rulesOf(b);
    if (!rules.length) return false;
    const results = rules.map((r) => this.ruleMatches(r, ctx));
    return (b.match ?? "all") === "any" ? results.some(Boolean) : results.every(Boolean);
  }

  private ruleMatches(r: FlowRule, ctx: CondCtx): boolean {
    const expectedRaw = this.interpolate(r.value ?? "", ctx.vars).trim();
    // Sin tildes ni mayúsculas: «informacion» cumple «contiene información».
    const expected = fold(expectedRaw);
    // El anuncio: «es» compara su id; «contiene», su título y su texto; vacío = no llegó por un anuncio.
    if (r.field === "ad") {
      const ad = ctx.ad;
      const terms = expectedRaw.split(",").map((x) => x.trim()).filter(Boolean);
      if (r.op === "is" || r.op === "equals") return !!ad?.id && terms.includes(ad.id);
      if (r.op === "is_not" || r.op === "not_equals") return !ad?.id || !terms.includes(ad.id);
      if (r.op === "contains") return !!ad && terms.some((k) => containsLoosely(ad.text, k));
      if (r.op === "not_contains") return !ad || !terms.some((k) => containsLoosely(ad.text, k));
      if (r.op === "empty") return !ad;
      if (r.op === "not_empty") return !!ad;
      return false;
    }
    // La etiqueta se pregunta como "¿la tiene?", no como un valor.
    if (r.field === "tag") {
      const has = ctx.contact.tags.some((t) => fold(t) === expected);
      return r.op === "is_not" || r.op === "not_contains" || r.op === "not_equals" ? !has : has;
    }
    const actualRaw = this.fieldValue(r, ctx);
    const actual = fold(actualRaw);
    const options = expected.split(",").map((x) => x.trim()).filter(Boolean);
    // El mensaje del cliente, además, sin signos: «¡Hola! ¿qué tal?» empieza
    // por «hola» y «Sí!» es «sí». Las comas siguen separando opciones.
    const looseOptions = expectedRaw.split(",").map((x) => x.trim()).filter(Boolean);
    if (r.field === "message" && looseOptions.length) {
      if (r.op === "contains") return looseOptions.some((k) => containsLoosely(actualRaw, k));
      if (r.op === "not_contains") return !looseOptions.some((k) => containsLoosely(actualRaw, k));
      if (r.op === "equals") return looseOptions.some((k) => equalsLoosely(actualRaw, k));
      if (r.op === "not_equals") return !looseOptions.some((k) => equalsLoosely(actualRaw, k));
      if (r.op === "starts_with") return looseOptions.some((k) => startsLoosely(actualRaw, k));
    }
    const num = (s: string) => Number(s.replace(",", "."));
    switch (r.op) {
      case "contains":
        return options.some((k) => actual.includes(k));
      case "not_contains":
        return !options.some((k) => actual.includes(k));
      case "equals":
      case "is":
        return options.length > 1 ? options.includes(actual) : actual === expected;
      case "not_equals":
      case "is_not":
        return options.length > 1 ? !options.includes(actual) : actual !== expected;
      case "starts_with":
        return options.some((k) => actual.startsWith(k));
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
        return num(actual) > num(expected);
      case "lt":
        return num(actual) < num(expected);
      default:
        return false;
    }
  }

  private fieldValue(r: FlowRule, ctx: CondCtx): string {
    switch (r.field) {
      case "message":
        return ctx.text;
      case "variable":
        // Una variable del flujo o, si no la hay, una del contacto ({{nombre}}, un campo).
        return ctx.vars[r.key ?? ""] ?? (ctx.vars as WithContact)[CONTACT_VARS]?.[r.key ?? ""] ?? "";
      case "contact_name":
        return ctx.contact.name ?? "";
      case "contact_phone":
        return ctx.contact.phone;
      case "contact_field":
        return ctx.contact.fields[r.key ?? ""] ?? "";
      case "utm":
        // Los de la última vez que llegó: la campaña de la que habla ahora.
        return currentUtms(ctx.contact.fields)[(r.key ?? "") as UtmKey] ?? "";
      case "source":
        return ctx.contact.sourceId ?? "";
      case "channel":
        return ctx.convo.channelId ?? "";
      case "status":
        return ctx.convo.status;
      case "ai_mode":
        return ctx.convo.aiMode;
      case "assigned":
        // En el inspector "nadie" se guarda como "none".
        return ctx.convo.assignedAgentId ?? "none";
      case "stage":
        return ctx.stageId ?? "";
      case "deal_value":
        return ctx.dealValue != null ? String(ctx.dealValue) : "";
      case "deal_owner":
        return ctx.dealOwnerId ?? "none";
      case "country":
        return ctx.country ?? "";
      case "is_new":
        return ctx.inboundCount <= 1 ? "yes" : "no";
      case "messages_count":
        return String(ctx.inboundCount);
      default:
        return "";
    }
  }

  private interpolate(text: string | undefined, vars: Vars): string {
    if (!text) return "";
    return interpolateVars(text, vars, (vars as WithContact)[CONTACT_VARS] ?? {});
  }

  /**
   * {{nombre}}, {{telefono}} y cada campo del contacto por su clave, para los
   * textos de este tramo. Una variable del flujo con el mismo nombre manda.
   */
  private async attachContactVars(conversationId: string, vars: Vars): Promise<void> {
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { contact: { select: { name: true, phone: true, metadata: true } } },
    });
    const c = convo?.contact;
    const map: Vars = {};
    for (const [k, v] of Object.entries((c?.metadata as Record<string, unknown> | null) ?? {})) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") map[k] = String(v);
    }
    map.nombre = c?.name ?? "";
    map.telefono = c?.phone ?? "";
    Object.defineProperty(vars, CONTACT_VARS, { value: map, enumerable: false, configurable: true });
  }

  /**
   * Plantilla aprobada por Meta: la única forma de escribirle a quien no nos
   * ha escrito (leads de formularios) o lleva más de 24 h callado. Si lleva
   * {{1}}, va el nombre del contacto; el resto de variables quedan vacías.
   */
  private async sendTemplate(flow: FlowRow, conversationId: string, node: FlowNode, vars: Vars): Promise<void> {
    const templateId = node.data.templateId;
    if (!templateId) return;
    const template = await this.prisma.template.findUnique({
      where: { id: templateId },
      select: { name: true, body: true },
    });
    if (!template) {
      await this.addNote(flow, conversationId, "no envió la plantilla: ya no existe en el CRM");
      return;
    }
    // Los valores elegidos en el bloque (un texto fijo admite {{variables}}
    // del flujo). Sin elegir, la primera variable es el nombre del contacto,
    // como antes; las demás sin valor hacen que el envío se rechace con aviso.
    const chosen = node.data.templateVars ?? [];
    const body = Array.from({ length: templateVarCount(template.body) }, (_, i) => {
      const v = chosen.find((x) => x.index === i + 1);
      if (v) return v.source === "static" ? { ...v, value: this.interpolate(v.value ?? "", vars) } : v;
      return i === 0 ? { index: 1, source: "contact_name" as const } : null;
    }).filter((v): v is NonNullable<typeof v> => !!v);
    try {
      await this.messaging.sendTemplateMessage(
        { conversationId, templateId, fill: { body, urlButtons: [] } },
        MessageAuthor.AI,
      );
    } catch (e) {
      const reason = (e as Error).message;
      this.logger.warn(`No se pudo enviar la plantilla en ${conversationId}: ${reason}`);
      await this.addNote(flow, conversationId, `no pudo enviar la plantilla «${template.name}»: ${reason}`).catch(() => undefined);
    }
  }

  /**
   * Correo con una plantilla, por un buzón de la empresa. No depende de la
   * ventana de WhatsApp. Sale por su cola; si no se puede ni encolar (el
   * contacto no tiene correo, se dio de baja, no hay buzón), queda una nota
   * con el motivo y el flujo sigue.
   */
  private async sendEmail(flow: FlowRow, conversationId: string, node: FlowNode, vars: Vars): Promise<void> {
    const templateId = node.data.emailTemplateId;
    if (!templateId) return;
    const convo = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { contactId: true },
    });
    if (!convo) return;
    // Las variables internas del motor (reintentos y demás) no son del correo.
    const flowVars = Object.fromEntries(Object.entries(vars).filter(([k]) => !k.startsWith("__")));
    try {
      const res = await this.email.sendAutomated({
        contactId: convo.contactId,
        conversationId,
        templateId,
        account: node.data.emailAccountId,
        vars: flowVars,
        origin: `Flujo «${flow.name}»`,
      });
      if (!res.ok) await this.addNote(flow, conversationId, `no envió el correo: ${res.reason}`);
    } catch (e) {
      const reason = (e as Error).message;
      this.logger.warn(`No se pudo encolar el correo en ${conversationId}: ${reason}`);
      await this.addNote(flow, conversationId, `no pudo enviar el correo: ${reason}`).catch(() => undefined);
    }
  }

  private async send(conversationId: string, text: string): Promise<void> {
    if (!text.trim()) return;
    await this.messaging.queueOutbound(
      { conversationId, type: MessageType.TEXT, text },
      MessageAuthor.AI,
    );
  }

  private async persist(
    conversationId: string,
    currentNodeId: string | null,
    vars: Vars,
    status: string,
    run: RunUpdate = {},
  ): Promise<void> {
    const session = await this.prisma.flowSession.update({
      where: { conversationId },
      data: {
        currentNodeId,
        variables: vars as unknown as Prisma.InputJsonValue,
        status,
      },
    });
    const runId = (session as { runId?: string | null } | null)?.runId;
    if (runId) await this.updateRun(runId, currentNodeId, status, run);
  }

  /** Abre el registro de este arranque. Si falla, el flujo corre igual: el registro es para mirar, no para funcionar. */
  private async openRun(flow: FlowRow, conversationId: string, origin: "customer" | "event"): Promise<string | null> {
    try {
      const convo = await this.prisma.conversation.findUnique({ where: { id: conversationId }, select: { orgId: true } });
      if (!convo) return null;
      const row = await this.prisma.flowRun.create({
        data: { orgId: convo.orgId, flowId: flow.id, conversationId, origin, status: "running" },
        select: { id: true },
      });
      return row.id;
    } catch (e) {
      this.logger.warn(`No se pudo registrar el arranque de "${flow.name}": ${(e as Error).message}`);
      return null;
    }
  }

  /** Pone al día el registro con lo que se acaba de guardar en la sesión. */
  private async updateRun(runId: string, currentNodeId: string | null, status: string, run: RunUpdate): Promise<void> {
    const next =
      run.status ??
      (status === "completed" ? "completed" : status === "stopped" ? "stopped" : currentNodeId ? "waiting" : "running");
    const lastNodeId = run.lastNodeId !== undefined ? run.lastNodeId : currentNodeId;
    await this.prisma.flowRun
      .update({
        where: { id: runId },
        data: {
          status: next,
          ...(lastNodeId ? { lastNodeId } : {}),
          ...(run.note ? { note: run.note.slice(0, 500) } : {}),
          ...(RUN_ENDED.has(next) ? { endedAt: new Date() } : {}),
        },
      })
      .catch((e: unknown) => this.logger.warn(`No se pudo poner al día el registro ${runId}: ${(e as Error).message}`));
  }

  private async lastInboundText(conversationId: string, messageId?: string): Promise<string> {
    return (await this.lastInbound(conversationId, messageId)).text;
  }

  /**
   * El mensaje del cliente que se atiende: el del aviso (`messageId`) o, sin
   * él, el último. Con el del aviso, dos mensajes seguidos se miran cada uno
   * con su texto: si no, los dos veían el segundo y la palabra clave del
   * primero se perdía, o la del segundo arrancaba el flujo dos veces.
   */
  private async lastInbound(conversationId: string, messageId?: string): Promise<Inbound> {
    const m = await this.prisma.message.findFirst({
      where: { conversationId, direction: "INBOUND", ...(messageId ? { id: messageId } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { type: true, content: true, transcript: true, buttonPayload: true, referral: true, createdAt: true },
    });
    return m
      ? { text: MediaUnderstandingService.textOf(m), payload: m.buttonPayload ?? null, fromAd: m.referral !== null, at: m.createdAt }
      : { text: "", payload: null };
  }

  // ── Selección de flujo ──────────────────────────────────────
  /**
   * Los disparadores de ese tipo, en flujos activos, que encajan con el evento
   * (`pick`: palabras, etiquetas, etapas, formularios). Primero los del número
   * concreto. Un flujo puede tener varios disparadores: cada uno cuenta.
   */
  private async candidates(
    channelId: string | null,
    triggerType: FlowTriggerType,
    pick?: (t: FlowTrigger) => boolean,
  ): Promise<Hit[]> {
    const rows = await this.prisma.flow.findMany({
      where: {
        isActive: true,
        OR: [{ channelId }, { channelId: null }],
        // jsonb @>: la lista contiene un disparador de ese tipo.
        triggers: { array_contains: [{ type: triggerType }] },
      },
      // Primero el del número concreto (en Postgres, DESC pone los nulos delante).
      orderBy: [{ channelId: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }],
    });
    const out: Hit[] = [];
    for (const r of rows) {
      const flow = this.toRow(r);
      for (const trigger of flow.triggers) {
        if (trigger.type === triggerType && (!pick || pick(trigger))) out.push({ flow, trigger });
      }
    }
    return out;
  }

  /**
   * El flujo por palabra clave que corresponde a este mensaje: alguna de sus
   * palabras aparece en el texto (sin mirar tildes ni mayúsculas) y cumple sus
   * condiciones y su horario.
   */
  private async keywordHit(channelId: string | null, text: string, ctx: () => Promise<CondCtx>): Promise<Hit | null> {
    const t = fold(text);
    if (!t) return null;
    // Sin tildes, mayúsculas ni signos: la frase de un anuncio vale aunque el
    // cliente la edite o la escriba sin «¡ !».
    const said = (k: FlowTrigger) => k.keywords.some((w) => containsLoosely(text, w));
    return this.firstPassing(await this.candidates(channelId, "keyword", said), ctx);
  }

  private async loadFlow(flowId: string): Promise<FlowRow | null> {
    const f = await this.prisma.flow.findUnique({ where: { id: flowId } });
    return f && f.isActive ? this.toRow(f) : null;
  }

  private toRow(f: {
    id: string;
    name: string;
    triggers: unknown;
    nodes: unknown;
    edges: unknown;
  }): FlowRow {
    return {
      id: f.id,
      name: f.name,
      triggers: parseTriggers(f.triggers),
      nodes: (f.nodes as FlowNode[] | null) ?? [],
      edges: (f.edges as FlowEdge[] | null) ?? [],
    };
  }
}

type Hit = { flow: FlowRow; trigger: FlowTrigger };

/** El anuncio guardado en la conversación (Conversation.referral), para las condiciones. */
function adOf(referral: unknown): CondCtx["ad"] {
  if (!referral || typeof referral !== "object") return null;
  const r = referral as { sourceId?: string | null; headline?: string | null; body?: string | null };
  return { id: r.sourceId ?? null, text: [r.headline, r.body].filter(Boolean).join(" ") };
}

/** Un horario ofrecido en «Agendar cita» (se guarda en la sesión para reconocer el elegido). */
interface OfferedSlot {
  id: string;
  start: string;
  staffId: string | null;
  title: string;
}

/** «jue, 10 dic · 10:00»: un horario en una opción de lista (hasta 24 caracteres). */
function slotTitle(date: string, time: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const day = new Intl.DateTimeFormat("es", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d, 12)));
  return `${day.replace(/\./g, "")} · ${time}`;
}

/** «Si no responde»: qué bloque esperaba y desde cuándo (si cambió algo después, no vale). */
export interface AnswerTimeoutJob {
  conversationId: string;
  orgId?: string;
  nodeId: string;
  run?: string;
  since: string;
}

/** Cómo se recorre un tramo del flujo. */
interface WalkOptions {
  /** Lo pidió un mensaje del cliente: si termina sin decirle nada, queda nota. */
  fromCustomer?: boolean;
  /** Ya se le respondió algo en este arranque (al saltar a otro flujo). */
  alreadySent?: boolean;
  /** Por qué no hay bloque por el que empezar, si no lo hay. */
  deadEnd?: string;
}

/** Lo que pasó, para comprobar al vencer la espera que sigue valiendo. */
interface TriggerEvent {
  stageId?: string;
  tag?: string;
  ownerId?: string | null;
}

export interface DelayedTriggerJob {
  orgId: string;
  flowId: string;
  triggerId: string;
  contactId: string;
  conversationId: string | null;
  event: TriggerEvent;
}

/** Etiqueta del evento contra el filtro del disparador (vacío = cualquiera). */
function tagMatches(t: FlowTrigger, tag: string): boolean {
  return t.config.tags.length === 0 || t.config.tags.some((x) => x.toLowerCase() === tag.toLowerCase());
}

interface FlowRow {
  id: string;
  name: string;
  triggers: FlowTrigger[];
  nodes: FlowNode[];
  edges: FlowEdge[];
}
