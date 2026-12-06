/**
 * Cómo le llega un error a quien llama a la API: siempre con `message` en
 * texto, en su idioma. También los que un servicio lanza con el mensaje
 * marcado para traducir (`new XException(i18n(...))`), que antes salían como
 * `{"i18n": "…", "params": {…}}` y la web no sabía qué enseñar.
 *
 *   npm run test:errors --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { BadRequestException, ConflictException, ForbiddenException, HttpException, NotFoundException } from "@nestjs/common";
import { I18nExceptionFilter } from "../src/common/filters/i18n-exception.filter";
import { i18n } from "../src/i18n/i18n";

/** Pasa la excepción por el filtro como lo haría Nest y devuelve lo que se respondió. */
function respond(exception: unknown, acceptLanguage?: string): { status: number; body: Record<string, unknown> } {
  const out = { status: 0, body: {} as Record<string, unknown> };
  const res = {
    status(code: number) {
      out.status = code;
      return res;
    },
    json(body: Record<string, unknown>) {
      out.body = body;
      return res;
    },
  };
  const req = { method: "GET", url: "/prueba", headers: acceptLanguage ? { "accept-language": acceptLanguage } : {} };
  const host = { switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }) };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  new I18nExceptionFilter().catch(exception, host as any);
  return out;
}

test("un error lanzado con el mensaje marcado llega como texto, con la forma de siempre", () => {
  const missing = () => new ForbiddenException(i18n("apiKey.missingScopes", { name: "solo-metricas", missing: "contacts:write" }));

  assert.deepEqual(respond(missing(), "es"), {
    status: 403,
    body: { message: 'La clave "solo-metricas" no tiene permiso para esto (falta: contacts:write)', error: "Forbidden", statusCode: 403 },
  });
  // Sin idioma pedido, en inglés: es el idioma por defecto de la API.
  assert.deepEqual(respond(missing()), {
    status: 403,
    body: { message: 'The key "solo-metricas" lacks permission for this (missing: contacts:write)', error: "Forbidden", statusCode: 403 },
  });
});

test("vale para cualquier código: el motivo va en `message` y el tipo en `error`", () => {
  const sku = respond(new ConflictException(i18n("product.skuTaken", { sku: "CAM-001" })), "es-PE,es;q=0.9");
  assert.deepEqual(sku, { status: 409, body: { message: 'Ya existe un producto con el SKU "CAM-001"', error: "Conflict", statusCode: 409 } });

  const bad = respond(new BadRequestException(i18n("validation.required", { field: "nombre" })), "es");
  assert.deepEqual(bad.body, { message: "nombre: es obligatorio", error: "Bad Request", statusCode: 400 });

  // Un código sin nombre conocido no rompe la respuesta.
  const raro = respond(new HttpException(i18n("validation.required", { field: "x" }), 499), "es");
  assert.equal(raro.status, 499);
  assert.equal(raro.body.message, "x: es obligatorio");
  assert.equal(raro.body.statusCode, 499);
});

test("ninguna respuesta lleva la clave interna ni sus parámetros", () => {
  const { body } = respond(new ForbiddenException(i18n("apiKey.missingScopes", { name: "n", missing: "m" })), "es");
  assert.equal("i18n" in body, false);
  assert.equal("params" in body, false);
});

test("lo que ya funcionaba sigue igual: texto fijo, lista de campos y fallos no previstos", () => {
  // Texto fijo: en español tal cual, y con su tipo.
  assert.deepEqual(respond(new NotFoundException("Contacto no encontrado"), "es"), {
    status: 404,
    body: { message: "Contacto no encontrado", error: "Not Found", statusCode: 404 },
  });

  // Lista de campos (lo que arma la validación): cada uno traducido, en su orden.
  const campos = respond(
    new BadRequestException({ message: [i18n("validation.required", { field: "phone" }), "name: demasiado largo"], error: "Bad Request", statusCode: 400 }),
    "es",
  );
  assert.deepEqual(campos.body, { message: ["phone: es obligatorio", "name: demasiado largo"], error: "Bad Request", statusCode: 400 });

  // Un cuerpo propio con más datos se respeta entero.
  const propio = respond(new HttpException({ message: "Llegaste al límite", limit: 500, upgrade: "pro" }, 403), "es");
  assert.deepEqual(propio.body, { message: "Llegaste al límite", limit: 500, upgrade: "pro" });

  // Un fallo no previsto no cuenta nada de dentro.
  const boom = respond(new Error("connect ECONNREFUSED 10.0.0.5:5432"), "es");
  assert.equal(boom.status, 500);
  assert.deepEqual(boom.body, { statusCode: 500, message: "Error interno del servidor" });
});
