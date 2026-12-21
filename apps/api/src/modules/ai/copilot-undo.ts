import { createHmac, timingSafeEqual } from "node:crypto";
import { COPILOT_UNDO_SECONDS } from "@crm/shared";
import { env } from "../../common/utils/env";

/**
 * El «Deshacer» de una acción que la persona confirmó en el copiloto.
 *
 * Deshacer es a veces algo que esa persona no puede hacer a mano (quitar una
 * oportunidad sin el permiso de eliminar, borrar una nota), y lo que hay que
 * revertir lo guarda el navegador. Por eso viaja firmado: el servidor solo
 * deshace lo que él mismo anotó, para esa persona y esa empresa, y durante un
 * par de minutos. Sin tabla ni memoria: sirve igual con varias instancias.
 */
export type UndoOp =
  | { t: "move_deal"; dealId: string; to: string; back: string; lostReason: string | null }
  | { t: "create_deal"; dealId: string; stageId: string }
  | { t: "assign_chat"; conversationId: string; to: string | null; back: string | null }
  | { t: "tag_contact"; contactId: string; added: string[]; removed: string[] }
  | { t: "add_note"; noteId: string }
  | { t: "save_draft"; conversationId: string; text: string; prev: { text: string; by: string } | null };

interface Envelope {
  v: 1;
  org: string;
  user: string;
  /** Hasta cuándo vale, en milisegundos. */
  exp: number;
  op: UndoOp;
}

/** Una clave solo para esto: una firma de aquí no sirve como ninguna otra cosa del sistema. */
function key(): Buffer {
  const secret = env("JWT_ACCESS_SECRET");
  if (!secret) throw new Error("Falta JWT_ACCESS_SECRET para firmar el deshacer del copiloto");
  return createHmac("sha256", secret).update("copilot-undo:v1").digest();
}

const sign = (body: string) => createHmac("sha256", key()).update(body).digest("base64url");

export function signUndo(org: string, user: string, op: UndoOp, now = Date.now()): { token: string; until: Date } {
  const exp = now + COPILOT_UNDO_SECONDS * 1000;
  const body = Buffer.from(JSON.stringify({ v: 1, org, user, exp, op } satisfies Envelope), "utf8").toString("base64url");
  return { token: `${body}.${sign(body)}`, until: new Date(exp) };
}

/** Lo que hay que deshacer, o null si la firma no es nuestra, caducó o es de otra persona o empresa. */
export function readUndo(token: string, org: string, user: string, now = Date.now()): UndoOp | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), "base64url");
  const good = Buffer.from(sign(body), "base64url");
  if (given.length !== good.length || !timingSafeEqual(given, good)) return null;
  try {
    const e = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Envelope;
    if (e.v !== 1 || e.org !== org || e.user !== user || !(e.exp > now)) return null;
    return e.op;
  } catch {
    return null;
  }
}
