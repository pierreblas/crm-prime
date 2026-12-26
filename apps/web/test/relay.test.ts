/**
 * El BFF reenvía al navegador la respuesta de la API tal cual. Una respuesta
 * «hecho, sin contenido» (204) no puede llevar cuerpo: si se reenviaba con un
 * cuerpo vacío, Node la rechazaba y el navegador veía un error aunque la API
 * ya había hecho el cambio (cambiar contraseña, cerrar sesiones).
 *
 *   npm run test:relay --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { relay } from "../src/lib/relay";

test("un 204 de la API llega al navegador como 204, sin cuerpo", async () => {
  const out = await relay(new Response(null, { status: 204 }));
  assert.equal(out.status, 204);
  assert.equal(out.ok, true);
  assert.equal(await out.text(), "");
});

test("una respuesta con cuerpo llega igual, como JSON", async () => {
  const body = JSON.stringify({ id: "s1" });
  const out = await relay(new Response(body, { status: 200 }));
  assert.equal(out.status, 200);
  assert.equal(out.headers.get("content-type"), "application/json");
  assert.equal(await out.text(), body);
});

test("un error de la API llega con su mensaje", async () => {
  const body = JSON.stringify({ message: "La contraseña actual no es correcta", statusCode: 401 });
  const out = await relay(new Response(body, { status: 401 }));
  assert.equal(out.status, 401);
  assert.equal(await out.text(), body);
});
