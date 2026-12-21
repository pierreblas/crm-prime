/**
 * Un cliente retira un mensaje que ya había enviado (Instagram lo avisa con
 * `is_deleted`). Lo que retiró deja de estar en Driony: ni el texto, ni el
 * adjunto, ni lo que la IA entendió de él. Es lo que Meta prueba al revisar
 * la app («unsent messages»).
 *
 *   npm run test:unsent --workspace=apps/api
 */
import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { MessagingService } from "../src/modules/messaging/messaging.service";

function serviceWith(message: Record<string, unknown> | null) {
  const updates: any[] = [];
  const removed: string[] = [];
  const emitted: any[] = [];
  const prisma = {
    message: {
      findUnique: async () => message,
      update: async (args: any) => (updates.push(args), {}),
    },
  } as any;
  const storage = { remove: async (id: string) => void removed.push(id) } as any;
  const events = { emit: (name: string, payload: any) => (emitted.push({ name, payload }), true) } as any;
  const no = {} as any;
  const svc = new MessagingService(prisma, no, no, no, no, storage, events, no, no, no, no);
  return { svc, updates, removed, emitted };
}

test("al retirar un mensaje de texto, el texto se quita y queda el aviso", async () => {
  const { svc, updates, removed, emitted } = serviceWith({ id: "m1", conversationId: "c1", direction: "INBOUND", mediaUrl: null });

  await svc.markDeletedByContact("mid-1");

  assert.deepEqual(updates, [{ where: { id: "m1" }, data: { content: null, transcript: null, mediaUrl: null, note: "El cliente eliminó este mensaje." } }]);
  assert.equal(removed.length, 0);
  assert.ok(emitted.some((e) => e.name === "inbox.changed" && e.payload.conversationId === "c1"), "la bandeja abierta lo ve al momento");
});

test("al retirar una foto o un audio, también se borra nuestra copia del archivo y su transcripción", async () => {
  const { svc, updates, removed } = serviceWith({ id: "m2", conversationId: "c1", direction: "INBOUND", mediaUrl: "storage://org-1/abc123#nombre=foto.jpg" });

  await svc.markDeletedByContact("mid-2");

  assert.deepEqual(removed, ["org-1/abc123"]);
  assert.equal(updates[0].data.mediaUrl, null);
  assert.equal(updates[0].data.transcript, null);
});

test("un aviso sobre un mensaje nuestro, o sobre uno que no conocemos, no borra nada", async () => {
  const ours = serviceWith({ id: "m3", conversationId: "c1", direction: "OUTBOUND", mediaUrl: "storage://org-1/x" });
  await ours.svc.markDeletedByContact("mid-3");
  assert.equal(ours.updates.length + ours.removed.length, 0);

  const unknown = serviceWith(null);
  await unknown.svc.markDeletedByContact("mid-4");
  assert.equal(unknown.updates.length, 0);
});

test("si el archivo no se puede borrar, el mensaje se limpia igual", async () => {
  const { svc, updates } = serviceWith({ id: "m5", conversationId: "c1", direction: "INBOUND", mediaUrl: "storage://org-1/roto" });
  (svc as any).storage.remove = async () => {
    throw new Error("almacén caído");
  };
  await svc.markDeletedByContact("mid-5");
  assert.equal(updates[0].data.content, null);
});

// ── Fuera de las 24 horas, solo una persona ───────────────────
// Entre las 24 h y los 7 días Meta deja responder con la etiqueta de «agente
// humano», que es solo para personas: la IA, los flujos y los avisos no la usan.

const HOUR = 3_600_000;
function sender(channelKind: string, hoursSinceWindowClosed: number) {
  const reached: string[] = [];
  const STOP = new Error("llegó a guardarlo");
  const prisma = {
    conversation: {
      findUnique: async () => ({ id: "c1", orgId: "org-1", channelKind, windowExpiresAt: new Date(Date.now() - hoursSinceWindowClosed * HOUR), status: "OPEN" }),
    },
    message: {
      create: async () => {
        reached.push("create");
        throw STOP;
      },
    },
  } as any;
  const no = {} as any;
  const svc = new MessagingService(prisma, no, no, no, no, no, { emit: () => true } as any, no, no, no, no);
  const send = (author: string) => svc.queueOutbound({ conversationId: "c1", type: "TEXT", text: "Hola" } as any, author as any);
  return { send, reached, STOP };
}

test("Instagram y Messenger, pasadas 24 h: una persona puede responder; la IA y los flujos, no", async () => {
  for (const channel of ["instagram", "messenger"]) {
    const s = sender(channel, 20); // la ventana cerró hace 20 h: van 44 h del último mensaje
    await assert.rejects(s.send("AI"), /solo puede responderle una persona del equipo/, channel);
    assert.equal(s.reached.length, 0, "lo automático ni se guarda");
    await assert.rejects(s.send("HUMAN"), s.STOP, "la persona pasa la regla y se guarda");
    assert.deepEqual(s.reached, ["create"]);
  }
});

test("pasados 7 días no escribe nadie, tampoco una persona", async () => {
  const s = sender("instagram", 24 * 6 + 1); // 7 días y una hora del último mensaje
  await assert.rejects(s.send("HUMAN"), /Pasaron más de 7 días/);
  await assert.rejects(s.send("AI"), /Pasaron más de 7 días/);
  assert.equal(s.reached.length, 0);
});

test("dentro de las 24 h responde cualquiera, también la IA", async () => {
  const s = sender("instagram", -3); // quedan 3 h de ventana
  await assert.rejects(s.send("AI"), s.STOP);
  assert.deepEqual(s.reached, ["create"]);
});

// ── El aviso de «mensaje retirado» no es una repetición del mensaje ──
import { metaMessageJobId, normalizeMetaMessaging } from "../src/modules/meta-leads/meta-messaging.types";

test("el aviso de mensaje retirado llega a procesarse: no comparte id de cola con el mensaje original", () => {
  const at = Date.now();
  const event = (message: Record<string, unknown>) =>
    normalizeMetaMessaging({ object: "instagram", entry: [{ id: "17800", time: at, messaging: [{ sender: { id: "1789" }, recipient: { id: "17800" }, timestamp: at, message }] }] } as any);
  const [sent] = event({ mid: "mid-A", text: "Hola" }) as any[];
  const [retry] = event({ mid: "mid-A", text: "Hola" }) as any[];
  const [unsent] = event({ mid: "mid-A", is_deleted: true }) as any[];

  assert.equal(unsent.kind, "message");
  assert.equal(unsent.isDeleted, true);
  assert.equal(metaMessageJobId(sent), metaMessageJobId(retry), "el mismo mensaje reintentado por Meta sigue entrando una sola vez");
  assert.notEqual(metaMessageJobId(sent), metaMessageJobId(unsent), "el retiro tiene su propio id");
  assert.equal(metaMessageJobId(unsent), metaMessageJobId(event({ mid: "mid-A", is_deleted: true })[0] as any), "y un retiro reintentado también entra una sola vez");
});
