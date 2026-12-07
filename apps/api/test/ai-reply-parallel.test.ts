/**
 * La IA responde a varios chats a la vez. Sin base de datos ni Redis.
 *
 * Los turnos de respuesta salían de la fila de uno en uno, para todas las
 * empresas del servidor: con cada respuesta tardando medio minuto, una empresa
 * con muchos chats hacía esperar a las demás (y a sus propios clientes).
 *
 * Reglas que se comprueban:
 *  - sin configurar nada se redactan 10 respuestas a la vez; el servidor lo
 *    cambia con AI_REPLY_CONCURRENCY (1 = de una en una, como antes);
 *  - un valor que no es un entero positivo no deja a la IA parada, y hay techo;
 *  - el worker de la fila usa ese número;
 *  - en paralelo, un mismo chat sigue teniendo una sola respuesta en curso: el
 *    segundo turno vuelve a la fila; chats distintos no se esperan.
 *
 *   npm run test:aiparallel --workspace=apps/api
 */
import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { AI_REPLY_CONCURRENCY_MAX, aiReplyConcurrency } from "../src/modules/ai/ai-reply.rules";
import { AiReplyProcessor } from "../src/modules/ai/ai-reply.processor";
import { AutopilotService } from "../src/modules/ai/autopilot.service";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

test("sin configurar nada, la IA redacta 10 respuestas a la vez", () => {
  assert.equal(aiReplyConcurrency(undefined), 10);
});

test("el servidor lo sube o lo baja con AI_REPLY_CONCURRENCY; 1 es de una en una, como antes", () => {
  assert.equal(aiReplyConcurrency("4"), 4);
  assert.equal(aiReplyConcurrency("25"), 25);
  assert.equal(aiReplyConcurrency("1"), 1);
});

test("un valor que no es un entero positivo no deja a la IA parada: vale el de siempre", () => {
  for (const raw of ["", "abc", "0", "-3", "2.5", "10 chats"]) assert.equal(aiReplyConcurrency(raw), 10, `«${raw}»`);
});

test("tiene techo: un número enorme no abre cientos de llamadas al proveedor a la vez", () => {
  assert.equal(aiReplyConcurrency("5000"), AI_REPLY_CONCURRENCY_MAX);
  assert.equal(AI_REPLY_CONCURRENCY_MAX, 50);
});

test("el worker de la fila de respuestas trabaja con ese número (aquí, sin configurar: 10)", () => {
  // Lo que @nestjs/bullmq lee de la clase para crear el Worker de BullMQ.
  const options = Reflect.getMetadata("bullmq:worker_metadata", AiReplyProcessor) as { concurrency?: number } | undefined;
  assert.equal(options?.concurrency, aiReplyConcurrency(process.env.AI_REPLY_CONCURRENCY));
  assert.equal(options?.concurrency, 10);
});

// ── En paralelo, un chat sigue teniendo una sola respuesta en curso ──
const tick = () => new Promise((r) => setImmediate(r));

/** Un autopilot cuyo modelo «redacta» hasta que la prueba lo suelta. */
function autopilot() {
  const queued: Row[] = [];
  const writing: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const svc = Object.create(AutopilotService.prototype) as Row;
  svc.logger = { log: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined };
  svc.inFlight = new Set();
  svc.typing = () => undefined;
  svc.replyQueue = { add: async (_name: string, data: Row, opts: Row) => queued.push({ ...data, delay: opts.delay }) };
  svc.prisma = {
    // El mensaje por el que se pide el turno sigue siendo el último del cliente.
    message: { findFirst: async ({ where }: Row) => ({ id: `m-${where.conversationId}`, conversation: { orgId: "o1" } }) },
    conversation: {
      findUnique: async ({ where }: Row) => {
        writing.push(where.id);
        await gate;
        return null;
      },
    },
  };
  return { svc, queued, writing, release };
}

test("dos turnos del mismo chat a la vez: se redacta uno y el otro vuelve a la fila para dentro de 2 s", async () => {
  const a = autopilot();
  const first = a.svc.runIfLatest("cv1", "m-cv1");
  await tick();
  const second = a.svc.runIfLatest("cv1", "m-cv1");
  await tick();
  try {
    assert.deepEqual(a.writing, ["cv1"], "una sola respuesta en curso");
    assert.deepEqual(a.queued, [{ conversationId: "cv1", orgId: "o1", messageId: "m-cv1", delay: 2000 }]);
  } finally {
    a.release();
    await Promise.all([first, second]);
  }
  assert.equal(a.svc.inFlight.size, 0, "al terminar, el chat queda libre para el turno que volvió a la fila");
});

test("chats distintos no se esperan: se redactan a la vez", async () => {
  const a = autopilot();
  const turns = [a.svc.runIfLatest("cv1", "m-cv1"), a.svc.runIfLatest("cv2", "m-cv2")];
  await tick();
  assert.deepEqual([...a.writing].sort(), ["cv1", "cv2"]);
  assert.deepEqual(a.queued, []);
  a.release();
  await Promise.all(turns);
});
