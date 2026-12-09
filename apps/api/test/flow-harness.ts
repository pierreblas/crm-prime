/**
 * El motor de flujos de verdad sobre una base y una mensajería de mentira,
 * para las pruebas de flujos. No es una prueba: lo importan las que sí lo son.
 */
import { FlowEngineService } from "../src/modules/ai/flow-engine.service";

export type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export const CONV = "cv1";
export const node = (id: string, type: string, data: Row = {}) => ({ id, type, position: { x: 0, y: 0 }, data });
export const edge = (source: string, target: string, sourceHandle: string | null = null) => ({ id: `${source}-${target}-${sourceHandle}`, source, target, sourceHandle });
const trigger = (type: string, extra: Row = {}) => ({ id: "t1", type, keywords: [], config: {}, conditions: { match: "all", rules: [] }, delayMin: 0, activeHours: null, ...extra });
export const keyword = (...keywords: string[]) => [trigger("keyword", { keywords })];
export const tagged = () => [trigger("tag_added", { config: { tags: [] } })];

const USERS = [
  { id: "admin1", name: "Andrea", role: "ADMIN", isActive: true },
  { id: "carla", name: "Carla Vega", role: "AGENT", isActive: true },
];

export function setup(flows: Row[], opts: { contact?: Row; assignedAgentId?: string | null; sendError?: string; bookings?: Row; referral?: Row | null } = {}) {
  const FLOWS = flows.map((f) => ({ isActive: true, channelId: null, updatedAt: new Date(), ...f }));
  const messages: Row[] = [];
  const sessions = new Map<string, Row>();
  const sent: string[] = [];
  const notes: string[] = [];
  const jobs: Array<{ name: string; data: Row; opts: Row }> = [];
  const events: Array<{ name: string; payload: Row }> = [];
  const runs: Row[] = [];
  const interactive: Row[] = [];
  let seq = 0;
  const contact = { id: "ct1", orgId: "org1", phone: "+51999999999", name: "Ana", optIn: true, sourceId: null, metadata: null, tags: [], ...opts.contact };
  const convo = { id: CONV, orgId: "org1", contactId: contact.id, channelId: null, status: "OPEN", referral: opts.referral ?? null, assignedAgentId: opts.assignedAgentId ?? null, aiMode: "OFF", updatedAt: new Date() };
  const lastOf = (where: Row) => messages.filter((m) => m.conversationId === where.conversationId && (!where.direction || m.direction === where.direction)).at(-1) ?? null;
  const prisma = {
    conversation: { findUnique: async () => ({ ...convo, contact }), findFirst: async () => ({ id: convo.id, channelId: null }) },
    contact: {
      findUnique: async () => contact,
      update: async ({ data }: Row) => Object.assign(contact, data),
    },
    deal: { findFirst: async () => null },
    user: {
      findFirst: async ({ where }: Row = {}) => (where?.id ? (USERS.find((u) => u.id === where.id && u.isActive) ?? null) : USERS[0]),
      findMany: async ({ where }: Row = {}) => USERS.filter((u) => u.isActive && (!where?.role || u.role === where.role) && (!where?.id?.in || where.id.in.includes(u.id))),
    },
    message: {
      findFirst: async ({ where }: Row) => (where.id ? (messages.find((m) => m.id === where.id) ?? null) : lastOf(where)),
      count: async ({ where }: Row) => messages.filter((m) => m.conversationId === where.conversationId && (!where.direction || m.direction === where.direction)).length,
    },
    flow: {
      findMany: async ({ where }: Row) => FLOWS.filter((f) => f.isActive && f.triggers.some((t: Row) => t.type === where.triggers.array_contains[0].type)),
      findUnique: async ({ where }: Row) => FLOWS.find((f) => f.id === where.id) ?? null,
    },
    flowRun: {
      create: async ({ data }: Row) => {
        const run = { id: `run${++seq}`, startedAt: new Date(), endedAt: null, lastNodeId: null, note: null, ...data };
        runs.push(run);
        return run;
      },
      update: async ({ where, data }: Row) => Object.assign(runs.find((r) => r.id === where.id) ?? {}, data),
    },
    flowSession: {
      findUnique: async ({ where }: Row) => (sessions.has(where.conversationId) ? { ...sessions.get(where.conversationId) } : null),
      upsert: async ({ where, create, update }: Row) => {
        const prev = sessions.get(where.conversationId);
        const next = prev ? { ...prev, ...update, updatedAt: new Date() } : { id: `fs${++seq}`, currentNodeId: null, createdAt: new Date(), startedAt: null, ...create, updatedAt: new Date() };
        sessions.set(where.conversationId, next);
        return next;
      },
      update: async ({ where, data }: Row) => {
        const next = { ...sessions.get(where.conversationId), ...data, updatedAt: new Date() };
        sessions.set(where.conversationId, next);
        return next;
      },
    },
  };
  const messaging = {
    queueOutbound: async (d: Row) => {
      if (opts.sendError) throw new Error(opts.sendError);
      sent.push(d.text ?? d.caption ?? `[${d.type}]`);
    },
    queueInteractive: async (d: Row) => {
      sent.push(d.body);
      interactive.push(d);
    },
    setStatus: async () => undefined,
    setAiMode: async () => undefined,
    addNote: async (_c: string, _u: string, text: string) => void notes.push(text),
  };
  const queue = { add: async (name: string, data: Row, o: Row = {}) => void jobs.push({ name, data, opts: o }) };
  const bus = { emit: (name: string, payload: Row) => (events.push({ name, payload }), true) };
  const engine = new FlowEngineService(prisma as never, {} as never, messaging as never, {} as never, queue as never, bus as never, {} as never, (opts.bookings ?? {}) as never);
  const push = (content: string, payload: string | null = null) => {
    const id = `m${++seq}`;
    messages.push({ id, conversationId: CONV, direction: "INBOUND", type: "TEXT", content, transcript: null, buttonPayload: payload, referral: null, createdAt: new Date() });
    return id;
  };
  const says = async (content: string, payload: string | null = null) => engine.onInbound(CONV, push(content, payload));
  /** El primer mensaje de una conversación nueva (como la abre el webhook). */
  const firstMessage = async (content: string) => engine.onCreated(CONV, push(content));
  return { engine, prisma, contact, convo, says, firstMessage, push, sent, notes, jobs, events, runs, interactive, session: () => sessions.get(CONV) ?? null };
}
