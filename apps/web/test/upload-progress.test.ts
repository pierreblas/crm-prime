/**
 * Subir un archivo avisando de cuánto lleva: la bandeja lo usa para que al
 * soltar o pegar un archivo se vea que está subiendo. fetch no da el avance
 * de la subida; XMLHttpRequest sí. Aquí va con un XMLHttpRequest simulado.
 *
 *   npm run test:uploadprogress --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { uploadWithProgress } from "../src/lib/upload";

type ProgressEventLike = { lengthComputable: boolean; loaded: number; total: number };

/** Un XMLHttpRequest de mentira que la prueba maneja a mano. */
class FakeXhr {
  static made: FakeXhr[] = [];
  upload: { onprogress: ((e: ProgressEventLike) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = "";
  opened: [string, string] | null = null;
  sent: unknown = undefined;
  aborted = false;
  constructor() {
    FakeXhr.made.push(this);
  }
  open(method: string, url: string) {
    this.opened = [method, url];
  }
  send(body: unknown) {
    this.sent = body;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  progress(loaded: number, total: number, lengthComputable = true) {
    this.upload.onprogress?.({ lengthComputable, loaded, total });
  }
  respond(status: number, text: string) {
    this.status = status;
    this.responseText = text;
    this.onload?.();
  }
}
const xhr = () => new FakeXhr() as unknown as XMLHttpRequest;
const last = () => FakeXhr.made.at(-1)!;

test("envía el formulario por POST, avisa del avance y devuelve lo que contestó el servidor", async () => {
  const body = { formulario: true } as unknown as FormData;
  const seen: { loaded: number; total: number }[] = [];
  const done = uploadWithProgress("/api/bff/media", body, { onProgress: (p) => seen.push(p), createXhr: xhr });
  const req = last();
  assert.deepEqual(req.opened, ["POST", "/api/bff/media"]);
  assert.equal(req.sent, body);
  req.progress(250, 1000);
  req.progress(1000, 1000);
  req.respond(201, "{\"mediaUrl\":\"storage://x\"}");
  assert.deepEqual(await done, { status: 201, text: "{\"mediaUrl\":\"storage://x\"}" });
  assert.deepEqual(seen, [{ loaded: 250, total: 1000 }, { loaded: 1000, total: 1000 }]);
});

test("si el navegador no sabe el total, el avance va sin total", async () => {
  const seen: { loaded: number; total: number }[] = [];
  const done = uploadWithProgress("/x", {} as FormData, { onProgress: (p) => seen.push(p), createXhr: xhr });
  last().progress(300, 0, false);
  last().respond(200, "{}");
  await done;
  assert.deepEqual(seen, [{ loaded: 300, total: 0 }]);
});

test("una respuesta de error no es un fallo de red: se devuelve con su estado para leer el mensaje", async () => {
  const done = uploadWithProgress("/x", {} as FormData, { createXhr: xhr });
  last().respond(413, "{\"message\":\"El archivo pesa demasiado\"}");
  assert.deepEqual(await done, { status: 413, text: "{\"message\":\"El archivo pesa demasiado\"}" });
});

test("sin conexión falla con un mensaje que se puede enseñar", async () => {
  const done = uploadWithProgress("/x", {} as FormData, { createXhr: xhr });
  last().onerror?.();
  await assert.rejects(done, /No se pudo subir el archivo.*conexión/);
});

test("cancelar corta la subida y termina como cancelación, no como error", async () => {
  const ctrl = new AbortController();
  const done = uploadWithProgress("/x", {} as FormData, { signal: ctrl.signal, createXhr: xhr });
  const req = last();
  ctrl.abort();
  assert.equal(req.aborted, true);
  await assert.rejects(done, (e: Error) => e.name === "AbortError");
});

test("si ya estaba cancelada, ni empieza", async () => {
  const ctrl = new AbortController();
  ctrl.abort();
  const before = FakeXhr.made.length;
  await assert.rejects(uploadWithProgress("/x", {} as FormData, { signal: ctrl.signal, createXhr: xhr }), (e: Error) => e.name === "AbortError");
  assert.equal(FakeXhr.made.length, before);
});

// ── uploadMediaWithProgress: antes de subir se renueva la sesión ──

/** Lo que pide el navegador, en orden: las llamadas a fetch y la subida. */
async function inBrowser(sessionStatus: number, sessionBody: unknown, run: (bff: typeof import("../src/lib/bff")) => Promise<unknown>) {
  const calls: string[] = [];
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = { fetch: g.fetch, XMLHttpRequest: g.XMLHttpRequest, window: g.window };
  g.fetch = async (url: string, init?: RequestInit) => {
    calls.push(`fetch ${init?.method ?? "GET"} ${url}`);
    if (url === "/api/bff/media") return new Response(JSON.stringify({ mediaUrl: "storage://y", fileName: "b.pdf" }), { status: 201 });
    return new Response(sessionBody === null ? null : JSON.stringify(sessionBody), { status: sessionStatus });
  };
  g.XMLHttpRequest = class extends FakeXhr {
    open(method: string, url: string) {
      calls.push(`subida ${method} ${url}`);
      super.open(method, url);
      queueMicrotask(() => this.respond(201, JSON.stringify({ mediaUrl: "storage://x", fileName: "a.pdf" })));
    }
  };
  const assigned: string[] = [];
  g.window = { location: { pathname: "/", search: "?c=1", assign: (u: string) => assigned.push(u) } };
  try {
    const bff = await import("../src/lib/bff");
    const result = await Promise.race([run(bff), new Promise((r) => setTimeout(() => r("sin terminar"), 300))]);
    return { calls, result, assigned };
  } finally {
    Object.assign(g, saved);
  }
}

test("antes de subir se renueva la sesión (la subida no pasa por el middleware), y después sube", async () => {
  const t = await inBrowser(204, null, (bff) => bff.uploadMediaWithProgress(new File(["x"], "a.pdf", { type: "application/pdf" })));
  assert.deepEqual(t.calls, ["fetch GET /api/bff/session", "subida POST /api/bff/media"]);
  assert.deepEqual(t.result, { mediaUrl: "storage://x", fileName: "a.pdf" });
});

test("si la sesión terminó, manda a entrar otra vez y no sube nada", async () => {
  const t = await inBrowser(401, { code: "SESSION_EXPIRED", message: "Tu sesión expiró" }, (bff) => bff.uploadMediaWithProgress(new File(["x"], "a.pdf")));
  assert.deepEqual(t.calls, ["fetch GET /api/bff/session"]);
  assert.equal(t.result, "sin terminar", "se queda esperando mientras navega, sin mostrar errores");
  assert.match(t.assigned[0] ?? "", /^\/auth\/expired\?callbackUrl=/);
});

test("las demás pantallas que suben archivos (plantillas, flujos, correo…) también renuevan la sesión antes", async () => {
  const t = await inBrowser(204, null, (bff) => bff.uploadMedia(new File(["x"], "b.pdf", { type: "application/pdf" })));
  assert.deepEqual(t.calls, ["fetch GET /api/bff/session", "fetch POST /api/bff/media"]);
  assert.deepEqual(t.result, { mediaUrl: "storage://y", fileName: "b.pdf" });
});
