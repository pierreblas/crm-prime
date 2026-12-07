/**
 * Planes del SaaS: límites al añadir, características por plan, y que en una
 * instalación propia no hay límites. Base de datos simulada.
 *
 *   npm run test:plans --workspace=apps/api
 */
import test, { before } from "node:test";
import assert from "node:assert/strict";

// El modo se lee al importar el contexto, así que se fija antes y los módulos
// se cargan después (los `import` estáticos se adelantarían a esta línea).
process.env.TENANCY_MODE = "multi";

let shared: typeof import("@crm/shared");
let PlansService: typeof import("../src/modules/plans/plans.service").PlansService;

before(async () => {
  shared = await import("@crm/shared");
  ({ PlansService } = await import("../src/modules/plans/plans.service"));
});

function service(state: { plan: string | null; numbers: number; users: number; contacts?: number; deals?: number; activeContacts?: number; trialEndsAt?: Date | null }) {
  const prisma = {
    organization: { findUnique: async () => (state.plan === null ? null : { plan: state.plan, trialEndsAt: state.trialEndsAt ?? null }) },
    whatsappConnection: { count: async () => state.numbers },
    user: { count: async () => state.users },
    contact: { count: async () => state.contacts ?? 0 },
    deal: { count: async () => state.deals ?? 0 },
    $queryRaw: async () => [{ count: BigInt(state.activeContacts ?? 0) }],
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new PlansService(prisma as any, { orgId: () => "org_1" } as any, { active: async () => [] } as any);
}

test("el catálogo es coherente: cada plan superior incluye lo del anterior", () => {
  const { PLANS, planFor, planWithFeature, formatPlanPrice } = shared;
  assert.equal(PLANS.free.limits.numbers, 1);
  assert.equal(PLANS.pro.features.coexistence, true);
  // Empresa tiene topes desde el 2026-12-07: con «sin límite» a precio fijo pagaba lo mismo quien traía diez veces más.
  assert.deepEqual(PLANS.business.limits, { numbers: 10, users: 30, contacts: 25000, deals: 10000, activeContacts: 15000 });
  assert.equal(planWithFeature("coexistence")?.key, "starter", "la coexistencia empieza en Inicial");
  assert.equal(planWithFeature("broadcasts")?.key, "pro");
  assert.equal(formatPlanPrice(PLANS.starter), "USD 19/mes");
  // Cada plan cuesta más que el anterior (el orden de PLAN_KEYS es el de precio).
  const prices = shared.PLAN_KEYS.map((k) => PLANS[k].priceUsd ?? 0);
  assert.deepEqual([...prices].sort((a, b) => a - b), prices);
  assert.equal(planWithFeature("prioritySupport")?.key, "business");
  assert.equal(planFor("desconocido").key, "free", "un plan raro cae en Gratis");
  assert.equal(planFor(null).key, "free");
  assert.equal(formatPlanPrice(PLANS.free), "Sin costo");
  assert.equal(formatPlanPrice(PLANS.pro), "USD 49/mes");
});

test("pagar 6 meses o un año tiene descuento; el total es lo que se cobra y cuadra con lo que se ahorra", () => {
  const { PLANS, BILLING_PERIODS, periodPrice, formatPeriodPrice, formatPeriodOffer } = shared;
  assert.deepEqual(BILLING_PERIODS.map((p) => [p.key, p.months, p.discountPct]), [["month", 1, 0], ["half", 6, 10], ["year", 12, 20]]);
  const total = (k: "starter" | "pro" | "business", p: "month" | "half" | "year") => periodPrice(PLANS[k], p)!.total;
  assert.deepEqual((["month", "half", "year"] as const).map((p) => total("starter", p)), [19, 103, 182]);
  assert.deepEqual((["month", "half", "year"] as const).map((p) => total("pro", p)), [49, 265, 470]);
  assert.deepEqual((["month", "half", "year"] as const).map((p) => total("business", p)), [149, 805, 1430]);
  assert.deepEqual(periodPrice(PLANS.pro, "year"), { total: 470, full: 588, saved: 118, perMonth: 39 });
  assert.deepEqual(periodPrice(PLANS.pro, "month"), { total: 49, full: 49, saved: 0, perMonth: 49 });
  for (const k of ["starter", "pro", "business"] as const) {
    for (const p of BILLING_PERIODS) {
      const r = periodPrice(PLANS[k], p.key)!;
      assert.equal(r.total + r.saved, r.full);
      // Nunca se anuncia más descuento del que se hace (con el redondeo a dólares enteros, medio dólar).
      assert.ok(Math.abs(r.total - r.full * (1 - p.discountPct / 100)) <= 0.5, `${k} ${p.key}`);
    }
  }
  // Gratis e instalación propia no tienen oferta.
  assert.equal(periodPrice(PLANS.free, "year"), null);
  assert.equal(periodPrice(shared.SELF_HOSTED_PLAN, "half"), null);
  assert.equal(formatPeriodPrice(PLANS.pro, "half"), "USD 265 cada 6 meses");
  assert.equal(formatPeriodPrice(PLANS.business, "year"), "USD 1.430 al año");
  assert.equal(formatPeriodPrice(PLANS.pro, "month"), "USD 49/mes");
  assert.equal(formatPeriodPrice(PLANS.free, "year"), "Sin costo");
  assert.equal(formatPeriodOffer(PLANS.pro), "USD 265 por 6 meses (−10 %) o USD 470 por un año (−20 %)");
  assert.equal(formatPeriodOffer(PLANS.free), "");
});

test("Gratis: un número, dos usuarios, sin coexistencia", async () => {
  const svc = service({ plan: "free", numbers: 1, users: 2 });
  await assert.rejects(() => svc.assertCanAdd("numbers"), /admite 1 número de WhatsApp/);
  await assert.rejects(() => svc.assertCanAdd("users"), /admite 2 usuarios/);
  await assert.rejects(() => svc.assertFeature("coexistence"), /a partir del plan Inicial/);
  await assert.rejects(() => svc.assertFeature("broadcasts"), /Difusiones/);
});

test("por debajo del límite se puede añadir", async () => {
  const svc = service({ plan: "free", numbers: 0, users: 1 });
  await assert.doesNotReject(() => svc.assertCanAdd("numbers"));
  await assert.doesNotReject(() => svc.assertCanAdd("users"));
});

test("Pro incluye coexistencia y difusiones; Empresa tiene sus topes y, al llegar, manda a pedir un plan a medida", async () => {
  const pro = service({ plan: "pro", numbers: 3, users: 10 });
  await assert.doesNotReject(() => pro.assertFeature("coexistence"));
  await assert.doesNotReject(() => pro.assertFeature("broadcasts"));
  await assert.rejects(() => pro.assertCanAdd("numbers"), /admite 3 números/);
  await assert.rejects(() => pro.assertFeature("prioritySupport"), /Empresa/);

  const business = service({ plan: "business", numbers: 9, users: 29 });
  await assert.doesNotReject(() => business.assertCanAdd("numbers"));
  await assert.doesNotReject(() => business.assertCanAdd("users"));
  // Al tope no hay un plan público mayor al que cambiar: se le dice que pida uno a medida.
  const lleno = service({ plan: "business", numbers: 10, users: 30 });
  await assert.rejects(() => lleno.assertCanAdd("numbers"), /admite 10 números de WhatsApp.*plan a medida/);
  await assert.rejects(() => lleno.assertCanAdd("users"), /admite 30 usuarios.*plan a medida/);
  // En Pro sí hay un plan mayor: sigue diciendo que cambie de plan.
  await assert.rejects(() => pro.assertCanAdd("numbers"), /cambia de plan desde Ajustes › Plan/);
});

test("A medida: sin topes, sin precio público, y solo lo pone el operador", async () => {
  const { CUSTOM_PLAN, PLANS, PLAN_KEYS, PAID_PLAN_KEYS, ASSIGNABLE_PLAN_KEYS, planFor, planKeySchema, assignablePlanKeySchema, updatePlatformOrgSchema, effectivePlan, inTrial, formatPlanPrice } = shared;
  assert.equal(planFor("custom").name, "A medida");
  assert.deepEqual(CUSTOM_PLAN.limits, { numbers: null, users: null, contacts: null, deals: null, activeContacts: null });
  assert.equal(CUSTOM_PLAN.priceUsd, null);
  assert.equal(formatPlanPrice(CUSTOM_PLAN), "Precio acordado");
  // La IA incluida nunca queda sin cupo: trae la de Empresa, y lo demás va con tokens extra o con clave propia.
  assert.equal(CUSTOM_PLAN.aiTokens, PLANS.business.aiTokens);
  assert.deepEqual(CUSTOM_PLAN.features, PLANS.business.features);
  // No se compra solo: no está en el catálogo público ni entre los planes que se pagan en línea.
  assert.equal((PLAN_KEYS as readonly string[]).includes("custom"), false);
  assert.equal((PAID_PLAN_KEYS as readonly string[]).includes("custom"), false);
  assert.equal(planKeySchema.safeParse("custom").success, false);
  // El operador sí lo puede poner desde la consola.
  assert.deepEqual([...ASSIGNABLE_PLAN_KEYS], ["free", "starter", "pro", "business", "custom"]);
  assert.equal(assignablePlanKeySchema.safeParse("custom").success, true);
  assert.equal(updatePlatformOrgSchema.safeParse({ plan: "custom" }).success, true);
  assert.equal(updatePlatformOrgSchema.safeParse({ plan: "inventado" }).success, false);
  // La prueba del alta no lo pisa.
  const now = new Date("2026-12-07T12:00:00Z");
  const ends = new Date("2026-12-20T12:00:00Z");
  assert.equal(effectivePlan("custom", ends, now).key, "custom");
  assert.equal(inTrial("custom", ends, now), false);

  const svc = service({ plan: "custom", numbers: 40, users: 200, contacts: 90000, deals: 20000 });
  for (const kind of ["numbers", "users", "contacts", "deals"] as const) await assert.doesNotReject(() => svc.assertCanAdd(kind));
  await assert.doesNotReject(() => svc.assertFeature("prioritySupport"));
  const mine = await svc.mine();
  assert.equal(mine.plan.key, "custom");
  assert.deepEqual(mine.plans.map((p) => p.key), ["free", "starter", "pro", "business"], "el catálogo que ve el cliente sigue siendo el público");
});

test("contactos y oportunidades: topes blandos que frenan lo manual", async () => {
  const { PLANS, formatPlanLimit } = shared;
  assert.equal(PLANS.free.limits.contacts, 500);
  assert.equal(PLANS.pro.limits.deals, 2000);
  assert.equal(PLANS.business.limits.contacts, 25000);
  assert.equal(formatPlanLimit("contacts", 500), "Hasta 500 contactos");
  assert.equal(formatPlanLimit("deals", null), "Oportunidades abiertas sin límite");

  const lleno = service({ plan: "free", numbers: 0, users: 1, contacts: 500, deals: 200 });
  await assert.rejects(() => lleno.assertCanAdd("contacts"), /admite 500 contactos.*escriben por WhatsApp entran igual/);
  await assert.rejects(() => lleno.assertCanAdd("deals"), /admite 200 oportunidades abiertas/);
  const holgado = service({ plan: "free", numbers: 0, users: 1, contacts: 499, deals: 10 });
  await assert.doesNotReject(() => holgado.assertCanAdd("contacts"));
  await assert.doesNotReject(() => holgado.assertCanAdd("deals"));
  const empresa = service({ plan: "business", numbers: 0, users: 1, contacts: 24999, deals: 9000 });
  await assert.doesNotReject(() => empresa.assertCanAdd("contacts"));
  await assert.doesNotReject(() => empresa.assertCanAdd("deals"));
  const empresaLlena = service({ plan: "business", numbers: 0, users: 1, contacts: 25000, deals: 10000 });
  await assert.rejects(() => empresaLlena.assertCanAdd("contacts"), /admite 25\.000 contactos.*escriben por WhatsApp entran igual.*plan a medida/);
  await assert.rejects(() => empresaLlena.assertCanAdd("deals"), /admite 10\.000 oportunidades abiertas.*plan a medida/);
});

test("mine() devuelve el plan, el uso y el catálogo", async () => {
  const svc = service({ plan: "pro", numbers: 2, users: 4 });
  const mine = await svc.mine();
  assert.equal(mine.saas, true);
  assert.equal(mine.plan.key, "pro");
  assert.deepEqual(mine.usage, { numbers: 2, users: 4, contacts: 0, deals: 0, activeContacts: 0, aiTokens: 0, aiOwnTokens: 0 });
  assert.deepEqual(
    mine.plans.map((p) => p.key),
    ["free", "starter", "pro", "business"],
  );
});

test("contactos activos y retención: orientativos, con sus textos", async () => {
  const { PLANS, SELF_HOSTED_PLAN, formatPlanLimit, formatRetention } = shared;
  assert.equal(PLANS.free.limits.activeContacts, 300);
  assert.equal(PLANS.business.mediaRetentionDays, 1095);
  assert.equal(SELF_HOSTED_PLAN.mediaRetentionDays, null, "en instalación propia no se borra nada");
  // En español los números de cuatro cifras van sin separador (CLDR): "3000", no "3.000".
  assert.equal(formatPlanLimit("activeContacts", 3000), "Hasta 3000 contactos activos al mes");
  assert.equal(formatPlanLimit("activeContacts", 15000), "Hasta 15.000 contactos activos al mes");
  assert.equal(formatRetention(90), "Adjuntos guardados 90 días");
  assert.equal(formatRetention(180), "Adjuntos guardados 6 meses", "medio año se lee en meses");
  assert.equal(formatRetention(365), "Adjuntos guardados 1 año");
  assert.equal(formatRetention(1095), "Adjuntos guardados 3 años");
  const svc = service({ plan: "free", numbers: 0, users: 1, activeContacts: 412 });
  assert.equal((await svc.usage()).activeContacts, 412, "los activos del mes salen de la consulta");
});

test("la retención borra solo los adjuntos antiguos del almacén y marca el mensaje", async () => {
  const { MediaRetentionService } = await import("../src/modules/plans/media-retention.service");
  const viejo = new Date(Date.now() - 100 * 86_400_000);
  const nuevo = new Date(Date.now() - 10 * 86_400_000);
  const mensajes = [
    { id: "m1", orgId: "o1", mediaUrl: "storage://a.jpg", mediaPurgedAt: null, createdAt: viejo },
    { id: "m2", orgId: "o1", mediaUrl: "storage://b.ogg", mediaPurgedAt: null, createdAt: nuevo },
    { id: "m3", orgId: "o1", mediaUrl: "https://externo/x.png", mediaPurgedAt: null, createdAt: viejo },
  ];
  const marcados: string[] = [];
  const prisma = {
    organization: { findMany: async () => [{ id: "o1", plan: "free", name: "Uno" }, { id: "o2", plan: "business", name: "Dos" }] },
    message: {
      findMany: async ({ where, take }: { where: { orgId: string; createdAt: { lt: Date } }; take: number }) =>
        mensajes
          .filter((m) => m.orgId === where.orgId && m.mediaUrl.startsWith("storage://") && !marcados.includes(m.id) && m.createdAt < where.createdAt.lt)
          .slice(0, take)
          .map((m) => ({ id: m.id, mediaUrl: m.mediaUrl })),
      updateMany: async ({ where }: { where: { id: { in: string[] } } }) => { marcados.push(...where.id.in); return { count: where.id.in.length }; },
    },
    // Lo que sigue en uso no se borra (ver product-file.test.ts); aquí, nada.
    product: { findMany: async () => [] },
    quickReply: { findMany: async () => [] },
    paymentMethod: { findMany: async () => [] },
    flow: { findMany: async () => [] },
    template: { findMany: async () => [] },
    campaign: { findMany: async () => [] },
  };
  const borrados: string[] = [];
  const storage = { remove: async (id: string) => { borrados.push(id); } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const svc = new MediaRetentionService(prisma as any, storage as any);
  const n = await svc.sweep();
  assert.equal(n, 1, "solo el adjunto de más de 90 días del plan Gratis");
  assert.deepEqual(borrados, ["a.jpg"]);
  assert.deepEqual(marcados, ["m1"]);
});

test("la prueba del alta: Pro durante 15 días, luego Gratis; un plan de pago manda", () => {
  const { TRIAL_DAYS, effectivePlan, inTrial, trialDaysLeft, trialEndsFrom } = shared;
  assert.equal(TRIAL_DAYS, 15);
  const now = new Date("2026-11-01T12:00:00Z");
  const ends = trialEndsFrom(now);
  assert.equal(ends.toISOString(), "2026-11-16T12:00:00.000Z");

  assert.equal(effectivePlan("free", ends, now).key, "pro", "en prueba cuenta como Pro");
  assert.equal(inTrial("free", ends, now), true);
  assert.equal(trialDaysLeft(ends, now), 15);
  assert.equal(trialDaysLeft(ends, new Date("2026-11-16T11:00:00Z")), 1, "el último día cuenta como 1");

  const despues = new Date("2026-11-16T12:00:01Z");
  assert.equal(effectivePlan("free", ends, despues).key, "free", "al terminar, Gratis");
  assert.equal(inTrial("free", ends, despues), false);
  assert.equal(trialDaysLeft(ends, despues), 0);

  assert.equal(effectivePlan("business", ends, now).key, "business", "un plan de pago no se pisa con la prueba");
  assert.equal(inTrial("business", ends, now), false);
  assert.equal(effectivePlan("free", null, now).key, "free", "sin prueba (empresas de antes)");
});

test("en prueba se puede lo de Pro; terminada, vuelven los límites de Gratis", async () => {
  const enPrueba = service({ plan: "free", numbers: 1, users: 2, trialEndsAt: new Date(Date.now() + 3 * 86_400_000) });
  await assert.doesNotReject(() => enPrueba.assertCanAdd("numbers"), "Pro admite 3 números");
  await assert.doesNotReject(() => enPrueba.assertFeature("broadcasts"));
  const mine = await enPrueba.mine();
  assert.equal(mine.plan.key, "pro");
  assert.equal(mine.trial?.active, true);
  assert.equal(mine.trial?.daysLeft, 3);
  assert.equal(mine.trial?.planName, "Pro");
  assert.equal(mine.plan.aiTokens, shared.TRIAL_AI_TOKENS, "la prueba trae su propio cupo de IA, menor que el de Pro");
  assert.deepEqual(mine.aiPacks, []);

  const terminada = service({ plan: "free", numbers: 1, users: 2, trialEndsAt: new Date(Date.now() - 86_400_000) });
  await assert.rejects(() => terminada.assertCanAdd("numbers"), /admite 1 número/);
  const after = await terminada.mine();
  assert.equal(after.plan.key, "free");
  assert.equal(after.trial?.active, false, "se avisa de que terminó");

  const pagando = await service({ plan: "pro", numbers: 1, users: 2, trialEndsAt: new Date(Date.now() + 86_400_000) }).mine();
  assert.equal(pagando.trial, null, "con plan de pago la prueba ya no se enseña");
});
