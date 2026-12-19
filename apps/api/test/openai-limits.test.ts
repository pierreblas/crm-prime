import assert from "node:assert/strict";
import { test } from "node:test";
import { AI_INCLUDED_MODEL, AI_TOKEN_COST_USD, estimateAiCost, successorOfModel } from "@crm/shared";
import { OpenAILLMProvider, OpenAiModelGone, outputLimit } from "../src/modules/ai/providers/openai-llm.provider";
import { visionModel } from "../src/modules/ai/media-understanding.service";

// Lo que acepta cada familia de modelos de OpenAI en Chat Completions, medido contra la API el
// 11-12-2026 (el día que OpenAI apagó gpt-5-mini y la IA incluida dejó de responder):
//   · gpt-4o / gpt-4.1: max_tokens, sin razonamiento.
//   · gpt-5.1 y gpt-5.2: max_completion_tokens y reasoning_effort, también con herramientas.
//   · gpt-5.4 en adelante y todo gpt-6: rechazan max_tokens y, con herramientas, cualquier
//     reasoning_effort que no sea «none» («Function tools with reasoning_effort are not supported
//     … in /v1/chat/completions»).

test("los modelos sin razonamiento siguen con max_tokens", () => {
  for (const model of ["gpt-4.1-mini", "gpt-4o-mini", "gpt-4o", "un-modelo-de-otro-proveedor"]) {
    assert.deepEqual(outputLimit(model, 1024, "low"), { max_tokens: 1024 }, model);
    assert.deepEqual(outputLimit(model, 1024, "low", true), { max_tokens: 1024 }, `${model} con herramientas`);
  }
});

test("gpt-6 pide max_completion_tokens, no max_tokens", () => {
  for (const model of ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol"]) {
    const limit = outputLimit(model, 1024, "low");
    assert.equal("max_tokens" in limit, false, model);
    assert.deepEqual(limit, { max_completion_tokens: 1024 + 4096, reasoning_effort: "low" }, model);
  }
});

test("desde gpt-5.4, con herramientas el razonamiento va en «none»", () => {
  for (const model of ["gpt-5.4-mini", "gpt-5.4-nano", "gpt-5.4", "gpt-5.5", "gpt-5.6-luna", "gpt-5.6-terra", "gpt-6-luna", "gpt-6.1-terra"]) {
    for (const effort of ["low", "medium", "high", "max", undefined]) {
      assert.deepEqual(outputLimit(model, 1024, effort, true), { max_completion_tokens: 1024, reasoning_effort: "none" }, `${model} · ${effort}`);
    }
  }
});

test("desde gpt-5.4, sin herramientas el razonamiento se respeta", () => {
  assert.deepEqual(outputLimit("gpt-6-luna", 256, "low"), { max_completion_tokens: 256 + 4096, reasoning_effort: "low" });
  assert.deepEqual(outputLimit("gpt-5.4-mini", 256, "high"), { max_completion_tokens: 256 + 4096, reasoning_effort: "high" });
  assert.deepEqual(outputLimit("gpt-6.1-terra", 256), { max_completion_tokens: 256 + 4096, reasoning_effort: "medium" });
});

test("gpt-5.1 y gpt-5.2 aceptan razonamiento con herramientas: no se les quita", () => {
  for (const model of ["gpt-5.1", "gpt-5.2", "gpt-5.2-2025-12-11"]) {
    assert.deepEqual(outputLimit(model, 1024, "low", true), { max_completion_tokens: 1024 + 4096, reasoning_effort: "low" }, model);
  }
});

// ── Modelos retirados: el relevo automático ───────────────────
// El 11-12-2026 OpenAI apagó gpt-5-mini y la IA incluida dejó de responder hasta que alguien
// cambió el modelo a mano. Desde el 19-12-2026 la incluida usa gpt-5.6-luna y, si OpenAI
// responde que un modelo ya no existe, se sigue contestando con su relevo.
//   npm run test:openailimits --workspace=apps/api

const GONE = (model: string, retired = true) =>
  new Response(
    JSON.stringify({
      error: {
        message: retired ? `The model \`${model}\` has been deprecated, learn more here: https://platform.openai.com/docs/deprecations` : `The model \`${model}\` does not exist or you do not have access to it.`,
        type: "invalid_request_error",
        param: null,
        code: "model_not_found",
      },
    }),
    { status: 404 },
  );
const OK = (model: string, content = "¡Hola!") =>
  new Response(JSON.stringify({ id: "r1", model, choices: [{ finish_reason: "stop", message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 3 } }), { status: 200 });

/** El adaptador de verdad con una «OpenAI» de mentira que solo conoce los modelos de `alive`. */
function provider(opts: { model: string; included?: boolean; alive: string[]; retired?: boolean; status?: number }) {
  const sent: Record<string, any>[] = [];
  const errors: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    if (opts.status) return new Response("{}", { status: opts.status });
    return opts.alive.includes(body.model) ? OK(body.model, body.response_format ? '{"intent":"saludo","sentiment":"positive","urgency":"low","requiresHuman":false}' : "¡Hola!") : GONE(body.model, opts.retired ?? true);
  }) as never;
  const p = new OpenAILLMProvider(
    { resolveFor: async () => ({ apiKey: "sk-prueba", model: opts.model, baseUrl: null, included: opts.included ?? false, billingMode: opts.included ? "MANAGED" : "BYOK" }) } as never,
    { record: () => undefined } as never,
  );
  (p as any).logger = { error: (m: string) => errors.push(m), debug: () => undefined, warn: () => undefined };
  return { p, sent, errors, restore: () => (globalThis.fetch = realFetch) };
}
const TOOL = [{ name: "search_products", description: "Busca en el catálogo", input_schema: { type: "object", properties: {} } }];
const ask = (p: OpenAILLMProvider, model?: string) => p.generate({ system: "Eres Lia.", messages: [{ role: "user", content: "hola" }], tools: TOOL, model });

test("la IA incluida usa un modelo vigente, de los que van con herramientas sin razonar", () => {
  assert.equal(AI_INCLUDED_MODEL, "gpt-5.6-luna");
  assert.equal(successorOfModel(AI_INCLUDED_MODEL), null, "no tiene fecha de retiro: no hay relevo que buscarle");
  assert.deepEqual(outputLimit(AI_INCLUDED_MODEL, 1024, "low", true), { max_completion_tokens: 1024, reasoning_effort: "none" });
  // 95 % de entrada a 0,20 y 5 % de salida a 1,20 USD por millón.
  assert.equal(Math.round(AI_TOKEN_COST_USD * 1e6 * 100) / 100, 0.25);
  assert.equal(estimateAiCost(AI_INCLUDED_MODEL, 950_000, 50_000), 0.25);
});

test("cada modelo retirado tiene su relevo: los pequeños a luna, los grandes a terra", () => {
  for (const m of ["gpt-4o-mini", "gpt-4o-mini-2024-07-18", "gpt-4.1-mini", "gpt-4.1-mini-2025-04-14", "gpt-4.1-nano", "gpt-5-mini", "gpt-5-mini-2025-08-07", "gpt-5-nano", "gpt-5.4-nano"]) {
    assert.equal(successorOfModel(m), "gpt-5.6-luna", m);
  }
  for (const m of ["gpt-4o", "gpt-4o-2024-11-20", "gpt-4.1", "gpt-4.1-2025-04-14", "gpt-5", "gpt-5-2025-08-07", "gpt-5.1", "chatgpt-4o-latest"]) {
    assert.equal(successorOfModel(m), "gpt-6.1-terra", m);
  }
  // Los vigentes, los de otro proveedor y los que no son de chat no se tocan.
  for (const m of ["gpt-5.6-luna", "gpt-5.4-mini", "gpt-5.2", "gpt-6.1-terra", "gpt-6-luna", "o4-mini", "claude-haiku-4-5", "gpt-4o-mini-transcribe", "gpt-4o-transcribe", "un-modelo-a-mano"]) {
    assert.equal(successorOfModel(m), null, m);
  }
});

test("si OpenAI retiró el modelo de la IA incluida, se responde con el relevo y con SUS límites", async () => {
  // El servidor se quedó con AI_INCLUDED_MODEL=gpt-4.1-mini y llegó el 14-01-2027.
  const { p, sent, errors, restore } = provider({ model: "gpt-4.1-mini", included: true, alive: ["gpt-5.6-luna"] });
  try {
    const r = await ask(p);
    assert.equal(r.model, "gpt-5.6-luna", "queda registrado el modelo que respondió de verdad");
    assert.equal((r.content[0] as any).text, "¡Hola!");
    assert.deepEqual(sent.map((b) => b.model), ["gpt-4.1-mini", "gpt-5.6-luna"]);
    assert.deepEqual([sent[0]!.max_tokens, sent[0]!.max_completion_tokens], [1024, undefined]);
    // gpt-5.6 rechaza max_tokens y, con herramientas, razonar: el relevo va con lo suyo.
    assert.deepEqual([sent[1]!.max_tokens, sent[1]!.max_completion_tokens, sent[1]!.reasoning_effort], [undefined, 1024, "none"]);
    assert.equal(sent[1]!.tools.length, 1, "con las mismas herramientas");
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /ya no ofrece el modelo gpt-4\.1-mini: se responde con gpt-5\.6-luna.*AI_INCLUDED_MODEL/);
    // La siguiente no vuelve a preguntar por el retirado ni a avisar.
    await ask(p);
    assert.deepEqual(sent.map((b) => b.model), ["gpt-4.1-mini", "gpt-5.6-luna", "gpt-5.6-luna"]);
    assert.equal(errors.length, 1);
  } finally {
    restore();
  }
});

test("con clave propia, el agente que tenía un modelo retirado sigue contestando", async () => {
  const { p, sent, errors, restore } = provider({ model: "gpt-4o-mini", alive: ["gpt-5.6-luna", "gpt-6.1-terra"] });
  try {
    assert.equal((await ask(p, "gpt-4o")).model, "gpt-6.1-terra", "el grande, al grande");
    assert.equal((await ask(p, "gpt-4o-mini")).model, "gpt-5.6-luna", "el pequeño, al pequeño");
    assert.deepEqual(sent.map((b) => b.model), ["gpt-4o", "gpt-6.1-terra", "gpt-4o-mini", "gpt-5.6-luna"]);
    assert.match(errors[0]!, /Conviene elegir un modelo vigente/);
  } finally {
    restore();
  }
});

test("si es la cuenta la que no tiene el modelo (no un retiro), se usa el relevo pero se vuelve a probar", async () => {
  const { p, sent, restore } = provider({ model: "gpt-4.1-mini", alive: ["gpt-5.6-luna"], retired: false });
  try {
    await ask(p);
    await ask(p);
    assert.deepEqual(sent.map((b) => b.model), ["gpt-4.1-mini", "gpt-5.6-luna", "gpt-4.1-mini", "gpt-5.6-luna"]);
  } finally {
    restore();
  }
});

test("un modelo desconocido que no existe: con clave propia falla (y lo dice); con la incluida va al de serie", async () => {
  const own = provider({ model: "mi-modelo-a-medida", alive: [] });
  try {
    await assert.rejects(ask(own.p), (e: any) => e instanceof OpenAiModelGone && /OpenAI 404/.test(e.message) && /mi-modelo-a-medida/.test(e.message));
    assert.equal(own.sent.length, 1, "no hay relevo que probar");
  } finally {
    own.restore();
  }
  const inc = provider({ model: "gpt-9-inventado", included: true, alive: [AI_INCLUDED_MODEL] });
  try {
    assert.equal((await ask(inc.p)).model, AI_INCLUDED_MODEL);
  } finally {
    inc.restore();
  }
});

test("si también falla el relevo, el error sale tal cual (sin bucle)", async () => {
  const { p, sent, restore } = provider({ model: "gpt-4.1-mini", included: true, alive: [] });
  try {
    await assert.rejects(ask(p), (e: any) => e instanceof OpenAiModelGone && e.model === "gpt-5.6-luna");
    assert.equal(sent.length, 2);
  } finally {
    restore();
  }
});

test("otros errores de OpenAI no cambian de modelo", async () => {
  const { p, sent, restore } = provider({ model: "gpt-4.1-mini", included: true, alive: [], status: 429 });
  try {
    await assert.rejects(ask(p), /OpenAI 429/);
    assert.equal(sent.length, 1);
  } finally {
    restore();
  }
});

test("clasificar un mensaje también sigue con el relevo", async () => {
  const { p, sent, restore } = provider({ model: "gpt-4.1-mini", included: true, alive: ["gpt-5.6-luna"] });
  try {
    const c = await p.classify("hola");
    assert.equal(c.intent, "saludo");
    assert.deepEqual(sent.map((b) => [b.model, b.max_tokens, b.max_completion_tokens]), [["gpt-4.1-mini", 256, undefined], ["gpt-5.6-luna", undefined, 256 + 4096]]);
  } finally {
    restore();
  }
});

test("las fotos se describen con un modelo vigente", () => {
  for (const m of ["gpt-5.6-luna", "gpt-5.4-mini", "gpt-5.2", "gpt-6.1-terra"]) assert.equal(visionModel(m), m, `${m}: el de la empresa`);
  for (const m of ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini", "gpt-4o", "gpt-5-mini", "gpt-5", "o4-mini", "claude-haiku-4-5", ""]) assert.equal(visionModel(m), AI_INCLUDED_MODEL, `${m || "(ninguno)"}: el de la IA incluida`);
});
