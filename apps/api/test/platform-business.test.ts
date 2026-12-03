/**
 * Consola de plataforma › mercado: lo que contó cada empresa en el asistente
 * de bienvenida se lee campo a campo, sin romperse con perfiles viejos o a
 * medias.
 *
 *   npm run test:platformbusiness --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { BUSINESS_TYPES } from "@crm/shared";
import { readBusiness, readBusinessDetail } from "../src/modules/platform/platform-business";

const PROFILE = {
  businessType: "salud",
  description: "Clínica dental para familias",
  city: "  Arequipa ",
  website: "sonrisa.pe",
  agentName: "Sofía",
  goal: "agendar",
  tone: "formal",
  answers: { inventada: "algo", seguros: "Pacífico y Rímac", horario: "Av. Ejército 123, de 9 a 7" },
  extra: "",
  autopilot: true,
  welcome: true,
  hours: { days: "ls", from: "09:00", to: "19:00" },
  timezone: "America/Lima",
};

test("sin perfil guardado no hay negocio", () => {
  assert.equal(readBusiness(null), null);
  assert.equal(readBusiness(undefined), null);
  assert.equal(readBusiness([]), null);
  assert.equal(readBusiness({ city: "Lima" }), null);
  assert.equal(readBusinessDetail(null, null), null);
});

test("el listado lleva rubro, objetivo, ciudad y qué vende", () => {
  assert.deepEqual(readBusiness(PROFILE), {
    type: "salud",
    goal: "agendar",
    city: "Arequipa",
    description: "Clínica dental para familias",
  });
});

test("un rubro u objetivo que ya no existe no rompe la lectura", () => {
  const b = readBusiness({ businessType: "mascotas", goal: "conquistar", city: 42 });
  assert.deepEqual(b, { type: "otro", goal: null, city: "", description: "" });
});

test("la ficha pone las respuestas en el orden del rubro y con la pregunta en palabras", () => {
  const built = new Date("2026-12-01T15:00:00Z");
  const d = readBusinessDetail(PROFILE, built);
  assert.ok(d);
  assert.equal(d.tone, "formal");
  assert.equal(d.agentName, "Sofía");
  assert.equal(d.autopilot, true);
  assert.equal(d.hours, "de lunes a sábado de 09:00 a 19:00");
  assert.equal(d.builtAt, built.toISOString());
  // Las del catálogo primero, en su orden (horario va antes que seguros en
  // salud), y la clave desconocida al final y tal cual.
  const faq = BUSINESS_TYPES.salud.faq;
  const q = (key: string) => faq.find((f) => f.key === key)!.question;
  assert.deepEqual(
    d.answers.map((a) => a.question),
    [q("horario"), q("seguros"), "inventada"],
  );
  assert.equal(d.answers[1].answer, "Pacífico y Rímac");
});

test("horario: null es «a toda hora»; si falta o está mal guardado, no se inventa", () => {
  assert.equal(readBusinessDetail({ ...PROFILE, hours: null }, null)?.hours, "a toda hora");
  const { hours: _omit, ...withoutHours } = PROFILE;
  assert.equal(readBusinessDetail(withoutHours, null)?.hours, null);
  assert.equal(readBusinessDetail({ ...PROFILE, hours: { days: "xx" } }, null)?.hours, null);
});

test("respuestas vacías no se muestran y el perfil sin terminar no tiene fecha", () => {
  const d = readBusinessDetail({ ...PROFILE, answers: { horario: "   " } }, null);
  assert.deepEqual(d?.answers, []);
  assert.equal(d?.builtAt, null);
});
