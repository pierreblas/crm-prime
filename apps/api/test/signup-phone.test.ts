/**
 * El WhatsApp de quien da de alta una empresa.
 *
 * Hasta el 2026-12-07 el alta solo pedía correo: a quien se registraba y no
 * llegaba a conectar su número no había forma de escribirle para ayudarle a
 * empezar. Ahora el alta pide su WhatsApp, lo guarda en formato internacional
 * en el administrador de la empresa y sin él no se crea nada.
 *
 * El esquema, y el alta sobre una base de mentira.
 *
 *   npm run test:signupphone --workspace=apps/api
 */
import "./email-env";
import test from "node:test";
import assert from "node:assert/strict";
import { JwtService } from "@nestjs/jwt";
import { registerOrgSchema, signupAccountStepSchema } from "@crm/shared";

import { SystemMailer } from "../src/modules/auth/system-mailer";
import { OrganizationService } from "../src/modules/organizations/organization.service";
import { SignupVerificationService } from "../src/modules/organizations/signup-verification.service";

process.env.JWT_ACCESS_SECRET ??= "secreto-de-prueba";
delete process.env.MAIL_SMTP_HOST;

type Row = Record<string, any>;

const base = () => ({
  companyName: "Clínica Sol",
  slug: `sol-${Math.random().toString(36).slice(2, 8)}`,
  adminName: "Ana",
  adminEmail: "ana@clinicasol.pe",
  password: "clave-larga-123",
});

test("sin WhatsApp no hay alta, y el error señala ese campo", () => {
  for (const adminPhone of [undefined, "", "   "]) {
    const r = registerOrgSchema.safeParse({ ...base(), ...(adminPhone === undefined ? {} : { adminPhone }) });
    assert.equal(r.success, false, `pasó con ${JSON.stringify(adminPhone)}`);
    assert.deepEqual(r.error!.issues[0]!.path, ["adminPhone"]);
  }
});

test("el número queda en formato internacional, se escriba como se escriba", () => {
  for (const [escrito, guardado] of [
    ["+51 987 654 321", "+51987654321"],
    ["+51-987-654-321", "+51987654321"],
    ["0051 987 654 321", "+51987654321"],
    ["  +52 1 55 1234 5678 ", "+5215512345678"],
    ["51987654321", "+51987654321"],
  ] as const) {
    assert.equal(registerOrgSchema.parse({ ...base(), adminPhone: escrito }).adminPhone, guardado, escrito);
  }
});

test("lo que no es un número de teléfono no pasa", () => {
  // «+51 12345» y «+51 987 654» tienen forma de teléfono, pero están a medias: con el código
  // de país, ningún celular de los países que atendemos baja de 11 cifras.
  for (const adminPhone of ["987654", "no tengo", "+0 987 654 321", "+51 987 654 321 000 000 000", "+51 12345", "+51 987 654"]) {
    const r = registerOrgSchema.safeParse({ ...base(), adminPhone });
    assert.equal(r.success, false, `pasó ${adminPhone}`);
    assert.deepEqual(r.error!.issues[0]!.path, ["adminPhone"]);
    assert.match(r.error!.issues[0]!.message, /WhatsApp/, "el mensaje dice qué se espera");
  }
});

test("el paso «Tu cuenta» del formulario lo comprueba con la misma regla", () => {
  const cuenta = { adminName: "Ana", adminEmail: "ana@clinicasol.pe", password: "clave-larga-123" };
  assert.equal(signupAccountStepSchema.safeParse(cuenta).success, false);
  assert.equal(signupAccountStepSchema.safeParse({ ...cuenta, adminPhone: "12" }).success, false);
  assert.equal(signupAccountStepSchema.parse({ ...cuenta, adminPhone: "+51 987 654 321" }).adminPhone, "+51987654321");
});

test("el alta guarda el WhatsApp en el administrador de la empresa", async () => {
  const users: Row[] = [];
  const prisma = {
    organization: { findUnique: async () => null },
    $transaction: async (fn: (tx: Row) => Promise<unknown>) =>
      fn({
        organization: { create: async ({ data }: Row) => ({ ...data }) },
        user: { create: async ({ data }: Row) => (users.push(data), { id: `u${users.length}`, ...data }) },
        pipeline: { create: async () => ({ id: "pl1" }), update: async () => ({}) },
        pipelineStage: { createMany: async () => ({}), findFirst: async () => ({ id: "st1" }) },
        agentConfig: { create: async () => ({}) },
        onboardingState: { create: async () => ({}) },
      }),
  };
  const verification = new SignupVerificationService(prisma as any, new SystemMailer());
  const service = new OrganizationService(prisma as any, new JwtService({ secret: process.env.JWT_ACCESS_SECRET }), verification);

  await service.register(registerOrgSchema.parse({ ...base(), adminPhone: "+51 987 654 321" }), "127.0.0.21");

  assert.equal(users.length, 1);
  assert.equal(users[0]!.role, "ADMIN");
  assert.equal(users[0]!.phone, "+51987654321");
});
