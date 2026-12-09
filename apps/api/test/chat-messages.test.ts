/**
 * Los mensajes que se ven al abrir un chat.
 *
 * La ventana del chat pide los mensajes con un tope. Hasta el 2026-12-07 el
 * tope se quedaba con los PRIMEROS (los más antiguos): en un chat largo, lo que
 * escribía el cliente y lo que se le respondía dejaba de verse, aunque la fila
 * de la lista sí enseñaba el último mensaje. Pasaba sobre todo con el historial
 * que trae la coexistencia, que entra con su fecha original y ocupa el cupo.
 *
 * Sin base de datos: una tabla de mensajes en memoria que ordena y corta como
 * la de verdad.
 *
 *   npm run test:chatmessages --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { CHAT_MESSAGES, MessagingService } from "../src/modules/messaging/messaging.service";

type Row = { id: string; conversationId: string; createdAt: Date; content: string } & Record<string, unknown>;
type Order = Record<string, "asc" | "desc">;
type Args = { where?: { conversationId?: string }; orderBy?: Order | Order[]; take?: number };

/** La tabla de mensajes: filtra por chat, ordena por lo que se pida y corta (un `take` negativo son los últimos). */
function service(rows: Row[]) {
  const findMany = async (a: Args) => {
    const order = a.orderBy ? (Array.isArray(a.orderBy) ? a.orderBy : [a.orderBy]) : [];
    const sorted = rows
      .filter((r) => !a.where?.conversationId || r.conversationId === a.where.conversationId)
      .sort((x, y) => {
        for (const o of order) {
          const [field, dir] = Object.entries(o)[0]!;
          const p = x[field] instanceof Date ? (x[field] as Date).getTime() : String(x[field]);
          const q = y[field] instanceof Date ? (y[field] as Date).getTime() : String(y[field]);
          if (p !== q) return (p < q ? -1 : 1) * (dir === "desc" ? -1 : 1);
        }
        return 0;
      });
    if (a.take === undefined) return sorted;
    return a.take < 0 ? sorted.slice(a.take) : sorted.slice(0, a.take);
  };
  const svc = Object.create(MessagingService.prototype) as Record<string, unknown>;
  svc.prisma = { message: { findMany } };
  return svc as unknown as MessagingService;
}

const DAY = 24 * 60 * 60 * 1000;
const HOY = Date.UTC(2026, 11, 7, 15, 0);
let n = 0;
const msg = (conversationId: string, at: number, content: string, direction: "INBOUND" | "OUTBOUND" = "INBOUND"): Row => ({
  id: `m${String(++n).padStart(5, "0")}`,
  conversationId,
  direction,
  type: "TEXT",
  author: direction === "INBOUND" ? "CONTACT" : "HUMAN",
  content,
  mediaUrl: null,
  status: "DELIVERED",
  createdAt: new Date(at),
});

test("en un chat largo se ven los últimos mensajes, no los primeros", async () => {
  // Meses de conversación traídos del celular (con su fecha original)…
  const historial = Array.from({ length: CHAT_MESSAGES + 40 }, (_, i) => msg("cv1", HOY - 90 * DAY + i * 60_000, `historial ${i}`));
  // …y lo de hoy: el cliente escribe y se le responde.
  const hoy = [
    msg("cv1", HOY, "Hola, ¿sigue disponible?"),
    msg("cv1", HOY + 60_000, "Sí, claro. ¿Para cuándo lo necesitas?", "OUTBOUND"),
    msg("cv1", HOY + 120_000, "Para el viernes"),
  ];
  const list = await service([...historial, ...hoy]).getMessages("cv1");

  assert.equal(list.length, CHAT_MESSAGES);
  assert.deepEqual(
    list.slice(-3).map((m) => m.content),
    ["Hola, ¿sigue disponible?", "Sí, claro. ¿Para cuándo lo necesitas?", "Para el viernes"],
    "lo último que se habló tiene que estar, y al final",
  );
  assert.equal(list[0]!.content, "historial 43", "lo que se deja fuera es lo más antiguo");
});

test("llegan en orden de tiempo, del más antiguo al más reciente", async () => {
  const rows = Array.from({ length: CHAT_MESSAGES + 10 }, (_, i) => msg("cv1", HOY + i * 1000, `mensaje ${i}`));
  // La base no promete ningún orden si no se le pide.
  const list = await service([...rows].reverse()).getMessages("cv1");
  for (let i = 1; i < list.length; i++) {
    assert.ok(new Date(list[i - 1]!.createdAt) <= new Date(list[i]!.createdAt), `desordenado en ${i}`);
  }
  assert.equal(list[list.length - 1]!.content, `mensaje ${CHAT_MESSAGES + 9}`);
});

test("dos mensajes con la misma fecha salen siempre en el mismo orden", async () => {
  // El historial viene con fechas al segundo: varios mensajes comparten instante.
  const rows = Array.from({ length: CHAT_MESSAGES + 6 }, (_, i) => msg("cv1", HOY, `mismo instante ${i}`));
  const a = await service(rows).getMessages("cv1");
  const b = await service([...rows].reverse()).getMessages("cv1");
  assert.deepEqual(a.map((m) => m.id), b.map((m) => m.id));
  assert.equal(a.length, CHAT_MESSAGES);
});

test("un chat corto llega entero y solo con sus mensajes", async () => {
  const rows = [
    msg("cv1", HOY, "Hola"),
    msg("cv2", HOY + 1000, "Mensaje de otro chat"),
    msg("cv1", HOY + 2000, "¿Tienen stock?"),
    msg("cv1", HOY + 3000, "Sí, tenemos", "OUTBOUND"),
  ];
  const list = await service(rows).getMessages("cv1");
  assert.deepEqual(list.map((m) => m.content), ["Hola", "¿Tienen stock?", "Sí, tenemos"]);
});
