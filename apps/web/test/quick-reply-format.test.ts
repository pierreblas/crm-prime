/**
 * «Mensaje normal» en Plantillas: por dentro es una respuesta rápida. Al crear
 * una plantilla se elige primero si es un mensaje normal (sin Meta, solo para
 * chats abiertos) o una plantilla de Meta. Pedido del dueño el 2026-12-15.
 *
 *   npm run test:quickreplyformat --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderQuickReply } from "@crm/shared";
import {
  cleanShortcut,
  fillQuickSample,
  matchesQuickSearch,
  shortcutFromName,
  shortcutProblem,
  usesQuickFields,
} from "../src/features/campaigns/quickReplyFormat";

test("el atajo sale del nombre, sin tildes ni espacios", () => {
  assert.equal(shortcutFromName("Lista de precios"), "/lista-de-precios");
  assert.equal(shortcutFromName("  Envío a Lima!! "), "/envio-a-lima");
  assert.equal(shortcutFromName("Horario_atención"), "/horario_atencion");
  assert.equal(shortcutFromName(""), "/");
  assert.ok(shortcutFromName("a".repeat(80)).length <= 32);
});

test("el campo del atajo siempre empieza por / y no admite otra cosa", () => {
  assert.equal(cleanShortcut("precio"), "/precio");
  assert.equal(cleanShortcut("/Precio Final"), "/preciofinal");
  assert.equal(cleanShortcut("/pre/cio"), "/precio");
  assert.equal(cleanShortcut(""), "/");
});

test("dice qué le falta al atajo", () => {
  assert.match(shortcutProblem("/", [])!, /Ponle un atajo/);
  assert.match(shortcutProblem("/precio", ["/precio"])!, /Ya tienes otro/);
  assert.equal(shortcutProblem("/precio", ["/envio"]), null);
});

test("la vista previa pone datos de ejemplo igual que la bandeja pone los del cliente", () => {
  const body = "Hola {{nombre}}, te llamo al {{ telefono }}. {{NOMBRE}} {{otro}}";
  assert.equal(fillQuickSample(body), "Hola Ana, te llamo al +51 987 654 321. Ana {{otro}}");
  // Lo que hace la bandeja al insertarlo: los mismos huecos.
  assert.equal(renderQuickReply(body, { name: "Ana", phone: "+51 987 654 321" }), fillQuickSample(body));
  assert.equal(usesQuickFields(body), true);
  assert.equal(usesQuickFields("Hola, ¿en qué te ayudo?"), false);
  // La expresión con /g no se queda «a medias» entre llamadas.
  assert.equal(usesQuickFields("Hola {{nombre}}"), true);
  assert.equal(usesQuickFields("Hola {{nombre}}"), true);
});

test("se busca por nombre, atajo o texto, sin tildes", () => {
  const r = { title: "Envío a provincia", shortcut: "/envio", body: "Enviamos por Shalom" };
  assert.ok(matchesQuickSearch(r, "envio"));
  assert.ok(matchesQuickSearch(r, "/env"));
  assert.ok(matchesQuickSearch(r, "SHALOM"));
  assert.ok(!matchesQuickSearch(r, "precio"));
});
