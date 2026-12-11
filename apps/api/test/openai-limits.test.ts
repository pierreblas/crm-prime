import assert from "node:assert/strict";
import { test } from "node:test";
import { outputLimit } from "../src/modules/ai/providers/openai-llm.provider";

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
