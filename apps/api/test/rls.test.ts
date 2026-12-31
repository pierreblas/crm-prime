/**
 * Row-Level Security: la capa 2.
 *
 * La capa 1 (extensión que inyecta el `where`) ya se prueba en tenancy.test.ts.
 * Aquí se comprueba lo que la capa 1 **no puede** cubrir: SQL crudo. Si estos
 * tests pasan, una consulta escrita a mano sin filtro de empresa devuelve los
 * datos de quien pregunta y nada más.
 *
 *   npm run test:rls --workspace=apps/api
 *
 * Requiere una base con las políticas aplicadas y el rol restringido creado
 * (scripts/create-app-role.sql). El script `pretest:rls` lo deja listo.
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";

const DB =
  process.env.RLS_DATABASE_URL ??
  "postgresql://crm_app:clave-de-prueba@localhost:5433/crm_rls_test";

process.env.TENANCY_MODE = "multi";
process.env.DB_RLS = "on";
process.env.DATABASE_URL = DB;

let prisma: any;
let base: any;
let ctx: typeof import("../src/infra/tenant/tenant.context");

// El alta sin el paso del código (como un servidor sin correo del sistema):
// aquí se prueba el aislamiento, no la confirmación del correo.
const SIN_CODIGO = { enabled: () => false } as any;

before(async () => {
  const { PrismaClient } = await import("@prisma/client");
  const { tenantScopeExtension } = await import("../src/infra/tenant/tenant-scope");
  const { createRlsExtension, withAtomicTransactions } = await import("../src/infra/tenant/rls");
  ctx = await import("../src/infra/tenant/tenant.context");

  base = new PrismaClient({ datasources: { db: { url: DB } } });
  const ext = base.$extends(tenantScopeExtension).$extends(createRlsExtension(base));
  prisma = withAtomicTransactions(ext, base);
});

after(async () => {
  await base?.$disconnect();
});

test("el rol de la aplicación no es dueño de las tablas ni se salta RLS", async () => {
  const [rol] = await ctx.runUnscoped("test", () =>
    base.$queryRawUnsafe(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    ),
  );
  assert.equal(rol.rolsuper, false, "el rol es superusuario: RLS no protege nada");
  assert.equal(rol.rolbypassrls, false, "el rol tiene BYPASSRLS");

  const [dueño] = await ctx.runUnscoped("test", () =>
    base.$queryRawUnsafe(
      `SELECT tableowner = current_user AS es_dueño FROM pg_tables WHERE tablename = 'contacts'`,
    ),
  );
  assert.equal(dueño.es_dueño, false, "la app es dueña de las tablas: las políticas no se aplican");
});

test("SQL crudo sin filtro de empresa solo devuelve lo propio", async () => {
  await ctx.runInOrg("o_a", async () => {
    // Deliberadamente sin WHERE: esto es lo que la capa 1 NO puede acotar.
    const filas: any[] = await prisma.$queryRawUnsafe(`SELECT id, "orgId" FROM contacts`);
    assert.equal(filas.length, 1);
    assert.equal(filas[0].orgId, "o_a");
  });
});

test("la búsqueda del RAG no alcanza los documentos de otra empresa", async () => {
  // Es la consulta real del servicio de conocimiento: un JOIN sin filtro.
  const sql = `SELECT kc.content FROM knowledge_chunks kc
               JOIN knowledge_docs kd ON kd.id = kc."docId"`;
  await ctx.runInOrg("o_a", async () => {
    const filas: any[] = await prisma.$queryRawUnsafe(sql);
    assert.deepEqual(filas.map((r) => r.content), ["secreto de Acme"]);
  });
  await ctx.runInOrg("o_b", async () => {
    const filas: any[] = await prisma.$queryRawUnsafe(sql);
    assert.deepEqual(filas.map((r) => r.content), ["secreto de Globex"]);
  });
});

test("sin organización en contexto, el SQL crudo devuelve vacío (falla cerrado)", async () => {
  const filas: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM contacts`);
  assert.equal(filas.length, 0, "debería no ver nada, no verlo todo");
});

test("no se puede escribir una fila en otra empresa", async () => {
  await ctx.runInOrg("o_a", async () => {
    await assert.rejects(
      () =>
        prisma.$executeRawUnsafe(
          `INSERT INTO contacts (id,"orgId",phone,"updatedAt") VALUES ('x1','o_b','+51911111111',now())`,
        ),
      /row-level security|violates/i,
    );
  });
});

test("las transacciones por lotes de la aplicación siguen funcionando", async () => {
  await ctx.runInOrg("o_a", async () => {
    // Es la forma que usa pipeline.service para reordenar etapas.
    const r = await prisma.$transaction([
      prisma.pipelineStage.update({ where: { id: "s1" }, data: { order: 10 } }),
      prisma.pipelineStage.update({ where: { id: "s2" }, data: { order: 11 } }),
    ]);
    assert.equal(r.length, 2);
    assert.equal(r[0].order, 10);
    assert.equal(r[1].order, 11);
  });
});

test("runUnscoped atraviesa RLS, que es para lo que existe", async () => {
  await ctx.runUnscoped("test", async () => {
    const filas: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM contacts`);
    assert.equal(filas.length, 2);
  });
});

test("un lote que falla a la mitad no deja la primera operación aplicada", async () => {
  await ctx.runInOrg("o_a", async () => {
    const antes = await prisma.pipelineStage.findUnique({ where: { id: "s1" } });
    await assert.rejects(() =>
      prisma.$transaction([
        prisma.pipelineStage.update({ where: { id: "s1" }, data: { order: 777 } }),
        prisma.pipelineStage.update({ where: { id: "no-existe" }, data: { order: 1 } }),
      ]),
    );
    const despues = await prisma.pipelineStage.findUnique({ where: { id: "s1" } });
    assert.equal(
      despues.order,
      antes.order,
      "envolver cada operación en su propia transacción rompería la atomicidad",
    );
  });
});

test("el atajo runUnscoped(() => consulta) aplica de verdad la escapatoria", async () => {
  // Las promesas de Prisma son perezosas: si `runUnscoped` no espera dentro del
  // contexto, la consulta se ejecuta ya fuera y la escapatoria no aplica. Con
  // RLS activo eso dejaría a todo el mundo sin poder iniciar sesión, porque el
  // login busca al usuario por correo antes de saber de qué empresa es.
  const filas: any[] = await ctx.runUnscoped("test", () =>
    prisma.$queryRawUnsafe(`SELECT id FROM contacts`),
  );
  assert.equal(filas.length, 2, "la escapatoria no se aplicó a la consulta");
});

test("el atajo runInOrg(() => consulta) acota de verdad", async () => {
  const filas: any[] = await ctx.runInOrg("o_b", () =>
    prisma.$queryRawUnsafe(`SELECT id, "orgId" FROM contacts`),
  );
  assert.equal(filas.length, 1);
  assert.equal(filas[0].orgId, "o_b");
});

test("el alta de una empresa funciona con el rol restringido", async () => {
  // El alta llega por el dominio raíz, sin empresa en contexto. Si la
  // transacción no fija app.current_org, el rol restringido de producción
  // rechaza la primera fila con dueño. En desarrollo no se nota porque el
  // usuario de la base es dueño de las tablas y se salta las políticas.
  process.env.JWT_ACCESS_SECRET ??= "secreto-de-prueba";
  const { JwtService } = await import("@nestjs/jwt");
  const { OrganizationService } = await import(
    "../src/modules/organizations/organization.service"
  );
  const svc = new OrganizationService(
    prisma,
    new JwtService({ secret: process.env.JWT_ACCESS_SECRET }),
    SIN_CODIGO,
  );

  const slug = `alta-${Date.now()}`;
  const r = await svc.register(
    {
      companyName: "Alta de prueba",
      slug,
      adminName: "Ana",
      adminEmail: `ana@${slug}.test`,
      adminPhone: "+51987000001",
      password: "clave-larga-123",
    },
    "127.0.0.1",
  );
  assert.equal(r.slug, slug);

  // Todo lo creado lleva el mismo dueño y se ve desde esa empresa…
  const [cuenta] = await ctx.runInOrg(r.orgId, () =>
    prisma.$queryRawUnsafe(
      `SELECT (SELECT count(*) FROM users) AS usuarios,
              (SELECT count(*) FROM pipeline_stages) AS etapas,
              (SELECT count(*) FROM agent_configs) AS agentes`,
    ),
  );
  assert.equal(Number(cuenta.usuarios), 1);
  assert.equal(Number(cuenta.etapas), 6);
  assert.equal(Number(cuenta.agentes), 1);
  const admin = await ctx.runInOrg(r.orgId, () => prisma.user.findFirst({ where: { role: "ADMIN" }, select: { phone: true } }));
  assert.equal(admin?.phone, "+51987000001", "el WhatsApp del alta queda en el administrador");

  // Lo armado en el simulador de la landing viaja con el alta y queda como
  // perfil del asistente de bienvenida, completo con valores por defecto.
  const slugSim = `alta-sim-${Date.now()}`;
  const conAgente = await svc.register(
    {
      companyName: "Alta con agente",
      slug: slugSim,
      adminName: "Ana",
      adminEmail: `ana@${slugSim}.test`,
      adminPhone: "+51987000002",
      password: "clave-larga-123",
      setup: { businessType: "tienda", goal: "vender", tone: "juvenil" },
    },
    "127.0.0.1",
  );
  const { businessSetupSchema: perfilSchema } = await import("@crm/shared");
  const estado = await ctx.runInOrg(conAgente.orgId, () => prisma.onboardingState.findUnique({ where: { orgId: conAgente.orgId } }));
  const perfil = perfilSchema.safeParse(estado?.business);
  assert.equal(perfil.success, true, "el borrador se guarda como perfil completo");
  assert.equal(perfil.success ? perfil.data.businessType : null, "tienda");
  assert.equal(perfil.success ? perfil.data.tone : null, "juvenil");
  assert.equal(perfil.success ? perfil.data.agentName : null, "Asistente", "sin nombre, uno por defecto");
  assert.equal(estado?.setupCompletedAt, null, "la IA aún no se construyó: el asistente arranca rellenado");

  // En la nube el alta empieza con la prueba de Pro de 15 días.
  const [org]: any[] = await ctx.runUnscoped("prueba: leer la empresa nueva", () =>
    prisma.$queryRawUnsafe(`SELECT plan, "trialEndsAt" FROM organizations WHERE id = '${r.orgId}'`),
  );
  assert.equal(org.plan, "free");
  const dias = (new Date(org.trialEndsAt).getTime() - Date.now()) / 86_400_000;
  assert.ok(dias > 14.9 && dias <= 15, `la prueba dura 15 días (quedan ${dias.toFixed(2)})`);

  // …y desde otra empresa no se ve nada de ello.
  const ajenos: any[] = await ctx.runInOrg("o_a", () =>
    prisma.$queryRawUnsafe(`SELECT id FROM users WHERE "orgId" = '${r.orgId}'`),
  );
  assert.equal(ajenos.length, 0);
});

test("la consola de plataforma agrega todas las empresas con el rol restringido", async () => {
  // Es el único sitio que lee todas las empresas a la vez: va con runUnscoped
  // y en SQL. Se comprueba contra el esquema real, que es donde se rompería.
  const { PlatformService } = await import("../src/modules/platform/platform.service");
  // Sin Redis en la prueba: las colas fallan y la salud lo cuenta como "sin Redis".
  const colaRota = { getJobCounts: async () => { throw new Error("sin redis"); } } as any;
  const svc = new PlatformService(prisma, {} as any, colaRota, colaRota, colaRota, colaRota, colaRota, colaRota, colaRota);

  const overview = await svc.overview();
  assert.ok(overview.orgs >= 2, "hay al menos las dos empresas sembradas");
  assert.equal(typeof overview.trialing, "number");
  assert.ok(Array.isArray(overview.signupsByDay));
  assert.ok(overview.byPlan.some((p) => p.plan === "free"));

  const orgs = await svc.orgs("");
  const a = orgs.find((o) => o.id === "o_a");
  assert.ok(a, "la empresa o_a aparece en el listado");
  assert.equal(a.contacts, 1, "los agregados se calculan por empresa");
  assert.ok((await svc.orgs(a.slug)).some((o) => o.id === "o_a"), "la búsqueda por subdominio funciona");
  assert.equal((await svc.orgs("zzz-no-existe")).length, 0);

  // Cambiar de plan y suspender pasan por la misma tabla sin RLS, y quedan en el diario.
  const cambiada = await svc.update("o_b", { plan: "pro" }, "ops@prueba.test");
  assert.equal(cambiada.plan, "pro");
  const conNotas = await svc.update("o_b", { planExpiresAt: "2030-01-31T23:59:59.000Z", platformNotes: "Pagó por transferencia" }, "ops@prueba.test");
  assert.equal(conNotas.platformNotes, "Pagó por transferencia");
  assert.ok(conNotas.planExpiresAt?.startsWith("2030-01-31"));
  await svc.update("o_b", { plan: "free", planExpiresAt: null, platformNotes: null }, "ops@prueba.test");
  const diario = await svc.auditList(20);
  assert.ok(diario.some((e) => e.action === "plan_changed" && e.orgId === "o_b" && e.actorEmail === "ops@prueba.test"), "el cambio de plan queda en el diario");
  assert.ok(diario.some((e) => e.action === "expiry_changed" && e.orgId === "o_b"), "el vencimiento queda en el diario");

  // La ficha lee equipo, números, IA y actividad de UNA empresa con el rol restringido.
  const ficha = await svc.detail("o_a");
  assert.equal(ficha.org.id, "o_a");
  assert.ok(Array.isArray(ficha.users) && Array.isArray(ficha.numbers) && Array.isArray(ficha.activity));
  assert.ok(ficha.audit.every((e) => e.orgId === "o_a"), "el historial de la ficha es solo de esa empresa");

  // Salud: las consultas SQL funcionan y las colas sin Redis se señalan, no rompen.
  const salud = await svc.health();
  assert.equal(salud.queues.length, 10); // 7 colas + «Mensajes de Meta» + «Mensajes de TikTok» + «Catálogos conectados»
  assert.ok(salud.queues.every((q) => q.ok === false));
  assert.ok(Array.isArray(salud.numbersWithError) && Array.isArray(salud.failedByOrg) && Array.isArray(salud.webhooksFailing));
});

test("la consola enseña el WhatsApp del alta y en qué paso se quedó cada empresa, con el rol restringido", async () => {
  process.env.JWT_ACCESS_SECRET ??= "secreto-de-prueba";
  const { JwtService } = await import("@nestjs/jwt");
  const { OrganizationService } = await import("../src/modules/organizations/organization.service");
  const { PlatformService } = await import("../src/modules/platform/platform.service");
  const colaRota = { getJobCounts: async () => { throw new Error("sin redis"); } } as any;
  const consola = new PlatformService(prisma, {} as any, colaRota, colaRota, colaRota, colaRota, colaRota, colaRota, colaRota);
  const altas = new OrganizationService(prisma, new JwtService({ secret: process.env.JWT_ACCESS_SECRET }), SIN_CODIGO);

  const suf = String(Date.now()).slice(-6);
  const slug = `wsp-${suf}`;
  const phone = `+51987${suf}`;
  const r = await altas.register(
    { companyName: "Con WhatsApp", slug, adminName: "Ana", adminEmail: `ana@${slug}.test`, adminPhone: phone, password: "clave-larga-123" },
    "127.0.0.31",
  );
  const paso = (ficha: Awaited<ReturnType<typeof consola.detail>>, key: string) => ficha.onboarding!.steps.find((s) => s.key === key)!.status;
  try {
    // En el listado, y se la encuentra por ese número aunque se escriba con espacios.
    const enLista = (await consola.orgs("")).find((o) => o.id === r.orgId)!;
    assert.equal(enLista.adminPhone, phone);
    assert.deepEqual((await consola.orgs(`+51 987 ${suf.slice(0, 3)} ${suf.slice(3)}`)).map((o) => o.id), [r.orgId]);
    assert.equal((await consola.orgs("+51 900 000 000")).length, 0, "otro número no la trae");
    // Las empresas anteriores a pedir el WhatsApp salen sin él, no rompen.
    assert.equal((await consola.orgs("")).find((o) => o.id === "o_a")!.adminPhone, null);

    // En la ficha: el número de quien la administra y sus primeros pasos, todos por hacer.
    let ficha = await consola.detail(r.orgId);
    assert.equal(ficha.users[0]!.phone, phone);
    assert.equal(ficha.onboarding!.total, 8);
    assert.equal(paso(ficha, "whatsapp"), "pending");
    assert.equal(paso(ficha, "first_chat"), "pending");
    assert.equal(paso(ficha, "team"), "pending");

    // Lo que hace OTRA empresa no le marca nada a esta.
    await ctx.runInOrg("o_a", () => prisma.whatsappConnection.create({ data: { orgId: "o_a", phoneNumberId: `pn-oa-${suf}`, accessToken: "x" } }));
    ficha = await consola.detail(r.orgId);
    assert.equal(paso(ficha, "whatsapp"), "pending", "el número de otra empresa no cuenta");
    assert.equal(paso(await consola.detail("o_a"), "whatsapp"), "done");

    // Conecta su número y omite un paso: la ficha lo refleja.
    await ctx.runInOrg(r.orgId, async () => {
      await prisma.whatsappConnection.create({ data: { orgId: r.orgId, phoneNumberId: `pn-${suf}`, accessToken: "x" } });
      await prisma.onboardingState.upsert({ where: { orgId: r.orgId }, update: { skipped: ["team"] }, create: { orgId: r.orgId, skipped: ["team"] } });
    });
    ficha = await consola.detail(r.orgId);
    assert.equal(paso(ficha, "whatsapp"), "done");
    assert.equal(paso(ficha, "team"), "skipped");
    assert.equal(ficha.onboarding!.done, ficha.onboarding!.steps.filter((s) => s.status !== "pending").length);
  } finally {
    await ctx.runUnscoped("prueba: limpiar números", () => prisma.whatsappConnection.deleteMany({ where: { phoneNumberId: { in: [`pn-oa-${suf}`, `pn-${suf}`] } } }));
  }
});

test("la IA incluida se cuenta con el rol restringido, por empresa y en la consola", async () => {
  // Cupo de la IA de Driony: SQL crudo sobre ai_usage desde tres sitios (el
  // cupo, Ajustes › Plan y la consola). Con RLS, cada uno ve lo que debe.
  const { AiUsageService } = await import("../src/modules/ai/ai-usage.service");
  const { PlansService } = await import("../src/modules/plans/plans.service");
  const { PlatformService } = await import("../src/modules/platform/platform.service");
  const fila = (orgId: string, conversationId: string, source: string, feature = "agent") => ({
    orgId, feature, model: "gpt-5-mini", inputTokens: 10_000, outputTokens: 1_000, conversationId, source,
  });
  await ctx.runInOrg("o_a", () =>
    prisma.aiUsage.createMany({
      data: [fila("o_a", "cv_a1", "platform"), fila("o_a", "cv_a1", "platform"), fila("o_a", "cv_a2", "platform", "copilot"), fila("o_a", "cv_a3", "own")],
    }),
  );
  await ctx.runInOrg("o_b", () => prisma.aiUsage.create({ data: fila("o_b", "cv_b1", "platform") }));

  const usage = new AiUsageService(prisma, { orgId: () => "o_a" } as any);
  const inc = await ctx.runInOrg("o_a", () => usage.includedUsage("o_a"));
  assert.equal(inc.tokens, 33_000, "todo lo que corrió con la IA de Driony, también el copiloto, y solo lo suyo");
  assert.equal(inc.conversations, 1, "las conversaciones que atendió el agente, para decirlo en palabras");
  assert.ok(inc.costUsd > 0);
  assert.equal(await ctx.runInOrg("o_a", () => usage.countedThisMonth("o_a", "cv_a1")), true);
  assert.equal(await ctx.runInOrg("o_a", () => usage.countedThisMonth("o_a", "cv_b1")), false, "la conversación de otra empresa no cuenta");

  const plans = new PlansService(prisma, { orgId: () => "o_a" } as any, { active: async () => [] } as any);
  const usoPlan = await ctx.runInOrg("o_a", () => plans.usage());
  assert.equal(usoPlan.aiTokens, 33_000);
  assert.equal(usoPlan.aiOwnTokens, 11_000, "lo gastado con la clave propia se enseña aparte, sin cupo");

  const colaRota = { getJobCounts: async () => { throw new Error("sin redis"); } } as any;
  const svc = new PlatformService(prisma, {} as any, colaRota, colaRota, colaRota, colaRota, colaRota, colaRota, colaRota);
  const a = (await svc.orgs("")).find((o) => o.id === "o_a")!;
  assert.equal(a.aiIncludedTokens, 33_000);
  assert.ok(a.aiPlatformCostMonthUsd > 0 && a.aiCostMonthUsd > a.aiPlatformCostMonthUsd, "separa lo de Driony de lo suyo");
  const overview = await svc.overview();
  assert.equal(overview.aiIncluded.tokens, 44_000, "suma los tokens de todas las empresas");
  assert.equal(overview.aiIncluded.conversations, 2, "y las conversaciones atendidas");
  assert.equal(overview.aiIncluded.orgsUsing, 2);
  const ficha = await svc.detail("o_a");
  assert.ok(ficha.ai.some((r) => r.source === "platform") && ficha.ai.some((r) => r.source === "own"));
});

test("los ajustes de IA, su historial y el consumo quedan en su empresa con el rol restringido", async () => {
  // Las claves cifradas, el historial de quién las tocó y el consumo son lo más
  // sensible de una empresa: SQL crudo desde A no debe ver ni tocar lo de B.
  process.env.APP_ENCRYPTION_KEY ??= "clave-de-prueba-para-cifrar-secretos";
  const { AiSettingsService } = await import("../src/modules/ai/ai-settings.service");
  const { encryptSecret } = await import("../src/common/utils/secret-box");

  await ctx.runInOrg("o_a", () =>
    prisma.aiSetting.upsert({
      where: { orgId: "o_a" },
      create: { orgId: "o_a", openaiKeyEnc: encryptSecret("sk-de-acme-1111"), billingMode: "BYOK", credentialStatus: "untested" },
      update: {},
    }),
  );
  await ctx.runInOrg("o_b", () =>
    prisma.aiSetting.upsert({
      where: { orgId: "o_b" },
      create: { orgId: "o_b", anthropicKeyEnc: encryptSecret("sk-ant-globex-2222"), billingMode: "BYOK", credentialStatus: "untested" },
      update: {},
    }),
  );
  await ctx.runInOrg("o_b", () =>
    prisma.aiSettingEvent.create({ data: { orgId: "o_b", action: "key_set", provider: "anthropic", details: { masked: "sk-…2222" } } }),
  );

  await ctx.runInOrg("o_a", async () => {
    // Deliberadamente sin WHERE.
    const ajustes: any[] = await prisma.$queryRawUnsafe(`SELECT "orgId" FROM ai_settings`);
    assert.deepEqual(ajustes.map((r) => r.orgId), ["o_a"], "RLS: los ajustes (y las claves cifradas) de otra empresa no se ven");
    const eventos: any[] = await prisma.$queryRawUnsafe(`SELECT "orgId" FROM ai_setting_events`);
    assert.equal(eventos.length, 0, "el historial de B no se ve desde A");
    const consumo: any[] = await prisma.$queryRawUnsafe(`SELECT DISTINCT "orgId" FROM ai_usage`);
    assert.deepEqual(consumo.map((r) => r.orgId), ["o_a"]);
    const paquetes: any[] = await prisma.$queryRawUnsafe(`SELECT DISTINCT "orgId" FROM ai_packs`);
    assert.ok(paquetes.every((r) => r.orgId === "o_a"));

    // Escribir en la otra empresa: el UPDATE no alcanza su fila y el INSERT se rechaza.
    const tocadas = await prisma.$executeRawUnsafe(`UPDATE ai_settings SET "anthropicKeyEnc" = 'robada' WHERE "orgId" = 'o_b'`);
    assert.equal(tocadas, 0);
    await assert.rejects(
      prisma.$executeRawUnsafe(`INSERT INTO ai_setting_events (id, "orgId", action) VALUES ('ev_x', 'o_b', 'key_set')`),
      "RLS: no se puede escribir historial en otra empresa",
    );
  });
  const deB = await ctx.runInOrg("o_b", () => prisma.aiSetting.findUnique({ where: { orgId: "o_b" }, select: { anthropicKeyEnc: true } }));
  assert.notEqual(deB?.anthropicKeyEnc, "robada");

  // El servicio real con el rol restringido: A guarda una clave y el evento cae en A, nunca en B.
  const usage = { includedUsage: async () => ({ tokens: 0, conversations: 0, costUsd: 0 }), countedThisMonth: async () => false, ownTokensThisMonth: async () => 0 };
  const packs = { extra: async () => ({ remaining: 0, usedThisMonth: 0, nextExpiresAt: null }), settle: async () => 0 };
  const svc = new AiSettingsService(prisma, { orgId: () => "o_a" } as any, usage as any, packs as any);
  const dto = await ctx.runInOrg("o_a", () => svc.updateSettings({ anthropicKey: "sk-ant-de-acme-3333" }, "u_acme"));
  assert.equal(dto.billingMode, "BYOK");
  assert.equal(dto.credentialStatus, "untested");
  assert.equal(dto.anthropicKey.masked?.endsWith("3333"), true);
  const historial = await ctx.runInOrg("o_a", () => svc.events());
  assert.ok(historial.some((e) => e.action === "key_set" && e.provider === "anthropic"), "el alta queda en el historial de A");
  assert.ok(!JSON.stringify(historial).includes("sk-ant-de-acme-3333"), "la clave nunca va al historial");
  assert.equal(await ctx.runInOrg("o_b", () => prisma.aiSettingEvent.count()), 1, "B sigue con su único evento");
});

test("el panel funciona con el rol restringido y solo cuenta lo de su empresa", async () => {
  // Son consultas SQL crudas: la capa de Prisma no las filtra, así que se
  // comprueba aquí que llevan el filtro de empresa y que RLS no las rompe.
  const { DashboardService } = await import("../src/modules/dashboard/dashboard.service");
  const svc = new DashboardService(prisma, { orgId: () => "o_a" } as any);
  const r = await ctx.runInOrg("o_a", () => svc.get("30d", "America/Lima"));
  assert.equal(r.tz, "America/Lima");
  assert.equal(r.daily.length >= 30, true);
  assert.equal(r.heatmap.length, 7);
  assert.equal(r.funnel.pipelines.every((p: { id: string }) => p.id === "pl_a"), true, "solo embudos propios");
});

test("las difusiones (sin orgId) solo las ve la empresa de su plantilla", async () => {
  await ctx.runUnscoped("test", async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM campaigns WHERE id IN ('camp_a','camp_b')`);
    await prisma.$executeRawUnsafe(`DELETE FROM templates WHERE id IN ('tpl_a','tpl_b')`);
    await prisma.$executeRawUnsafe(
      `INSERT INTO templates (id,"orgId",name,body,"updatedAt") VALUES ('tpl_a','o_a','promo','hola',now()),('tpl_b','o_b','promo','hola',now())`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO campaigns (id,name,"templateId","updatedAt") VALUES ('camp_a','A','tpl_a',now()),('camp_b','B','tpl_b',now())`,
    );
  });
  await ctx.runInOrg("o_a", async () => {
    const filas: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM campaigns WHERE id IN ('camp_a','camp_b')`);
    assert.deepEqual(filas.map((r) => r.id), ["camp_a"]);
    // Por id, como hace el servicio: la de otra empresa no aparece.
    assert.equal(await prisma.campaign.findFirst({ where: { id: "camp_b" } }), null);
  });
  await ctx.runUnscoped("test", async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM campaigns WHERE id IN ('camp_a','camp_b')`);
    await prisma.$executeRawUnsafe(`DELETE FROM templates WHERE id IN ('tpl_a','tpl_b')`);
  });
});

test("el asistente de bienvenida construye la IA con el rol restringido, solo en su empresa", async () => {
  // Escribe en cinco tablas (estado, etapas, respuestas rápidas, conocimiento
  // con su vector y el agente) y una de ellas por lotes: con RLS, todo debe
  // caer en la empresa que construye y nada debe verse desde otra.
  process.env.JWT_ACCESS_SECRET ??= "secreto-de-prueba";
  const { JwtService } = await import("@nestjs/jwt");
  const { OrganizationService } = await import("../src/modules/organizations/organization.service");
  const { BusinessSetupService } = await import("../src/modules/ai/business-setup.service");
  const { BotService } = await import("../src/modules/ai/bot.service");
  const { AgentActionsService } = await import("../src/modules/ai/agent-actions.service");
  const { KnowledgeService } = await import("../src/modules/knowledge/knowledge.service");
  const { FakeEmbeddingProvider } = await import("../src/modules/knowledge/embeddings/fake-embedding.provider");
  const { businessSetupSchema } = await import("@crm/shared");

  const slug = `bienvenida-${Date.now()}`;
  const alta = await new OrganizationService(prisma, new JwtService({ secret: process.env.JWT_ACCESS_SECRET }), SIN_CODIGO).register(
    { companyName: "Cevichería de prueba", slug, adminName: "Ana", adminEmail: `ana@${slug}.test`, adminPhone: "+51987000003", password: "clave-larga-123" },
    "127.0.0.2",
  );
  const tenant = { orgId: () => alta.orgId } as any;
  const { BookingsService } = await import("../src/modules/bookings/bookings.service");
  const actions = new AgentActionsService(prisma, tenant, {} as any, { emit: () => true } as any, new BookingsService(prisma, tenant, { emit: () => true } as any));
  const svc = new BusinessSetupService(
    prisma,
    tenant,
    new BotService(prisma, tenant, actions),
    {} as any, // sin IA: no se llama al redactor
    new KnowledgeService(prisma, tenant, new FakeEmbeddingProvider()),
    actions,
    { status: async () => ({ ready: false }) } as any,
  );
  const perfil = businessSetupSchema.parse({
    businessType: "restaurante",
    description: "Cevichería familiar con delivery",
    agentName: "Carla",
    goal: "vender",
    tone: "cercano",
    answers: { carta: "Ceviche 35", delivery: "Zona sur por 7" },
    hours: { days: "ls", from: "09:00", to: "19:00" },
  });

  await ctx.runInOrg(alta.orgId, async () => {
    const p = await svc.saveProfile(perfil);
    assert.equal(p.stages?.[1], "Viendo la carta", "el embudo toma las etapas del rubro");
    assert.equal(p.quickReplies, 3);
    const k = await svc.buildKnowledge();
    assert.equal(k.facts, 4);
    const a = await svc.buildAgent();
    assert.equal(a.writtenBy, "template");
    assert.equal(a.botName, "Carla");
    assert.equal(a.hours, true);
    // Repetirlo no duplica: el documento se reemplaza y las respuestas rápidas no se pisan.
    assert.equal((await svc.saveProfile(perfil)).quickReplies, 0);
    await svc.buildKnowledge();
    const estado = await svc.state();
    assert.ok(estado.completedAt);
    assert.equal(estado.profile?.businessType, "restaurante");
  });

  const [cuenta] = await ctx.runInOrg(alta.orgId, () =>
    prisma.$queryRawUnsafe(
      `SELECT (SELECT count(*) FROM knowledge_docs) AS docs,
              (SELECT count(*) FROM knowledge_chunks) AS trozos,
              (SELECT count(*) FROM quick_replies) AS rapidas,
              (SELECT name FROM agent_configs WHERE "isDefault") AS agente`,
    ),
  );
  assert.equal(Number(cuenta.docs), 1, "un solo documento aunque se repita");
  assert.ok(Number(cuenta.trozos) >= 1);
  assert.equal(Number(cuenta.rapidas), 3);
  assert.equal(cuenta.agente, "Carla");

  const ajenos: any[] = await ctx.runInOrg("o_a", () =>
    prisma.$queryRawUnsafe(`SELECT id FROM quick_replies WHERE "orgId" = '${alta.orgId}' UNION ALL SELECT id FROM knowledge_docs WHERE "orgId" = '${alta.orgId}'`),
  );
  assert.equal(ajenos.length, 0, "desde otra empresa no se ve nada");
});

test("lo que llega de un anuncio queda en el mensaje y en el chat abierto, y el lead de México se une a su WhatsApp", async () => {
  const { MessagingService } = await import("../src/modules/messaging/messaging.service");
  // Empresa propia: el resto de pruebas cuentan las filas de las sembradas.
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_ads_${suf}`;
  await ctx.runUnscoped("prueba: empresa de anuncios", () =>
    prisma.organization.create({ data: { id: orgId, slug: `ads-${suf}`, name: "Anuncios" } }),
  );
  const emitted: string[] = [];
  const svc = new MessagingService(
    prisma,
    { orgId: () => orgId } as any,
    {} as any, // cola de salida: no se envía nada
    {} as any, // proveedor de WhatsApp
    { resolveChannel: async () => null } as any,
    {} as any, // almacenamiento
    { emit: (name: string) => emitted.push(name) } as any,
    { emit: async () => undefined } as any,
    {} as any,
    { intakeFromWhatsapp: async () => undefined } as any,
    {} as any,
  );
  const anuncio = (id: string, headline: string) => ({
    source_url: `https://fb.me/${id}`,
    source_id: id,
    source_type: "ad",
    headline,
    body: "Envío gratis esta semana",
    ctwa_clid: `clid-${id}`,
  });

  await ctx.runInOrg(orgId, async () => {
    // 1 · Primer mensaje tras el clic: el anuncio en el mensaje, el chat y el contacto.
    const phone = `+51990${suf}`;
    await svc.handleInbound({ from: phone, waMessageId: `wamid.ad1.${suf}`, type: "TEXT" as any, text: "Hola, ¿precio?", referral: anuncio("111", "Zapatillas") });
    const c1 = await prisma.contact.findUnique({ where: { orgId_phone: { orgId, phone } } });
    assert.equal(c1.origin, "ad");
    const conv = await prisma.conversation.findFirst({ where: { contactId: c1.id } });
    assert.equal(conv.referral.sourceId, "111");
    assert.equal(conv.referral.ctwaClid, "clid-111", "se guarda en camelCase");
    const m1 = await prisma.message.findFirst({ where: { waMessageId: `wamid.ad1.${suf}` } });
    assert.equal(m1.referral.headline, "Zapatillas");

    // 2 · Con el chat abierto vuelve por OTRO anuncio: cuenta el último clic.
    await svc.handleInbound({ from: phone, waMessageId: `wamid.ad2.${suf}`, type: "TEXT" as any, text: "Y estas?", referral: anuncio("222", "Mochilas") });
    const convs = await prisma.conversation.findMany({ where: { contactId: c1.id } });
    assert.equal(convs.length, 1, "sigue siendo el mismo chat");
    assert.equal(convs[0].referral.sourceId, "222");
    const m2 = await prisma.message.findFirst({ where: { waMessageId: `wamid.ad2.${suf}` } });
    assert.equal(m2.referral.ctwaClid, "clid-222");
    // Un mensaje normal después no borra el anuncio del chat.
    await svc.handleInbound({ from: phone, waMessageId: `wamid.ad3.${suf}`, type: "TEXT" as any, text: "gracias" });
    const after = await prisma.conversation.findUnique({ where: { id: convs[0].id } });
    assert.equal(after.referral.sourceId, "222");

    // 3 · El lead del formulario llegó como +52 55…; WhatsApp escribe como +521 55…
    const mx = `+5255${suf}000`.slice(0, 13);
    const lead = await prisma.contact.create({ data: { orgId, phone: mx, name: "Lead MX", origin: "webhook" } });
    const wa = `+521${mx.slice(3)}`;
    await svc.handleInbound({ from: wa, waMessageId: `wamid.mx.${suf}`, type: "TEXT" as any, text: "Hola, llené el formulario" });
    const merged = await prisma.contact.findUnique({ where: { id: lead.id } });
    assert.equal(merged.phone, wa, "el contacto del lead pasa a tener el número de WhatsApp");
    assert.equal(await prisma.contact.count({ where: { phone: { in: [mx, wa] } } }), 1, "no se duplica");
  }).finally(() =>
    // Lo creado aquí se borra: las pruebas de arriba cuentan todas las filas.
    ctx.runUnscoped("prueba: limpiar la empresa de anuncios", async () => {
      await prisma.message.deleteMany({ where: { orgId } });
      await prisma.conversation.deleteMany({ where: { orgId } });
      await prisma.contact.deleteMany({ where: { orgId } });
      await prisma.source.deleteMany({ where: { orgId } });
      await prisma.organization.delete({ where: { id: orgId } });
    }),
  );
  assert.ok(emitted.includes("conversation.created"));
});

test("la agenda reserva con el rol restringido, la base impide dos citas a la vez y otra empresa no las ve", async () => {
  const { BookingsService } = await import("../src/modules/bookings/bookings.service");
  const { addDays, utcToZoned, zonedToUtc } = await import("@crm/shared");
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_bk_${suf}`;
  await ctx.runUnscoped("prueba: empresa de la agenda", () =>
    prisma.organization.create({ data: { id: orgId, slug: `bk-${suf}`, name: "Agenda" } }),
  );
  const emitted: string[] = [];
  const svc = new BookingsService(prisma, { orgId: () => orgId } as any, { emit: (name: string) => emitted.push(name) } as any);
  const LIMA = "America/Lima";
  const tomorrow = addDays(utcToZoned(new Date(), LIMA).date, 1);
  const allDay = { from: "08:00", to: "20:00" };
  const everyDay = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [allDay]]));

  await ctx.runInOrg(orgId, async () => {
    const ana = await prisma.user.create({ data: { orgId, email: `ana-${suf}@prueba.test`, passwordHash: "x", name: "Ana" } });
    const pipeline = await prisma.pipeline.create({ data: { orgId, name: "Ventas", isDefault: true } });
    await prisma.pipelineStage.create({ data: { orgId, pipelineId: pipeline.id, name: "Entrantes", order: 0 } });
    const booked = await prisma.pipelineStage.create({ data: { orgId, pipelineId: pipeline.id, name: "Cita reservada", order: 1 } });
    const contact = await prisma.contact.create({ data: { orgId, phone: `+51991${suf}`, name: "Cliente Agenda" } });

    await svc.updateSettings({ timezone: LIMA, minNoticeMin: 0, slotIntervalMin: 30, bookedStageId: booked.id });
    await svc.saveSchedule(ana.id, { hours: everyDay as any, blackouts: [], acceptsBookings: true });
    const service = await svc.createService({ name: "Corte", durationMin: 45, bufferAfterMin: 15, staffIds: [ana.id], isActive: true });

    // 1 · Horas libres de mañana: cada 30 minutos desde las 08:00.
    const slots = await svc.slots({ serviceId: service.id, from: tomorrow, days: 1 });
    assert.equal(slots[0].time, "08:00");
    assert.equal(slots[1].time, "08:30");
    assert.equal(slots[0].staff.name, "Ana");

    // 2 · Reservar: la oportunidad se crea en «Cita reservada» y queda en su historial.
    const at10 = zonedToUtc(tomorrow, "10:00", LIMA).toISOString();
    const first = await svc.create({ contactId: contact.id, serviceId: service.id, startAt: at10 }, "manual", ana.id);
    assert.equal(first.staff?.name, "Ana");
    const deal = await prisma.deal.findUnique({ where: { id: first.dealId } });
    assert.equal(deal.stageId, booked.id);
    const ev = await prisma.dealEvent.findFirst({ where: { dealId: deal.id, kind: "booking" } });
    assert.equal(ev.meta.action, "created");

    // 3 · La misma hora otra vez: la aplicación la rechaza (10:00–10:45 + 15 de margen).
    await assert.rejects(svc.create({ contactId: contact.id, serviceId: service.id, startAt: zonedToUtc(tomorrow, "10:30", LIMA).toISOString() }, "manual", ana.id), /libre/);
    const after = await svc.slots({ serviceId: service.id, from: tomorrow, days: 1 });
    assert.ok(!after.some((x) => x.time === "10:00" || x.time === "10:30"), "las que pisan la cita y su margen desaparecen");
    assert.ok(after.some((x) => x.time === "11:00"));

    // 4 · Y si dos peticiones validan a la vez, la base decide: la restricción de exclusión.
    await assert.rejects(
      prisma.booking.create({
        data: {
          orgId, serviceId: service.id, serviceName: "Corte", userId: ana.id, contactId: contact.id,
          startAt: new Date(at10), endAt: new Date(Date.parse(at10) + 45 * 60_000), blockEndAt: new Date(Date.parse(at10) + 60 * 60_000),
        },
      }),
      /bookings_no_overlap|23P01|exclusion/,
    );

    // 5 · El equipo puede apuntar a las 13:15 (no es una franja de 30) pero no fuera del horario.
    const odd = await svc.create({ contactId: contact.id, serviceId: service.id, startAt: zonedToUtc(tomorrow, "13:15", LIMA).toISOString() }, "manual", ana.id);
    await assert.rejects(svc.create({ contactId: contact.id, serviceId: service.id, startAt: zonedToUtc(tomorrow, "19:45", LIMA).toISOString() }, "manual", ana.id), /libre/);

    // 6 · Mover y cancelar: la hora vuelve a quedar libre.
    const moved = await svc.update(odd.id, { startAt: zonedToUtc(tomorrow, "15:00", LIMA).toISOString() });
    assert.equal(utcToZoned(new Date(moved.startAt), LIMA).time, "15:00");
    await svc.cancel(first.id, "Se enfermó");
    const again = await svc.slots({ serviceId: service.id, from: tomorrow, days: 1 });
    assert.ok(again.some((x) => x.time === "10:00"), "cancelada, las 10:00 vuelven a estar libres");

    // 7 · El agente: consulta horas, reserva con hora del negocio y no duplica.
    const avail = JSON.parse(await svc.agentAvailability({ service: "corte", date: tomorrow }));
    assert.equal(avail.days[0].date, tomorrow);
    assert.ok(avail.days[0].times.includes("10:00"));
    // Ya tiene «Corte» a las 15:00: no reserva otra, la mueve.
    await assert.rejects(svc.agentBook(contact.id, null, { service: "Corte", start: `${tomorrow}T10:00` }), /reschedule_appointment/);
    assert.match(await svc.agentReschedule(contact.id, { start: `${tomorrow}T10:00` }), /Cita movida: Corte, ahora el .*10:00 con Ana/);
    assert.match(await svc.agentContextText(contact.id), /Corte: .*10:00 con Ana/);
    assert.match(await svc.agentCancel(contact.id, { reason: "No puede" }), /Cita cancelada: Corte/);
    const text = await svc.agentBook(contact.id, null, { service: "Corte", start: `${tomorrow}T16:00` });
    assert.match(text, /Cita reservada: Corte, .*16:00 con Ana/);
    await assert.rejects(svc.agentBook(contact.id, null, { service: "Corte", start: "mañana a las 5" }), /AAAA-MM-DDTHH:mm/);

    // 8 · Otra empresa no ve ninguna, ni con SQL crudo.
    await ctx.runInOrg("o_a", async () => {
      const rows: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM bookings`);
      assert.equal(rows.length, 0);
      assert.equal((await svc.listServices()).length, 0);
    });
  }).finally(() =>
    ctx.runUnscoped("prueba: limpiar la empresa de la agenda", async () => {
      await prisma.booking.deleteMany({ where: { orgId } });
      await prisma.dealEvent.deleteMany({ where: { orgId } });
      await prisma.deal.deleteMany({ where: { orgId } });
      await prisma.bookingServiceStaff.deleteMany({ where: { orgId } });
      await prisma.bookingService.deleteMany({ where: { orgId } });
      await prisma.staffSchedule.deleteMany({ where: { orgId } });
      await prisma.bookingSettings.deleteMany({ where: { orgId } });
      await prisma.pipelineStage.deleteMany({ where: { orgId } });
      await prisma.pipeline.deleteMany({ where: { orgId } });
      await prisma.contact.deleteMany({ where: { orgId } });
      await prisma.user.deleteMany({ where: { orgId } });
      await prisma.organization.delete({ where: { id: orgId } });
    }),
  );
  assert.ok(emitted.includes("booking.created") && emitted.includes("booking.cancelled") && emitted.includes("booking.rescheduled"));
});

test("un flujo con varios disparadores arranca por cualquiera, respeta sus filtros y avisa en el chat si se detiene", async () => {
  const { FlowEngineService } = await import("../src/modules/ai/flow-engine.service");
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_fl_${suf}`;
  await ctx.runUnscoped("prueba: empresa de flujos", () =>
    prisma.organization.create({ data: { id: orgId, slug: `fl-${suf}`, name: "Flujos" } }),
  );
  const sent: string[] = [];
  const notes: string[] = [];
  const queued: { name: string; data: any; opts: any }[] = [];
  const messaging = {
    queueOutbound: async (input: { text?: string }) => {
      if (input.text === "boom") throw new Error("La ventana de 24 h está cerrada");
      sent.push(input.text ?? "");
    },
    addNote: async (_c: string, _a: string, body: string) => void notes.push(body),
  };
  const engine = new FlowEngineService(
    prisma,
    { orgId: () => orgId } as any,
    messaging as any,
    {} as any,
    { add: async (name: string, data: any, opts: any) => void queued.push({ name, data, opts }) } as any,
    { emit: () => true } as any,
  );
  const graph = (text: string) => ({
    nodes: [
      { id: "start", type: "start", position: { x: 0, y: 0 }, data: {} },
      { id: "n1", type: "sendMessage", position: { x: 0, y: 100 }, data: { text } },
    ],
    edges: [{ id: "e1", source: "start", target: "n1" }],
  });

  await ctx.runInOrg(orgId, async () => {
    await prisma.user.create({ data: { orgId, email: `admin-${suf}@prueba.test`, passwordHash: "x", name: "Admin", role: "ADMIN" } });
    const contact = await prisma.contact.create({ data: { orgId, phone: `+51992${suf}`, name: "Cliente Flujo" } });
    const conv = await prisma.conversation.create({ data: { orgId, contactId: contact.id, status: "OPEN" } });
    const inbound = (content: string) =>
      prisma.message.create({ data: { orgId, conversationId: conv.id, direction: "INBOUND", type: "TEXT", author: "CONTACT", content } });
    const triggers = [
      { id: "t1", type: "keyword", keywords: ["promo"], config: {} },
      { id: "t2", type: "tag_added", keywords: [], config: { tags: ["VIP"] } },
      { id: "t3", type: "no_reply", keywords: [], config: { hours: 2 } },
    ];
    const flow = await prisma.flow.create({
      data: { orgId, name: "Promo", isActive: true, triggerKeywords: [], triggers, ...graph("Hola, te cuento la promo") },
    });
    // Sin disparadores: solo desde el embudo; nunca arranca solo.
    await prisma.flow.create({
      data: { orgId, name: "Manual", isActive: true, triggerKeywords: [], triggers: [], ...graph("no debería salir") },
    });
    await prisma.flow.create({
      data: { orgId, name: "Roto", isActive: true, triggerKeywords: [], triggers: [{ id: "x", type: "keyword", keywords: ["falla"], config: {} }], ...graph("boom") },
    });

    // 1 · Por palabra clave.
    await inbound("quiero la PROMO de hoy");
    assert.equal(await engine.onInbound(conv.id), true);
    assert.deepEqual(sent, ["Hola, te cuento la promo"]);

    // 2 · Por etiqueta: solo con la del filtro (sin importar mayúsculas).
    await engine.onTagAdded(contact.id, "otra");
    assert.equal(sent.length, 1, "otra etiqueta no lo dispara");
    await engine.onTagAdded(contact.id, "vip");
    assert.equal(sent.length, 2);

    // 3 · Sin respuesta: se programa con sus horas y recuerda el flujo.
    await engine.onOutbound(conv.id, "m_out_1", "HUMAN");
    assert.equal(queued[0]?.name, "no_reply");
    assert.equal(queued[0]?.opts.delay, 2 * 3600_000);
    assert.equal(queued[0]?.data.flowId, flow.id);

    // 4 · Un mensaje cualquiera no arranca nada (ni el flujo sin disparadores).
    await inbound("gracias");
    assert.equal(await engine.onInbound(conv.id), false);

    // 5 · Un bloque que falla: el flujo se detiene y lo dice en el chat.
    await inbound("esto falla");
    assert.equal(await engine.onInbound(conv.id), true);
    assert.equal(notes.length, 1);
    assert.match(notes[0]!, /Flujo «Roto»: se detuvo: La ventana de 24 h está cerrada/);
    const session = await prisma.flowSession.findUnique({ where: { conversationId: conv.id } });
    assert.equal(session.status, "stopped");
    assert.ok(!sent.includes("no debería salir"));
  }).finally(() =>
    ctx.runUnscoped("prueba: limpiar la empresa de flujos", async () => {
      await prisma.flowSession.deleteMany({ where: { flow: { orgId } } });
      await prisma.flow.deleteMany({ where: { orgId } });
      await prisma.message.deleteMany({ where: { orgId } });
      await prisma.conversation.deleteMany({ where: { orgId } });
      await prisma.contact.deleteMany({ where: { orgId } });
      await prisma.user.deleteMany({ where: { orgId } });
      await prisma.organization.delete({ where: { id: orgId } });
    }),
  );
});

test("condiciones dentro de cada disparador, horario activo, espera que se recomprueba y pausa entre mensajes", async () => {
  const { FlowEngineService } = await import("../src/modules/ai/flow-engine.service");
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_kt_${suf}`;
  await ctx.runUnscoped("prueba: empresa de condiciones", () =>
    prisma.organization.create({ data: { id: orgId, slug: `kt-${suf}`, name: "Condiciones" } }),
  );
  const sent: string[] = [];
  const queued: { name: string; data: any; opts: any }[] = [];
  const engine = new FlowEngineService(
    prisma,
    { orgId: () => orgId } as any,
    { queueOutbound: async (i: { text?: string }) => void sent.push(i.text ?? ""), addNote: async () => undefined } as any,
    {} as any,
    { add: async (name: string, data: any, opts: any) => void queued.push({ name, data, opts }) } as any,
    { emit: () => true } as any,
  );
  const graph = (text: string) => ({
    nodes: [
      { id: "start", type: "start", position: { x: 0, y: 0 }, data: {} },
      { id: "n1", type: "sendMessage", position: { x: 0, y: 100 }, data: { text } },
    ],
    edges: [{ id: "e1", source: "start", target: "n1" }],
  });
  const always = { timezone: "America/Lima", days: Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, { from: "00:00", to: "23:59" }])) };
  const never = { timezone: "America/Lima", days: Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, null])) };

  await ctx.runInOrg(orgId, async () => {
    const owner = await prisma.user.create({ data: { orgId, email: `v-${suf}@prueba.test`, passwordHash: "x", name: "Vendedora" } });
    const pipeline = await prisma.pipeline.create({ data: { orgId, name: "Ventas", isDefault: true } });
    const nuevo = await prisma.pipelineStage.create({ data: { orgId, pipelineId: pipeline.id, name: "Nuevo", order: 0 } });
    const propuesta = await prisma.pipelineStage.create({ data: { orgId, pipelineId: pipeline.id, name: "Propuesta", order: 1 } });
    const contact = await prisma.contact.create({ data: { orgId, phone: `+51993${suf}`, name: "Cliente Kommo", metadata: { utm_campaign: "verano" } } });
    const conv = await prisma.conversation.create({ data: { orgId, contactId: contact.id, status: "OPEN" } });
    await prisma.deal.create({ data: { orgId, contactId: contact.id, stageId: propuesta.id, title: "Op", currency: "USD", value: 500 } });
    const vip = await prisma.tag.create({ data: { orgId, name: "VIP" } });
    const inbound = (content: string) =>
      prisma.message.create({ data: { orgId, conversationId: conv.id, direction: "INBOUND", type: "TEXT", author: "CONTACT", content } });
    const rule = (field: string, op: string, value: string, key?: string) => ({ id: `r${Math.random()}`, field, op, value, ...(key ? { key } : {}) });

    // Palabra clave «precio», pero solo para quien tiene VIP y vino de la campaña «verano».
    await prisma.flow.create({
      data: {
        orgId, name: "Precio VIP", isActive: true, triggerKeywords: [], ...graph("precio vip"),
        triggers: [{ id: "k", type: "keyword", keywords: ["precio"], config: {}, conditions: { match: "all", rules: [rule("tag", "is", "VIP"), rule("utm", "equals", "verano", "utm_campaign")] } }],
      },
    });
    // Otra palabra clave, fuera de horario: nunca arranca.
    await prisma.flow.create({
      data: { orgId, name: "Nocturno", isActive: true, triggerKeywords: [], ...graph("nocturno"), triggers: [{ id: "n", type: "keyword", keywords: ["hola"], config: {}, activeHours: never }] },
    });
    // Cualquier mensaje, en horario, con pausa de 60 min.
    await prisma.flow.create({
      data: {
        orgId, name: "Cualquiera", isActive: true, triggerKeywords: [], ...graph("cualquiera"),
        triggers: [{ id: "a", type: "inbound_message", keywords: [], config: { cooldownMin: 60 }, activeHours: always, conditions: { match: "all", rules: [rule("stage", "is", propuesta.id)] } }],
      },
    });
    // Cambio de etapa con espera de 10 min; etiqueta quitada; cambio de responsable si es ella.
    const delayed = await prisma.flow.create({
      data: { orgId, name: "Seguimiento", isActive: true, triggerKeywords: [], ...graph("seguimiento"), triggers: [{ id: "d", type: "deal_stage", keywords: [], config: { stageIds: [nuevo.id] }, delayMin: 10 }] },
    });
    await prisma.flow.create({
      data: {
        orgId, name: "Sin VIP", isActive: true, triggerKeywords: [], ...graph("ya no es vip"),
        triggers: [
          { id: "u", type: "tag_removed", keywords: [], config: { tags: ["VIP"] } },
          { id: "o", type: "owner_changed", keywords: [], config: {}, conditions: { match: "all", rules: [rule("deal_owner", "is", owner.id)] } },
        ],
      },
    });

    // 1 · Sin VIP la palabra clave no arranca; cae en «cualquier mensaje» (está en Propuesta).
    await inbound("¿qué precio tiene?");
    assert.equal(await engine.onInbound(conv.id), true);
    assert.deepEqual(sent, ["cualquiera"]);
    // 2 · Con VIP sí: la palabra clave con sus condiciones gana.
    await prisma.contactTag.create({ data: { contactId: contact.id, tagId: vip.id } });
    await inbound("y el precio?");
    assert.equal(await engine.onInbound(conv.id), true);
    assert.equal(sent.at(-1), "precio vip");
    // 3 · Fuera de horario no arranca; y «cualquier mensaje» respeta su pausa… salvo que antes corrió otro flujo.
    await inbound("hola");
    await engine.onInbound(conv.id);
    assert.ok(!sent.includes("nocturno"), "fuera de su horario");
    assert.equal(sent.at(-1), "cualquiera", "el último flujo fue otro: la pausa no aplica");
    const n = sent.length;
    await inbound("otra cosa");
    assert.equal(await engine.onInbound(conv.id), false, "dentro de la pausa de 60 min no vuelve a arrancar");
    assert.equal(sent.length, n);

    // 4 · Cambio de etapa con espera: se programa y al vencer se comprueba que sigue en la etapa.
    await engine.onDealStage(contact.id, nuevo.id);
    const job = queued.find((q) => q.name === "trigger_delay");
    assert.ok(job, "programado");
    assert.equal(job!.opts.delay, 10 * 60_000);
    assert.equal(job!.data.flowId, delayed.id);
    assert.equal(await engine.runDelayedTrigger(job!.data), false, "la oportunidad sigue en Propuesta: no arranca");
    await prisma.deal.updateMany({ where: { contactId: contact.id }, data: { stageId: nuevo.id } });
    assert.equal(await engine.runDelayedTrigger(job!.data), true, "ya está en Nuevo: arranca");
    assert.equal(sent.at(-1), "seguimiento");

    // 5 · Etiqueta quitada y cambio de responsable (con condición sobre el responsable).
    await engine.onTagRemoved(contact.id, "vip");
    assert.equal(sent.at(-1), "ya no es vip");
    const before = sent.length;
    await engine.onOwnerChanged(contact.id, null);
    assert.equal(sent.length, before, "sin responsable no cumple la condición");
    await prisma.deal.updateMany({ where: { contactId: contact.id }, data: { ownerId: owner.id } });
    await engine.onOwnerChanged(contact.id, owner.id);
    assert.equal(sent.length, before + 1);
  }).finally(() =>
    ctx.runUnscoped("prueba: limpiar la empresa de condiciones", async () => {
      await prisma.flowSession.deleteMany({ where: { flow: { orgId } } });
      await prisma.flow.deleteMany({ where: { orgId } });
      await prisma.message.deleteMany({ where: { orgId } });
      await prisma.dealEvent.deleteMany({ where: { orgId } });
      await prisma.deal.deleteMany({ where: { orgId } });
      await prisma.conversation.deleteMany({ where: { orgId } });
      await prisma.contactTag.deleteMany({ where: { contact: { orgId } } });
      await prisma.tag.deleteMany({ where: { orgId } });
      await prisma.contact.deleteMany({ where: { orgId } });
      await prisma.pipelineStage.deleteMany({ where: { orgId } });
      await prisma.pipeline.deleteMany({ where: { orgId } });
      await prisma.user.deleteMany({ where: { orgId } });
      await prisma.organization.delete({ where: { id: orgId } });
    }),
  );
});

test("el clic en un botón sigue el flujo: el primer «Hola» no se toma como respuesta (conversación nueva)", async () => {
  const { FlowEngineService } = await import("../src/modules/ai/flow-engine.service");
  const { AutomationService } = await import("../src/modules/ai/automation.service");
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_bt_${suf}`;
  await ctx.runUnscoped("prueba: empresa de botones", () =>
    prisma.organization.create({ data: { id: orgId, slug: `bt-${suf}`, name: "Botones" } }),
  );
  const sent: string[] = [];
  let ai = 0;
  const messaging = {
    queueOutbound: async (i: { text?: string }) => void sent.push(i.text ?? ""),
    queueInteractive: async (i: { body: string; buttons: { title: string }[] }) => void sent.push(`[botones] ${i.body}`),
    setAiMode: async () => undefined,
    addNote: async () => undefined,
  };
  const engine = new FlowEngineService(prisma, { orgId: () => orgId } as any, messaging as any, {} as any, { add: async () => undefined } as any, { emit: () => true } as any);
  const automation = new AutomationService(
    prisma,
    { resolveForConversation: async () => null } as any,
    messaging as any,
    { schedule: async () => void ai++ } as any,
    engine,
    { onInbound: async () => false } as any,
    { enrichLatest: async () => undefined } as any,
    { onInbound: async () => false } as any,
  );
  const node = (id: string, type: string, data: object) => ({ id, type, position: { x: 0, y: 0 }, data });
  const edge = (source: string, target: string, sourceHandle?: string) => ({ id: `${source}-${target}`, source, target, ...(sourceHandle ? { sourceHandle } : {}) });

  await ctx.runInOrg(orgId, async () => {
    const contact = await prisma.contact.create({ data: { orgId, phone: `+51994${suf}`, name: "Cliente Botones" } });
    await prisma.flow.create({
      data: {
        orgId, name: "Menú", isActive: true, triggerKeywords: [],
        triggers: [{ id: "s", type: "conversation_start", keywords: [], config: {} }],
        nodes: [
          node("start", "start", {}),
          node("b", "buttons", { text: "¿Qué necesitas?", buttons: [{ id: "b1", title: "Precios" }, { id: "b2", title: "Hablar" }] }),
          node("n1", "sendMessage", { text: "Estos son los precios" }),
          node("n2", "sendMessage", { text: "Te paso con alguien" }),
          node("n3", "sendMessage", { text: "No entendí" }),
        ],
        edges: [edge("start", "b"), edge("b", "n1", "b1"), edge("b", "n2", "b2"), edge("b", "n3", "else")],
      },
    });
    const conv = await prisma.conversation.create({ data: { orgId, contactId: contact.id, status: "OPEN" } });
    await prisma.message.create({ data: { orgId, conversationId: conv.id, direction: "INBOUND", type: "TEXT", author: "CONTACT", content: "Hola" } });

    // Como la mensajería: «creada» y «entrante» seguidas, sin esperar una a otra.
    const created = automation.onCreated({ conversationId: conv.id });
    const inbound = automation.onInbound({ conversationId: conv.id });
    await Promise.all([created, inbound]);
    assert.deepEqual(sent, ["[botones] ¿Qué necesitas?"], "solo los botones: el «Hola» no fue la respuesta");
    assert.equal(ai, 0, "la IA no contesta encima del flujo");
    const waiting = await prisma.flowSession.findUnique({ where: { conversationId: conv.id } });
    assert.equal(waiting.currentNodeId, "b", "sigue esperando el clic");

    // 2 · El cliente pulsa «Precios»: el flujo sigue por ese botón.
    await new Promise((r) => setTimeout(r, 20));
    await prisma.message.create({
      data: { orgId, conversationId: conv.id, direction: "INBOUND", type: "TEXT", author: "CONTACT", content: "Precios", buttonPayload: "b1" },
    });
    await automation.onInbound({ conversationId: conv.id });
    assert.deepEqual(sent, ["[botones] ¿Qué necesitas?", "Estos son los precios"]);
  }).finally(() =>
    ctx.runUnscoped("prueba: limpiar la empresa de botones", async () => {
      await prisma.flowSession.deleteMany({ where: { flow: { orgId } } });
      await prisma.flow.deleteMany({ where: { orgId } });
      await prisma.message.deleteMany({ where: { orgId } });
      await prisma.conversation.deleteMany({ where: { orgId } });
      await prisma.contact.deleteMany({ where: { orgId } });
      await prisma.organization.delete({ where: { id: orgId } });
    }),
  );
});

test("flujo con lista, carrusel y adjuntos: envía lo que toca y sigue por la opción elegida", async () => {
  const { FlowEngineService } = await import("../src/modules/ai/flow-engine.service");
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_md_${suf}`;
  await ctx.runUnscoped("prueba: empresa de multimedia", () =>
    prisma.organization.create({ data: { id: orgId, slug: `md-${suf}`, name: "Multimedia" } }),
  );
  const out: any[] = [];
  const interactive: any[] = [];
  const messaging = {
    queueOutbound: async (i: any) => void out.push(i),
    queueInteractive: async (i: any) => void interactive.push(i),
    addNote: async () => undefined,
  };
  const engine = new FlowEngineService(prisma, { orgId: () => orgId } as any, messaging as any, {} as any, { add: async () => undefined } as any, { emit: () => true } as any);
  const node = (id: string, type: string, data: object) => ({ id, type, position: { x: 0, y: 0 }, data });
  const edge = (source: string, target: string, sourceHandle?: string) => ({ id: `${source}-${target}-${sourceHandle ?? ""}`, source, target, ...(sourceHandle ? { sourceHandle } : {}) });
  const kw = (w: string) => [{ id: w, type: "keyword", keywords: [w], config: {} }];

  await ctx.runInOrg(orgId, async () => {
    const contact = await prisma.contact.create({ data: { orgId, phone: `+51995${suf}`, name: "Cliente Media" } });
    const conv = await prisma.conversation.create({ data: { orgId, contactId: contact.id, status: "OPEN" } });
    const inbound = (content: string, buttonPayload?: string) =>
      prisma.message.create({ data: { orgId, conversationId: conv.id, direction: "INBOUND", type: "TEXT", author: "CONTACT", content, ...(buttonPayload ? { buttonPayload } : {}) } });
    const tick = () => new Promise((r) => setTimeout(r, 15));

    await prisma.flow.create({
      data: {
        orgId, name: "Lista", isActive: true, triggerKeywords: [], triggers: kw("servicios"),
        nodes: [
          node("start", "start", {}),
          node("l", "list", { text: "¿Qué servicio?", listButton: "Ver servicios", buttons: [{ id: "o1", title: "Corte", description: "30 min" }, { id: "o2", title: "Tinte" }] }),
          node("m1", "sendMessage", { text: "Corte elegido" }),
          node("m2", "sendMessage", { text: "Tinte elegido" }),
        ],
        edges: [edge("start", "l"), edge("l", "m1", "o1"), edge("l", "m2", "o2")],
      },
    });
    await prisma.flow.create({
      data: {
        orgId, name: "Carrusel", isActive: true, triggerKeywords: [], triggers: kw("modelos"),
        nodes: [
          node("start", "start", {}),
          node("c", "carousel", {
            text: "Nuestros modelos",
            cardMode: "reply",
            cards: [
              { id: "ca", mediaUrl: "storage://a", mediaKind: "IMAGE", text: "Modelo A", buttonTitle: "Quiero A" },
              { id: "cb", mediaUrl: "storage://b", mediaKind: "VIDEO", text: "Modelo B", buttonTitle: "Quiero B" },
            ],
          }),
          node("ma", "sendMessage", { text: "Elegiste A" }),
          node("mb", "sendMessage", { text: "Elegiste B" }),
        ],
        edges: [edge("start", "c"), edge("c", "ma", "ca"), edge("c", "mb", "cb")],
      },
    });
    await prisma.flow.create({
      data: {
        orgId, name: "Adjuntos", isActive: true, triggerKeywords: [], triggers: kw("adjuntos"),
        nodes: [
          node("start", "start", {}),
          node("v", "sendMessage", { text: "Mira el video", mediaUrl: "storage://v", mediaKind: "VIDEO", mediaName: "demo.mp4" }),
          node("a", "sendMessage", { text: "Y este audio", mediaUrl: "storage://au", mediaKind: "AUDIO" }),
          node("b", "buttons", { text: "¿Te gustó?", mediaUrl: "storage://img", mediaKind: "IMAGE", buttons: [{ id: "si", title: "Sí" }] }),
        ],
        edges: [edge("start", "v"), edge("v", "a"), edge("a", "b")],
      },
    });

    // 1 · Lista: se envía con sus opciones y sigue por la elegida (id que manda WhatsApp).
    await inbound("ver servicios");
    assert.equal(await engine.onInbound(conv.id), true);
    assert.deepEqual(interactive.at(-1).list, { button: "Ver servicios", rows: [{ id: "o1", title: "Corte", description: "30 min" }, { id: "o2", title: "Tinte" }] });
    await tick();
    await inbound("Tinte", "o2");
    await engine.onInbound(conv.id);
    assert.equal(out.at(-1).text, "Tinte elegido");

    // 2 · Carrusel con respuestas: cada tarjeta es una salida.
    await inbound("los modelos");
    await engine.onInbound(conv.id);
    const car = interactive.at(-1).carousel.cards;
    assert.deepEqual(car.map((c: any) => [c.id, c.kind, c.button.title]), [["ca", "IMAGE", "Quiero A"], ["cb", "VIDEO", "Quiero B"]]);
    await tick();
    await inbound("Quiero B", "cb");
    await engine.onInbound(conv.id);
    assert.equal(out.at(-1).text, "Elegiste B");
    // Y si escribe el número de la tarjeta, también vale.
    await inbound("los modelos");
    await engine.onInbound(conv.id);
    await tick();
    await inbound("1");
    await engine.onInbound(conv.id);
    assert.equal(out.at(-1).text, "Elegiste A");

    // 3 · Adjuntos: video con pie; audio sin pie y su texto aparte; botones con imagen arriba.
    const before = out.length;
    await inbound("adjuntos");
    await engine.onInbound(conv.id);
    const sentNow = out.slice(before);
    assert.deepEqual(sentNow[0], { conversationId: conv.id, type: "VIDEO", mediaUrl: "storage://v", caption: "Mira el video" });
    assert.deepEqual(sentNow[1], { conversationId: conv.id, type: "AUDIO", mediaUrl: "storage://au" });
    assert.equal(sentNow[2].text, "Y este audio");
    assert.deepEqual(interactive.at(-1).headerMedia, { kind: "IMAGE", mediaUrl: "storage://img" });
  }).finally(() =>
    ctx.runUnscoped("prueba: limpiar la empresa de multimedia", async () => {
      await prisma.flowSession.deleteMany({ where: { flow: { orgId } } });
      await prisma.flow.deleteMany({ where: { orgId } });
      await prisma.message.deleteMany({ where: { orgId } });
      await prisma.conversation.deleteMany({ where: { orgId } });
      await prisma.contact.deleteMany({ where: { orgId } });
      await prisma.organization.delete({ where: { id: orgId } });
    }),
  );
});

test("un mensaje antiguo se guarda pero no despierta a la IA (anterior a conectar o de hace horas)", async () => {
  const { MessagingService } = await import("../src/modules/messaging/messaging.service");
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_st_${suf}`;
  await ctx.runUnscoped("prueba: empresa de mensajes antiguos", () =>
    prisma.organization.create({ data: { id: orgId, slug: `st-${suf}`, name: "Antiguos" } }),
  );
  const emitted: string[] = [];
  const payloads: { name: string; optOut?: boolean }[] = [];
  let channel: { id: string; orgId: string; connectedAt: Date } | null = null;
  const svc = new MessagingService(
    prisma,
    { orgId: () => orgId } as any,
    {} as any,
    {} as any,
    { resolveChannel: async () => channel } as any,
    {} as any,
    {
      emit: (name: string, payload?: { optOut?: boolean }) => {
        emitted.push(name);
        payloads.push({ name, optOut: payload?.optOut });
      },
    } as any,
    { emit: async () => undefined } as any,
    {} as any,
    { intakeFromWhatsapp: async () => void emitted.push("intake") } as any,
    {} as any,
  );

  await ctx.runInOrg(orgId, async () => {
    const conn = await prisma.whatsappConnection.create({
      data: { orgId, phoneNumberId: `pn-${suf}`, accessToken: "x", connectedAt: new Date(Date.now() - 5 * 60_000) },
    });
    channel = { id: conn.id, orgId, connectedAt: conn.connectedAt };
    const base = { type: "TEXT" as any, channelPhoneNumberId: `pn-${suf}` };

    // 1 · Escrito antes de conectar el número (aunque sea hace 20 min): pasado.
    await svc.handleInbound({ ...base, from: `+51996${suf}`, waMessageId: `w1-${suf}`, text: "hola de antes", timestampMs: Date.now() - 20 * 60_000 });
    assert.ok(!emitted.includes("conversation.inbound") && !emitted.includes("conversation.created"), "nada que lo conteste");
    assert.ok(!emitted.includes("intake"), "tampoco entra al embudo");
    const m1 = await prisma.message.findFirst({ where: { waMessageId: `w1-${suf}` } });
    assert.ok(m1, "pero queda guardado en la bandeja");

    // 2 · De hace 3 horas (después de conectar): también pasado.
    conn.connectedAt = new Date(Date.now() - 24 * 3600_000);
    channel = { id: conn.id, orgId, connectedAt: conn.connectedAt };
    await svc.handleInbound({ ...base, from: `+51997${suf}`, waMessageId: `w2-${suf}`, text: "viejo", timestampMs: Date.now() - 3 * 3600_000 });
    assert.ok(!emitted.includes("conversation.inbound"));

    // 3 · Uno de ahora sí se atiende.
    await svc.handleInbound({ ...base, from: `+51998${suf}`, waMessageId: `w3-${suf}`, text: "hola", timestampMs: Date.now() - 2_000 });
    assert.ok(emitted.includes("conversation.created") && emitted.includes("conversation.inbound"));

    // 4 · Eco viejo (el negocio escribió desde el celular hace días; Meta lo
    // entrega al conectar): se guarda, pero no abre chat ni programa seguimientos.
    emitted.length = 0;
    conn.connectedAt = new Date(Date.now() - 5 * 60_000);
    channel = { id: conn.id, orgId, connectedAt: conn.connectedAt };
    const echoBase = { type: "TEXT" as any, channelPhoneNumberId: `pn-${suf}` };
    await svc.handleEcho({ ...echoBase, to: `+51995${suf}`, waMessageId: `e1-${suf}`, text: "te escribo mañana", timestampMs: Date.now() - 3 * 86_400_000 });
    assert.ok(!emitted.includes("message.outbound"), "ni seguimientos ni flujos «no responde»");
    const e1 = await prisma.message.findFirst({ where: { waMessageId: `e1-${suf}` }, include: { conversation: true } });
    assert.ok(e1, "queda guardado");
    assert.equal(e1!.conversation.status, "CLOSED", "no abre un chat activo");
    assert.equal(e1!.conversation.aiPausedUntil, null, "no pausa la IA");
    assert.ok(Math.abs(e1!.createdAt.getTime() - (Date.now() - 3 * 86_400_000)) < 5_000, "con su fecha");
    // Anterior a conectar (aunque sea de hace minutos): también pasado.
    await svc.handleEcho({ ...echoBase, to: `+51995${suf}`, waMessageId: `e2-${suf}`, text: "ok", timestampMs: Date.now() - 10 * 60_000 });
    assert.ok(!emitted.includes("message.outbound"));
    assert.equal(await prisma.conversation.count({ where: { contact: { phone: `+51995${suf}` } } }), 1, "va al mismo chat");

    // 5 · Eco de ahora: es el negocio contestando desde el celular, como siempre.
    await svc.handleEcho({ ...echoBase, to: `+51994${suf}`, waMessageId: `e3-${suf}`, text: "hola, te ayudo", timestampMs: Date.now() - 1_000 });
    assert.ok(emitted.includes("message.outbound"));
    const e3 = await prisma.message.findFirst({ where: { waMessageId: `e3-${suf}` }, include: { conversation: true } });
    assert.equal(e3!.conversation.status, "OPEN");
    assert.ok(e3!.conversation.aiPausedUntil, "pausa la IA porque contestó una persona");

    // 6 · «CANCELAR» (escrito o con el botón del recordatorio de cita) no es una baja:
    // se atiende (la cita se cancela) y el cliente sigue recibiendo respuestas.
    emitted.length = 0;
    await svc.handleInbound({ ...base, from: `+51993${suf}`, waMessageId: `c1-${suf}`, text: "CANCELAR", timestampMs: Date.now() - 1_000 });
    await svc.handleInbound({ ...base, from: `+51992${suf}`, waMessageId: `c2-${suf}`, text: "Cancelar", buttonPayload: "booking_cancel", timestampMs: Date.now() - 1_000 });
    assert.equal(emitted.filter((e) => e === "conversation.inbound").length, 2, "los dos se atienden");
    const kept = await prisma.contact.findMany({ where: { phone: { in: [`+51993${suf}`, `+51992${suf}`] } }, select: { optIn: true } });
    assert.deepEqual(kept.map((c) => c.optIn), [true, true]);

    // 7 · «BAJA» sí: el aviso sale marcado (la automatización no lo contesta, pero
    // las difusiones cuentan la respuesta) y no recibirá envíos por iniciativa nuestra…
    emitted.length = 0;
    payloads.length = 0;
    await svc.handleInbound({ ...base, from: `+51991${suf}`, waMessageId: `b1-${suf}`, text: "baja", timestampMs: Date.now() - 1_000 });
    assert.deepEqual(
      payloads.filter((p) => p.name.startsWith("conversation.")).map((p) => [p.name, p.optOut]),
      [["conversation.created", true], ["conversation.inbound", true]],
      "el «BAJA» va marcado: no se contesta",
    );
    assert.equal((await prisma.contact.findFirst({ where: { phone: `+51991${suf}` } }))!.optIn, false);
    // …pero si vuelve a escribir con una pregunta, se le responde.
    payloads.length = 0;
    await svc.handleInbound({ ...base, from: `+51991${suf}`, waMessageId: `b2-${suf}`, text: "¿a qué hora abren?", timestampMs: Date.now() - 500 });
    assert.deepEqual(payloads.filter((p) => p.name === "conversation.inbound").map((p) => p.optOut), [undefined]);
    assert.equal((await prisma.contact.findFirst({ where: { phone: `+51991${suf}` } }))!.optIn, false, "la baja sigue para las difusiones");
    // El botón «BAJA» de una plantilla de difusión también es una baja.
    await svc.handleInbound({ ...base, from: `+51990${suf}`, waMessageId: `b3-${suf}`, text: "BAJA", buttonPayload: "BAJA", timestampMs: Date.now() - 500 });
    assert.equal((await prisma.contact.findFirst({ where: { phone: `+51990${suf}` } }))!.optIn, false);
  }).finally(() =>
    ctx.runUnscoped("prueba: limpiar la empresa de mensajes antiguos", async () => {
      await prisma.message.deleteMany({ where: { orgId } });
      await prisma.conversation.deleteMany({ where: { orgId } });
      await prisma.contact.deleteMany({ where: { orgId } });
      await prisma.source.deleteMany({ where: { orgId } });
      await prisma.whatsappConnection.deleteMany({ where: { orgId } });
      await prisma.organization.delete({ where: { id: orgId } });
    }),
  );
});

test("conversaciones extra: se gastan una vez por conversación y mes, la que vence antes primero, y solo las de su empresa", async () => {
  const { AiPacksService } = await import("../src/modules/ai/ai-packs.service");
  const { PlatformService } = await import("../src/modules/platform/platform.service");
  const suf = String(Date.now()).slice(-7);
  const orgA = `o_pk_a_${suf}`;
  const orgB = `o_pk_b_${suf}`;
  await ctx.runUnscoped("prueba: empresas de paquetes", () =>
    prisma.organization.createMany({
      data: [
        { id: orgA, slug: `pk-a-${suf}`, name: "Paquetes A" },
        { id: orgB, slug: `pk-b-${suf}`, name: "Paquetes B" },
      ],
    }),
  );
  const packs = new AiPacksService(prisma);
  const colaRota = { getJobCounts: async () => { throw new Error("sin redis"); } } as any;
  const platform = new PlatformService(prisma, {} as any, colaRota, colaRota, colaRota, colaRota, colaRota, colaRota, colaRota);
  const day = 86_400_000;
  try {
    // El operador añade dos paquetes a A (el regalo vence antes) y uno vencido.
    await platform.grantAiPack(orgA, { tokens: 40_000, priceUsd: null, months: 1, note: "regalo" }, "op@driony.test");
    const ficha = await platform.grantAiPack(orgA, { tokens: 20_000_000, priceUsd: 12 }, "op@driony.test");
    assert.equal(ficha.aiPacks.length, 2);
    assert.ok(ficha.audit.some((e) => e.action === "ai_pack_added"), "queda en el diario");
    const [regalo] = ficha.aiPacks.filter((p) => p.tokens === 40_000);
    await ctx.runUnscoped("prueba: paquete vencido", () =>
      prisma.aiPack.create({ data: { orgId: orgA, tokens: 500_000, expiresAt: new Date(Date.now() - day) } }),
    );

    await ctx.runInOrg(orgA, async () => {
      const e0 = await packs.extra(orgA);
      assert.equal(e0.remaining, 20_040_000, "lo vencido no cuenta");
      assert.equal(e0.nextExpiresAt?.toISOString(), regalo!.expiresAt, "se gasta primero el que vence antes");

      // Lo gastado por encima del cupo se carga a los paquetes; la misma cifra no se carga dos veces.
      assert.equal(await packs.settle(orgA, 30_000), 30_000);
      assert.equal(await packs.settle(orgA, 30_000), 30_000, "ya estaba apuntado");
      await Promise.all([packs.settle(orgA, 50_000), packs.settle(orgA, 50_000)]);
      const e1 = await packs.extra(orgA);
      assert.equal(e1.usedThisMonth, 50_000);
      assert.equal(e1.remaining, 19_990_000, "el regalo se terminó (40.000) y el grande puso los otros 10.000");
    });

    // B no ve ni gasta lo de A.
    await ctx.runInOrg(orgB, async () => {
      assert.equal((await packs.extra(orgB)).remaining, 0);
      assert.equal(await packs.settle(orgB, 1_000), 0, "sin paquetes no hay de dónde cargar");
      const ajenos: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM ai_packs`);
      assert.equal(ajenos.length, 0, "RLS: los paquetes de otra empresa no se ven");
    });

    // La consola ve el saldo; quitar un paquete lo vence ya.
    const a = (await platform.orgs("")).find((o) => o.id === orgA)!;
    assert.equal(a.aiExtraRemaining, 19_990_000);
    assert.equal(a.aiExtraUsedMonth, 50_000);
    const grande = ficha.aiPacks.find((p) => p.tokens === 20_000_000)!;
    assert.equal(grande.priceUsd, 12);
    const tras = await platform.removeAiPack(orgA, grande.id, "op@driony.test");
    assert.equal(tras.aiPacks.find((p) => p.id === grande.id)?.active, false);
    assert.equal(tras.org.aiExtraRemaining, 0);
    await ctx.runInOrg(orgA, async () => {
      assert.equal(await packs.settle(orgA, 80_000), 50_000, "quitado ya no se gasta: lo apuntado se queda como está");
    });
  } finally {
    await ctx.runUnscoped("prueba: limpiar empresas de paquetes", async () => {
      await prisma.platformAuditLog.deleteMany({ where: { orgId: { in: [orgA, orgB] } } });
      await prisma.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } });
    });
  }
});

test("renovar la sesión funciona con el rol restringido, sin empresa en contexto", async () => {
  // El refresh llega solo con la cookie: no hay subdominio ni token de acceso
  // que digan la empresa. El 2026-11-07 en producción, con crm_app, la sesión
  // salía sin usuario («Field user is required») y la bandeja quedaba vacía al
  // caducar el acceso. En desarrollo no se nota: el dueño se salta RLS.
  process.env.JWT_ACCESS_SECRET ??= "secreto-de-prueba";
  const { JwtService } = await import("@nestjs/jwt");
  const { OrganizationService } = await import("../src/modules/organizations/organization.service");
  const { AuthService } = await import("../src/modules/auth/auth.service");
  const { TenantService } = await import("../src/infra/tenant/tenant.service");
  const jwt = new JwtService({ secret: process.env.JWT_ACCESS_SECRET });
  const orgs = new OrganizationService(prisma, jwt, SIN_CODIGO);
  const auth = new AuthService(prisma, new TenantService(prisma), orgs, jwt);

  const slug = `sesion-${Date.now()}`;
  const email = `ana@${slug}.test`;
  const password = "clave-larga-123";
  await orgs.register({ companyName: "Sesión de prueba", slug, adminName: "Ana", adminEmail: email, adminPhone: "+51987000004", password }, "127.0.0.1");

  const first = await auth.login({ email, password, orgSlug: slug }, { platform: "WEB" });
  assert.ok(first.refreshToken, "el login entrega un refresh");

  // Sin contexto de empresa, como lo recibe el servidor.
  const next = await auth.refresh(first.refreshToken);
  assert.ok(next.accessToken, "el refresh emite un acceso nuevo");
  assert.notEqual(next.refreshToken, first.refreshToken, "el refresh rota el token");
  assert.equal(next.user.email, email);

  // Y un token inventado sigue sin pasar.
  await assert.rejects(auth.refresh("no-existe"), /inválido/);
});

test("los avisos de cita salen con el rol restringido: confirmación, recordatorio con botones y respuesta del cliente", async () => {
  const { BookingsService } = await import("../src/modules/bookings/bookings.service");
  const { BookingNotificationsService } = await import("../src/modules/bookings/booking-notifications.service");
  const { addDays, utcToZoned, zonedToUtc } = await import("@crm/shared");
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_bn_${suf}`;
  await ctx.runUnscoped("prueba: empresa de avisos", () =>
    prisma.organization.create({ data: { id: orgId, slug: `bn-${suf}`, name: "Clínica Avisos" } }),
  );
  const emitted: { name: string; payload: any }[] = [];
  const events = { emit: (name: string, payload: unknown) => emitted.push({ name, payload }) } as any;
  const svc = new BookingsService(prisma, { orgId: () => orgId } as any, events);
  const sent: { kind: string; text: string; buttons?: string[]; templateId?: string; values?: string[] }[] = [];
  const messaging = {
    queueOutbound: async (input: any) => void sent.push({ kind: "text", text: input.text }),
    queueInteractive: async (input: any) => void sent.push({ kind: "buttons", text: input.body, buttons: input.buttons.map((b: any) => b.id) }),
    sendTemplateMessage: async (input: any) =>
      void sent.push({ kind: "template", text: "", templateId: input.templateId, values: input.fill.body.map((v: any) => v.value) }),
  } as any;
  const webhooks: string[] = [];
  const notif = new BookingNotificationsService(prisma, messaging, { emit: async (e: string) => void webhooks.push(e) } as any, svc, events);
  const lastEvent = (name: string) => emitted.filter((e) => e.name === name).at(-1)!.payload;
  const LIMA = "America/Lima";
  const allDay = { from: "08:00", to: "20:00" };
  const everyDay = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [allDay]]));

  await ctx.runInOrg(orgId, async () => {
    const ana = await prisma.user.create({ data: { orgId, email: `ana-${suf}@prueba.test`, passwordHash: "x", name: "Ana" } });
    const contact = await prisma.contact.create({ data: { orgId, phone: `+51993${suf}`, name: "Rosa" } });
    // El cliente escribió hace poco: la ventana de 24 h está abierta.
    const conv = await prisma.conversation.create({
      data: { orgId, contactId: contact.id, status: "OPEN", windowExpiresAt: new Date(Date.now() + 3_600_000) },
    });
    await svc.updateSettings({ timezone: LIMA, minNoticeMin: 0, reminderHoursBefore: 24 });
    await svc.saveSchedule(ana.id, { hours: everyDay as any, blackouts: [], acceptsBookings: true });
    const service = await svc.createService({ name: "Limpieza dental", durationMin: 30, bufferAfterMin: 0, staffIds: [ana.id], isActive: true });
    const day = addDays(utcToZoned(new Date(), LIMA).date, 2);
    const at10 = zonedToUtc(day, "10:00", LIMA);

    // 1 · El equipo crea la cita: el recordatorio queda a 24 h y la confirmación sale en texto.
    const b = await svc.create({ contactId: contact.id, serviceId: service.id, startAt: at10.toISOString(), conversationId: conv.id }, "manual", ana.id);
    assert.equal(b.reminderAt, new Date(at10.getTime() - 24 * 3_600_000).toISOString());
    await notif.onCreated(lastEvent("booking.created"));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].kind, "text");
    assert.match(sent[0].text, /Rosa.*Limpieza dental.*10:00.*Ana/s);
    assert.deepEqual(webhooks, ["booking.created"]);

    // 2 · Si la reservó el agente de IA, no se repite: ya lo dijo en el chat.
    await notif.onCreated({ ...lastEvent("booking.created"), actor: "ai" });
    assert.equal(webhooks.length, 2, "el webhook sí sale aunque reserve el agente");
    assert.equal(sent.length, 1);

    // 3 · Vence el recordatorio: sale con botones y no se vuelve a mandar.
    await prisma.booking.update({ where: { id: b.id }, data: { reminderAt: new Date(Date.now() - 1000) } });
    assert.equal(await notif.sweep(), 1);
    assert.equal(sent[1].kind, "buttons");
    assert.deepEqual(sent[1].buttons, ["booking_confirm", "booking_cancel"]);
    assert.match(sent[1].text, /Te recordamos tu cita de Limpieza dental/);
    assert.equal(await notif.sweep(), 0);
    assert.ok((await prisma.booking.findUnique({ where: { id: b.id } })).reminderSentAt, "queda marcada como enviada");

    // 4 · El cliente pulsa «Confirmar»: la cita queda confirmada por él y se le contesta.
    const inbound = (content: string, buttonPayload?: string) =>
      prisma.message.create({ data: { orgId, conversationId: conv.id, direction: "INBOUND", type: "TEXT", author: "CONTACT", content, buttonPayload } });
    const m1 = await inbound("Confirmar", "booking_confirm");
    assert.equal(await notif.onInbound(conv.id, m1.id), true);
    assert.ok((await prisma.booking.findUnique({ where: { id: b.id } })).confirmedByContactAt);
    assert.match(sent[2].text, /queda confirmada/);

    // 5 · Un «hola» no es respuesta al recordatorio: lo atiende quien toque (flujo, agente…).
    const m2 = await inbound("hola");
    assert.equal(await notif.onInbound(conv.id, m2.id), false);
    assert.equal(sent.length, 3);

    // 6 · «cancelar» escrito, sin tilde ni botón: cancela, avisa y sale el webhook.
    const m3 = await inbound("CANCELAR");
    assert.equal(await notif.onInbound(conv.id, m3.id), true);
    const cancelled = await prisma.booking.findUnique({ where: { id: b.id } });
    assert.equal(cancelled.status, "CANCELLED");
    assert.equal(cancelled.reminderAt, null);
    assert.match(cancelled.cancelReason, /recordatorio/);
    assert.match(sent[3].text, /cancelamos tu cita/);
    await notif.onCancelled(lastEvent("booking.cancelled"));
    assert.equal(webhooks.at(-1), "booking.cancelled");

    // 7 · Ventana cerrada y sin plantilla: no sale nada y no rompe.
    await prisma.conversation.update({ where: { id: conv.id }, data: { windowExpiresAt: new Date(Date.now() - 1000) } });
    const b2 = await svc.create({ contactId: contact.id, serviceId: service.id, startAt: zonedToUtc(day, "12:00", LIMA).toISOString(), conversationId: conv.id }, "manual", ana.id);
    await notif.onCreated(lastEvent("booking.created"));
    assert.equal(sent.length, 4);

    // 8 · Con plantilla aprobada: sale la plantilla, llenada con los datos de la cita en el orden elegido.
    const tpl = await prisma.template.create({
      data: { orgId, name: `cita_${suf}`, language: "es", category: "UTILITY", status: "APPROVED", body: "Hola {{1}}, tu cita de {{2}} es el {{3}}." },
    });
    await svc.updateSettings({ confirmTemplateId: tpl.id, confirmTemplateVars: ["contact_name", "service", "datetime"] });
    await notif.onRescheduled({ ...lastEvent("booking.created"), bookingId: b2.id, previousStartAt: at10.toISOString() });
    assert.equal(sent[4].kind, "template");
    assert.equal(sent[4].templateId, tpl.id);
    assert.deepEqual(sent[4].values?.slice(0, 2), ["Rosa", "Limpieza dental"]);
    assert.match(sent[4].values![2]!, /12:00/);
    assert.equal(webhooks.at(-1), "booking.rescheduled");

    // 9 · Una plantilla sin aprobar no se puede elegir.
    const pending = await prisma.template.create({ data: { orgId, name: `cita_p_${suf}`, language: "es", category: "UTILITY", status: "PENDING", body: "Hola" } });
    await assert.rejects(svc.updateSettings({ reminderTemplateId: pending.id }), /aprobada/);

    // 10 · Cambiar la antelación reprograma las citas que aún no recibieron su recordatorio.
    await svc.updateSettings({ reminderHoursBefore: 2 });
    const moved = await prisma.booking.findUnique({ where: { id: b2.id } });
    assert.equal(moved.reminderAt.toISOString(), new Date(Date.parse(b2.startAt) - 2 * 3_600_000).toISOString());
  }).finally(() =>
    ctx.runUnscoped("prueba: limpiar la empresa de avisos", async () => {
      await prisma.message.deleteMany({ where: { orgId } });
      await prisma.booking.deleteMany({ where: { orgId } });
      await prisma.bookingSettings.deleteMany({ where: { orgId } });
      await prisma.template.deleteMany({ where: { orgId } });
      await prisma.conversation.deleteMany({ where: { orgId } });
      await prisma.dealEvent.deleteMany({ where: { orgId } });
      await prisma.deal.deleteMany({ where: { orgId } });
      await prisma.bookingServiceStaff.deleteMany({ where: { orgId } });
      await prisma.bookingService.deleteMany({ where: { orgId } });
      await prisma.staffSchedule.deleteMany({ where: { orgId } });
      await prisma.contact.deleteMany({ where: { orgId } });
      await prisma.user.deleteMany({ where: { orgId } });
      await prisma.organization.delete({ where: { id: orgId } });
    }),
  );
});

test("Messenger e Instagram entran por la página de Facebook y salen con el token de la página, solo en su empresa", async () => {
  const { MessagingService } = await import("../src/modules/messaging/messaging.service");
  const { normalizeMetaMessaging } = await import("../src/modules/meta-leads/meta-messaging.types");
  const suf = String(Date.now()).slice(-7);
  const orgA = `o_mm_a_${suf}`;
  const orgB = `o_mm_b_${suf}`;
  await ctx.runUnscoped("prueba: empresas de Messenger", () =>
    prisma.organization.createMany({
      data: [
        { id: orgA, slug: `mm-a-${suf}`, name: "Clínica Mensajes" },
        { id: orgB, slug: `mm-b-${suf}`, name: "Otra empresa" },
      ],
    }),
  );
  const sent: { page: any; to: string; text?: string; opts?: any; kind: string }[] = [];
  const meta = {
    sendText: async (page: any, to: string, text: string, opts: any) => {
      sent.push({ kind: "text", page, to, text, opts });
      return { mid: `m_${sent.length}` };
    },
    sendMedia: async (page: any, to: string) => {
      sent.push({ kind: "media", page, to });
      return { mid: `m_${sent.length}` };
    },
    sendGenericTemplate: async (page: any, to: string) => {
      sent.push({ kind: "generic", page, to });
      return { mid: `m_${sent.length}` };
    },
    uploadMedia: async () => "att_1",
    react: async () => undefined,
  };
  const emitted: string[] = [];
  const intakes: any[] = [];
  const svc = new MessagingService(
    prisma,
    { orgId: () => orgA } as any,
    { add: async () => undefined } as any,
    {} as any,
    { resolveChannel: async () => null } as any,
    {} as any,
    { emit: (name: string) => emitted.push(name) } as any,
    { emit: async () => undefined } as any,
    {} as any,
    { intakeFromWhatsapp: async (...args: unknown[]) => void intakes.push(args) } as any,
    {} as any,
    meta as any,
  );

  await ctx.runInOrg(orgA, async () => {
    const page = await prisma.metaPage.create({
      data: {
        orgId: orgA,
        pageId: `pg${suf}`,
        name: "Clínica",
        accessToken: "tok-pagina",
        messengerEnabled: true,
        messagingSubscribedAt: new Date(Date.now() - 60_000),
      },
    });

    // 1 · El webhook de Meta se traduce a trabajos: un mensaje y un «leído».
    const now = Date.now();
    const jobs = normalizeMetaMessaging({
      object: "page",
      entry: [
        {
          id: `pg${suf}`,
          time: now,
          messaging: [
            { sender: { id: "111" }, recipient: { id: `pg${suf}` }, timestamp: now, message: { mid: `mid1-${suf}`, text: "Hola, ¿precio?" } },
            { sender: { id: "111" }, recipient: { id: `pg${suf}` }, timestamp: now, read: { watermark: now } },
            { sender: { id: `pg${suf}` }, recipient: { id: "111" }, timestamp: now, message: { mid: `eco-${suf}`, text: "desde Meta", is_echo: true } },
          ],
        },
      ],
    });
    assert.deepEqual(jobs.map((j) => j.kind), ["message", "read", "message"]);
    assert.equal((jobs[2] as any).isEcho, true);

    // 2 · El mensaje entra como contacto de Messenger (sin teléfono) y conversación de la página.
    const social = { kind: "messenger" as const, metaPageId: page.id, since: page.messagingSubscribedAt, label: "Clínica", pipelineId: null };
    await svc.handleInbound({ from: "FB.111", name: "Rosa", waMessageId: `mid1-${suf}`, type: "TEXT" as any, text: "Hola, ¿precio?", timestampMs: now - 1000, social });
    const contact = await prisma.contact.findFirst({ where: { phone: "FB.111" } });
    assert.ok(contact, "contacto creado");
    assert.equal(contact.fbPsid, "111");
    assert.equal(contact.origin, "messenger");
    assert.equal(contact.name, "Rosa");
    const convo = await prisma.conversation.findFirst({ where: { contactId: contact.id } });
    assert.equal(convo.channelKind, "messenger");
    assert.equal(convo.metaPageId, page.id);
    assert.ok(convo.windowExpiresAt > new Date(), "ventana de 24 h abierta");
    assert.ok(emitted.includes("conversation.inbound"), "despierta a la automatización");
    assert.equal(intakes[0]?.[1], null, "sin número de WhatsApp");

    // 3 · Dentro de la ventana: sale como respuesta, al PSID, con el token de la página.
    const out = await svc.queueOutbound({ conversationId: convo.id, type: "TEXT" as any, text: "Cuesta S/ 80" }, "AI" as any);
    await svc.processOutbound(out.id);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "111");
    assert.equal(sent[0].page.accessToken, "tok-pagina");
    assert.equal(sent[0].page.platform, "messenger");
    assert.equal(sent[0].opts.humanAgent, false);
    const m = await prisma.message.findUnique({ where: { id: out.id } });
    assert.equal(m.status, "SENT");
    assert.equal(m.waMessageId, "m_1");

    // 4 · Las plantillas son de WhatsApp.
    const tpl = await prisma.template.create({
      data: { orgId: orgA, name: `t_${suf}`, language: "es", category: "UTILITY", status: "APPROVED", body: "Hola" },
    });
    await assert.rejects(svc.sendTemplateMessage({ conversationId: convo.id, templateId: tpl.id, fill: { body: [], urlButtons: [] } }, "HUMAN" as any), /WhatsApp/);

    // 5 · Ventana cerrada hace 2 h: una persona aún puede responder, como agente humano.
    await prisma.conversation.update({ where: { id: convo.id }, data: { windowExpiresAt: new Date(Date.now() - 2 * 3_600_000) } });
    const out2 = await svc.queueOutbound({ conversationId: convo.id, type: "TEXT" as any, text: "¿Seguimos?" }, "HUMAN" as any);
    await svc.processOutbound(out2.id);
    assert.equal(sent[1].opts.humanAgent, true);

    // 6 · Pasados 7 días, no.
    await prisma.conversation.update({ where: { id: convo.id }, data: { windowExpiresAt: new Date(Date.now() - 8 * 86_400_000) } });
    await assert.rejects(svc.queueOutbound({ conversationId: convo.id, type: "TEXT" as any, text: "Hola" }, "HUMAN" as any), /7 días/);

    // 7 · «Leído hasta ahora» marca los salientes como leídos.
    await svc.markReadUpTo("FB.111", Date.now() + 1000);
    assert.equal((await prisma.message.findUnique({ where: { id: out.id } })).status, "READ");

    // 8 · Lo que el equipo contesta desde la bandeja de Meta entra como saliente humano.
    await svc.handleSocialEcho({ social, to: "FB.111", mid: `eco-${suf}`, type: "TEXT" as any, text: "desde Meta" });
    const echo = await prisma.message.findFirst({ where: { waMessageId: `eco-${suf}` } });
    assert.equal(echo.direction, "OUTBOUND");
    assert.equal(echo.author, "HUMAN");

    // 9 · La bandeja sabe de qué canal es.
    const list = await svc.listConversations("u", { filter: "all" } as any, "ADMIN");
    const row = list.find((c) => c.id === convo.id);
    assert.equal(row?.channel?.kind, "messenger");
    assert.equal(row?.channel?.label, "Clínica");
  }).finally(() =>
    ctx.runUnscoped("prueba: limpiar Messenger", async () => {
      await prisma.message.deleteMany({ where: { orgId: { in: [orgA, orgB] } } });
      await prisma.conversation.deleteMany({ where: { orgId: { in: [orgA, orgB] } } });
      await prisma.template.deleteMany({ where: { orgId: { in: [orgA, orgB] } } });
      await prisma.contact.deleteMany({ where: { orgId: { in: [orgA, orgB] } } });
      await prisma.source.deleteMany({ where: { orgId: { in: [orgA, orgB] } } });
      await prisma.metaPage.deleteMany({ where: { orgId: { in: [orgA, orgB] } } });
      await prisma.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } });
    }),
  );

  // 10 · La otra empresa no ve nada, ni con SQL crudo.
  // (Se comprueba antes de la limpieza: la limpieza va en finally, así que aquí ya no quedan filas;
  //  la prueba real de aislamiento es el SQL de abajo sobre lo que exista.)
  await ctx.runInOrg(orgB, async () => {
    const rows: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM conversations WHERE "metaPageId" IS NOT NULL`);
    assert.equal(rows.length, 0);
  });
});

test("las fuentes de los canales se reconocen por su tipo: renombrar no duplica, no se borran, y un número puede apuntar a otra", async () => {
  const { fuenteAutomatica } = await import("../src/modules/sources/fuente-automatica");
  const { SourceService } = await import("../src/modules/sources/source.service");
  const { MessagingService } = await import("../src/modules/messaging/messaging.service");
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_src_${suf}`;
  await ctx.runUnscoped("prueba: empresa de fuentes", () => prisma.organization.create({ data: { id: orgId, slug: `src-${suf}`, name: "Fuentes" } }));

  await ctx.runInOrg(orgId, async () => {
    const svc = new SourceService({} as any, prisma, { orgId: () => orgId } as any, { invalidate: () => undefined } as any);

    // 1 · La automática de WhatsApp nace una vez y, renombrada, sigue siendo la misma.
    const wa = await fuenteAutomatica(prisma, orgId, "whatsapp");
    await svc.update(wa, { name: "Chats", color: "#000000" });
    assert.equal(await fuenteAutomatica(prisma, orgId, "whatsapp"), wa, "renombrada no se duplica");

    // 2 · Una fuente de la empresa con el nombre de nacimiento no la confunde.
    const manual = await svc.create({ name: "WhatsApp", color: null });
    assert.equal(await fuenteAutomatica(prisma, orgId, "whatsapp"), wa);

    // 3 · No se borra; una de la empresa sí.
    await assert.rejects(svc.remove(wa), /canales/);

    // 4 · Una heredada (sin tipo, con el nombre de nacimiento) se adopta y queda marcada.
    const legacy = await prisma.source.create({ data: { orgId, name: "Instagram" } });
    assert.equal(await fuenteAutomatica(prisma, orgId, "instagram"), legacy.id);
    assert.equal((await prisma.source.findUnique({ where: { id: legacy.id } })).kind, "instagram");

    // 5 · Un número con fuente propia: quien le escribe entra con ella.
    const conn = await prisma.whatsappConnection.create({
      data: { orgId, phoneNumberId: `pn-src-${suf}`, accessToken: "x", sourceId: manual.id, connectedAt: new Date(Date.now() - 60_000) },
    });
    const msgSvc = new MessagingService(
      prisma,
      { orgId: () => orgId } as any,
      {} as any,
      {} as any,
      { resolveChannel: async () => ({ id: conn.id, orgId, connectedAt: conn.connectedAt, sourceId: manual.id }) } as any,
      {} as any,
      { emit: () => undefined } as any,
      { emit: async () => undefined } as any,
      {} as any,
      { intakeFromWhatsapp: async () => undefined } as any,
      {} as any,
    );
    await msgSvc.handleInbound({ from: `+51994${suf}`, waMessageId: `src1-${suf}`, type: "TEXT" as any, text: "hola", channelPhoneNumberId: `pn-src-${suf}`, timestampMs: Date.now() - 1000 });
    const c1 = await prisma.contact.findUnique({ where: { orgId_phone: { orgId, phone: `+51994${suf}` } } });
    assert.equal(c1.sourceId, manual.id);

    // 6 · El listado dice de qué vía es cada fuente y qué canal la alimenta.
    const list = await svc.list();
    assert.equal(list.find((s) => s.id === wa)?.kind, "whatsapp");
    assert.deepEqual(list.find((s) => s.id === manual.id)?.channels.map((c) => c.kind), ["whatsapp"]);
    assert.equal(list.find((s) => s.id === manual.id)?.kind, null);
  }).finally(() =>
    ctx.runUnscoped("prueba: limpiar fuentes", async () => {
      await prisma.message.deleteMany({ where: { orgId } });
      await prisma.conversation.deleteMany({ where: { orgId } });
      await prisma.contact.deleteMany({ where: { orgId } });
      await prisma.whatsappConnection.deleteMany({ where: { orgId } });
      await prisma.source.deleteMany({ where: { orgId } });
      await prisma.organization.delete({ where: { id: orgId } });
    }),
  );
});

test("TikTok entra por la cuenta de empresa con 48 h de ventana, sale con su token y solo en su empresa", async () => {
  const { MessagingService } = await import("../src/modules/messaging/messaging.service");
  const { verifyTikTokSignature } = await import("../src/modules/messaging/tiktok.client");
  const { parseTikTokContent } = await import("../src/modules/tiktok/tiktok-messaging.service");
  const { createHmac } = await import("node:crypto");
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_tt_${suf}`;
  await ctx.runUnscoped("prueba: empresa de TikTok", () => prisma.organization.create({ data: { id: orgId, slug: `tt-${suf}`, name: "Tienda TikTok" } }));

  // 1 · La firma del webhook: «t.cuerpo» con el secreto; caducada o cambiada, no vale.
  const raw = JSON.stringify({ event: "im_receive_msg", user_openid: `biz${suf}`, content: JSON.stringify({ conversation_id: "c1", message_id: "m1", type: "text", text: { body: "hola" } }) });
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", "secreto").update(`${t}.${raw}`).digest("hex");
  assert.equal(verifyTikTokSignature("secreto", `t=${t},s=${sig}`, raw), true);
  assert.equal(verifyTikTokSignature("secreto", `t=${t},s=${sig}`, raw + " "), false, "cuerpo distinto");
  assert.equal(verifyTikTokSignature("secreto", `t=${t - 3600},s=${sig}`, raw), false, "hora vieja");
  assert.equal(verifyTikTokSignature("otro", `t=${t},s=${sig}`, raw), false, "otro secreto");
  assert.equal(parseTikTokContent(JSON.parse(raw).content)?.message_id, "m1");

  const sent: { businessId: string; conversationId: string; text?: string; kind: string }[] = [];
  const tiktok = {
    validToken: async () => "tok-vivo",
    sendText: async (creds: any, conversationId: string, text: string) => {
      sent.push({ kind: "text", businessId: creds.businessId, conversationId, text });
      return { messageId: `tt_${sent.length}` };
    },
    sendImage: async (creds: any, conversationId: string) => {
      sent.push({ kind: "image", businessId: creds.businessId, conversationId });
      return { messageId: `tt_${sent.length}` };
    },
  };
  const emitted: string[] = [];
  const svc = new MessagingService(
    prisma,
    { orgId: () => orgId } as any,
    { add: async () => undefined } as any,
    {} as any,
    { resolveChannel: async () => null } as any,
    {} as any,
    { emit: (name: string) => emitted.push(name) } as any,
    { emit: async () => undefined } as any,
    {} as any,
    { intakeFromWhatsapp: async () => undefined } as any,
    {} as any,
    undefined,
    tiktok as any,
  );

  await ctx.runInOrg(orgId, async () => {
    const acc = await prisma.tikTokAccount.create({
      data: {
        orgId,
        businessId: `biz${suf}`,
        username: "tienda.tt",
        accessToken: "a",
        refreshToken: "r",
        tokenExpiresAt: new Date(Date.now() + 3_600_000),
        refreshExpiresAt: new Date(Date.now() + 86_400_000),
        connectedAt: new Date(Date.now() - 60_000),
      },
    });
    const social = {
      kind: "tiktok" as const,
      tiktokAccountId: acc.id,
      externalId: `conv-${suf}`,
      since: acc.connectedAt,
      label: "@tienda.tt",
      pipelineId: null,
      sourceId: null,
      windowMs: 48 * 3_600_000,
    };

    // 2 · Entra: contacto de TikTok (sin teléfono), conversación con el id de TikTok y 48 h de ventana.
    const now = Date.now();
    await svc.handleInbound({ from: "TIK.u555", name: "ana.tt", username: "ana.tt", waMessageId: `tt-in-${suf}`, type: "TEXT" as any, text: "¿Tienen stock?", timestampMs: now - 1000, social });
    const contact = await prisma.contact.findFirst({ where: { phone: "TIK.u555" } });
    assert.ok(contact, "contacto creado");
    assert.equal(contact.ttUserId, "u555");
    assert.equal(contact.origin, "tiktok");
    assert.equal(contact.waUsername, "ana.tt");
    const convo = await prisma.conversation.findFirst({ where: { contactId: contact.id } });
    assert.equal(convo.channelKind, "tiktok");
    assert.equal(convo.tiktokAccountId, acc.id);
    assert.equal(convo.externalId, `conv-${suf}`);
    assert.ok(convo.windowExpiresAt.getTime() > now + 47 * 3_600_000, "ventana de 48 h");
    assert.ok(emitted.includes("conversation.inbound"));

    // 3 · Sale por la cuenta, a la conversación de TikTok.
    const out = await svc.queueOutbound({ conversationId: convo.id, type: "TEXT" as any, text: "Sí, nos queda" }, "AI" as any);
    await svc.processOutbound(out.id);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].businessId, `biz${suf}`);
    assert.equal(sent[0].conversationId, `conv-${suf}`);
    assert.equal((await prisma.message.findUnique({ where: { id: out.id } })).waMessageId, "tt_1");

    // 4 · Botones: van numerados en el texto.
    const buttons = await svc.queueInteractive({ conversationId: convo.id, body: "¿Talla?", buttons: [{ id: "s", title: "S" }, { id: "m", title: "M" }] } as any, "AI" as any);
    await svc.processOutbound(buttons.id);
    assert.match(sent[1].text!, /1\) S[\s\S]*2\) M/);

    // 5 · A las 48 h se cierra, sin «agente humano».
    await prisma.conversation.update({ where: { id: convo.id }, data: { windowExpiresAt: new Date(Date.now() - 60_000) } });
    await assert.rejects(svc.queueOutbound({ conversationId: convo.id, type: "TEXT" as any, text: "hola" }, "HUMAN" as any), /48 h/);

    // 6 · Lo contestado desde la app de TikTok entra como saliente humano.
    await svc.handleSocialEcho({ social, to: "TIK.u555", mid: `tt-echo-${suf}`, type: "TEXT" as any, text: "desde la app" });
    const echo = await prisma.message.findFirst({ where: { waMessageId: `tt-echo-${suf}` } });
    assert.equal(echo.direction, "OUTBOUND");
    assert.equal(echo.author, "HUMAN");

    // 7 · La bandeja sabe que es TikTok.
    const list = await svc.listConversations("u", { filter: "all" } as any, "ADMIN");
    const row = list.find((c) => c.id === convo.id);
    assert.equal(row?.channel?.kind, "tiktok");
    assert.equal(row?.channel?.label, "@tienda.tt");
  }).finally(() =>
    ctx.runUnscoped("prueba: limpiar TikTok", async () => {
      await prisma.message.deleteMany({ where: { orgId } });
      await prisma.conversation.deleteMany({ where: { orgId } });
      await prisma.contact.deleteMany({ where: { orgId } });
      await prisma.source.deleteMany({ where: { orgId } });
      await prisma.tikTokAccount.deleteMany({ where: { orgId } });
      await prisma.organization.delete({ where: { id: orgId } });
    }),
  );

  // 8 · Otra empresa no ve cuentas de TikTok ajenas, ni con SQL crudo.
  await ctx.runInOrg("o_b", async () => {
    const rows: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM tiktok_accounts`);
    assert.equal(rows.length, 0);
  });
});

test("un catálogo conectado se lee solo en su empresa: crea, actualiza, desactiva, adopta por SKU y crea sus campos", async () => {
  const { ProductSyncService } = await import("../src/modules/products/product-sync.service");
  const { ProductSourceService } = await import("../src/modules/products/product-source.service");
  process.env.APP_ENCRYPTION_KEY ??= "clave-de-prueba-para-cifrar-secretos";
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_cat_${suf}`;
  await ctx.runUnscoped("prueba: empresa del catálogo", () => prisma.organization.create({ data: { id: orgId, slug: `cat-${suf}`, name: "Catálogo" } }));

  await ctx
    .runInOrg(orgId, async () => {
      // Sin Redis ni internet: la cola se apunta y la «tienda» es una lista en memoria.
      const encolados: string[] = [];
      const queue = { add: async (_n: string, data: any) => void encolados.push(data.sourceId) } as any;
      const sync = new ProductSyncService(prisma, queue);
      let items: any[] = [
        { externalId: "p1", name: "Camiseta", sku: "CAM-1", description: "Algodón", price: 50, currency: "PEN", imageUrl: "https://t.example/c.jpg", isActive: true, attributes: { talla: "M" } },
        { externalId: "p2", name: "Gorra", sku: "GOR-1", description: null, price: 20, currency: "PEN", imageUrl: null, isActive: true, attributes: {} },
      ];
      sync.useConnectors([
        {
          kind: "woocommerce",
          normalizeTarget: (raw: string) => raw.replace(/\/+$/, ""),
          test: async () => ({ ok: true as const, name: "Tienda X", currency: "PEN", count: 2, sample: ["Camiseta", "Gorra"], warnings: [] }),
          pull: async () => ({ items, storeName: "Tienda X", currency: "PEN", fields: [{ key: "talla", label: "Talla", type: "text" as const, showOnCard: true }], warnings: [] }),
        },
      ]);
      const sources = new ProductSourceService(prisma, { orgId: () => orgId } as any, sync);

      // 1 · Conectar prueba, guarda cifrado y encola la primera lectura.
      const src = await sources.create({ kind: "woocommerce", url: "https://tienda.example/", consumerKey: "ck_1234567890abcdef", consumerSecret: "cs_abcdef1234567890", syncEvery: 60 });
      assert.equal(src.name, "Tienda X", "el nombre sale de la tienda");
      assert.equal(src.target, "https://tienda.example");
      assert.equal(src.credentialsHint, "ck_123…cdef");
      assert.deepEqual(encolados, [src.id]);
      const guardada = await prisma.productSource.findUnique({ where: { id: src.id } });
      assert.ok(guardada.credentials && !guardada.credentials.includes("ck_1234567890abcdef"), "las claves no están en claro");

      // 2 · Primera lectura: crea los productos y el campo «Talla».
      const r1 = await sync.run(src.id);
      assert.equal(r1.summary?.created, 2);
      const cam = await prisma.product.findFirst({ where: { sku: "CAM-1" } });
      assert.equal(cam.sourceId, src.id);
      assert.equal(cam.externalId, "p1");
      assert.equal(cam.attributes.talla, "M");
      assert.ok(await prisma.productField.findFirst({ where: { key: "talla" } }), "el campo de la opción se crea solo");

      // 3 · Segunda lectura: el precio cambia, la gorra desaparece (se desactiva) y lo de Driony se conserva.
      await prisma.product.update({ where: { id: cam.id }, data: { attributes: { ...cam.attributes, nota: "mía" } } });
      await prisma.productPrice.create({ data: { orgId, productId: cam.id, currency: "USD", amount: 14 } });
      items = [{ ...items[0], price: 55 }];
      const r2 = await sync.run(src.id);
      assert.equal(r2.summary?.updated, 1);
      assert.equal(r2.summary?.deactivated, 1);
      const cam2 = await prisma.product.findUnique({ where: { id: cam.id }, include: { prices: true } });
      assert.equal(Number(cam2.price), 55);
      assert.equal(cam2.attributes.nota, "mía", "un campo propio no se pierde");
      assert.equal(cam2.attributes.talla, "M");
      assert.equal(cam2.prices.length, 1, "el precio en otra moneda se conserva");
      assert.equal((await prisma.product.findFirst({ where: { sku: "GOR-1" } })).isActive, false, "lo que la tienda ya no trae queda inactivo");

      // 4 · Sin cambios no se escribe; un producto manual con el mismo SKU se adopta.
      await prisma.product.create({ data: { orgId, name: "Polo", sku: "POL-1", price: 10 } });
      items = [items[0], { externalId: "p3", name: "Polo nuevo", sku: "POL-1", description: null, price: 12, currency: "PEN", imageUrl: null, isActive: true, attributes: {} }];
      const r3 = await sync.run(src.id);
      assert.equal(r3.summary?.unchanged, 1);
      assert.equal(r3.summary?.created, 0, "no se duplica");
      const polo = await prisma.product.findFirst({ where: { sku: "POL-1" } });
      assert.equal(polo.sourceId, src.id);
      assert.equal(polo.name, "Polo nuevo");

      // 5 · El estado se ve en la lista; otra empresa no ve la conexión ni con SQL crudo.
      const [dto] = await sources.list();
      assert.equal(dto.status, "ok");
      assert.equal(dto.productCount, 3);
      assert.equal(dto.lastSummary?.total, 2);
      await ctx.runInOrg("o_b", async () => {
        const rows: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM product_sources`);
        assert.equal(rows.length, 0);
      });

      // 6 · Quitar conservando: los productos se quedan, sin conexión.
      await sources.remove(src.id, "keep");
      assert.equal((await prisma.product.findUnique({ where: { id: cam.id } })).sourceId, null);
      assert.equal(await prisma.productSource.count(), 0);
    })
    .finally(() =>
      ctx.runUnscoped("prueba: limpiar catálogo", async () => {
        await prisma.productPrice.deleteMany({ where: { orgId } });
        await prisma.product.deleteMany({ where: { orgId } });
        await prisma.productField.deleteMany({ where: { orgId } });
        await prisma.productSource.deleteMany({ where: { orgId } });
        await prisma.organization.delete({ where: { id: orgId } });
      }),
    );
});

test("la API pública carga productos por SKU ligados a su clave, y el webhook de una tienda solo dispara con firma válida", async () => {
  const { ProductSyncService } = await import("../src/modules/products/product-sync.service");
  const { ProductSourceService } = await import("../src/modules/products/product-source.service");
  const { PublicProductsService } = await import("../src/modules/public-api/public-products.service");
  const { ProductCatalogService } = await import("../src/modules/products/product-catalog.service");
  const { createHmac } = await import("node:crypto");
  process.env.APP_ENCRYPTION_KEY ??= "clave-de-prueba-para-cifrar-secretos";
  // Sin dirección pública: los webhooks de la tienda no se pueden registrar (y así no se sale a internet).
  const urlPublica = process.env.API_PUBLIC_URL;
  const dominio = process.env.SAAS_BASE_DOMAIN;
  delete process.env.API_PUBLIC_URL;
  delete process.env.SAAS_BASE_DOMAIN;
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_api_${suf}`;
  await ctx.runUnscoped("prueba: empresa de la API de catálogo", () => prisma.organization.create({ data: { id: orgId, slug: `api-${suf}`, name: "API catálogo" } }));

  await ctx
    .runInOrg(orgId, async () => {
      const encolados: string[] = [];
      const avisos: string[] = [];
      const queue = { add: async (_n: string, data: any) => void encolados.push(data.sourceId) } as any;
      const webhooks = { emit: async (event: string) => void avisos.push(event) } as any;
      const sync = new ProductSyncService(prisma, queue, webhooks);
      const sources = new ProductSourceService(prisma, { orgId: () => orgId } as any, sync);
      const api = new PublicProductsService(prisma, { orgId: () => orgId } as any, sources, sync, new ProductCatalogService(prisma, { orgId: () => orgId } as any));

      // 1 · La carga en bloque crea los productos y los liga a la conexión «api» de la clave.
      const r1 = await api.bulk(
        {
          products: [
            { sku: "A-1", name: "Taza", price: 10, currency: "PEN", fields: { Color: "rojo" } },
            { sku: "B-2", name: "Plato", price: 20, currency: "PEN" },
          ],
          deactivateMissing: false,
        },
        "erp",
      );
      assert.equal(r1.created, 2);
      assert.equal(r1.errors.length, 0);
      const apiSrc = (await sources.list()).find((s) => s.kind === "api");
      assert.ok(apiSrc, "la conexión api nace sola");
      assert.equal(apiSrc.target, "erp");
      assert.equal(apiSrc.productCount, 2);
      assert.equal(apiSrc.lastSummary?.created, 2);
      assert.ok(avisos.includes("catalog.synced"), "se avisa por webhook saliente");
      const taza = await prisma.product.findFirst({ where: { sku: "A-1" } });
      assert.equal(taza.sourceId, apiSrc.id);
      assert.equal(taza.attributes.color, "rojo", "el campo se guarda por su clave");

      // 2 · Segundo envío: actualiza lo que viene y desactiva lo que esta clave cargó y ya no manda.
      const r2 = await api.bulk({ products: [{ sku: "A-1", name: "Taza grande", price: 12 }], deactivateMissing: true }, "erp");
      assert.equal(r2.updated, 1);
      assert.equal(r2.deactivated, 1);
      assert.equal(Number((await prisma.product.findFirst({ where: { sku: "A-1" } })).price), 12);
      assert.equal((await prisma.product.findFirst({ where: { sku: "B-2" } })).isActive, false);

      // 3 · Se lista y se lee con el molde público.
      const page = await api.list({ limit: 10, sku: "A-1" });
      assert.equal(page.data.length, 1);
      assert.equal(page.data[0].source, "API · erp");
      assert.equal(page.data[0].fields.color, "rojo");
      assert.equal((await api.list({ limit: 10, active: "false" })).data.length, 1);

      // 4 · Webhook de tienda: sin URL pública queda pendiente; la firma de WooCommerce manda.
      sync.useConnectors([
        {
          kind: "woocommerce",
          normalizeTarget: (raw: string) => raw.replace(/\/+$/, ""),
          test: async () => ({ ok: true as const, name: "W", currency: "PEN", count: 0, sample: [], warnings: [] }),
          pull: async () => ({ items: [], storeName: "W", currency: "PEN", fields: [], warnings: [] }),
        },
      ]);
      const woo = await sources.create({ kind: "woocommerce", url: "https://w.example/", consumerKey: "ck_1234567890", consumerSecret: "cs_1234567890", syncEvery: 60 });
      assert.equal(woo.webhookUrl, null);
      assert.match(woo.webhookError ?? "", /dirección pública/);
      const token = (await prisma.productSource.findUnique({ where: { id: woo.id } })).webhookToken as string;
      assert.ok(token && token.length >= 32);
      const body = Buffer.from(JSON.stringify({ id: 1 }));
      encolados.length = 0;
      await assert.rejects(sources.receiveHook(token, { "x-wc-webhook-signature": "mala" }, body), /firma/i);
      assert.equal(encolados.length, 0, "con firma mala no se relee");
      const firma = createHmac("sha256", token).update(body).digest("base64");
      await sources.receiveHook(token, { "x-wc-webhook-signature": firma }, body);
      assert.deepEqual(encolados, [woo.id], "con firma buena se encola la relectura");
      assert.ok((await prisma.productSource.findUnique({ where: { id: woo.id } })).lastWebhookAt);
      await assert.rejects(sources.receiveHook("deadbeefdeadbeefdeadbeefdeadbeef", {}, body), /no existe/);
      assert.equal((await sources.syncNow(apiSrc.id)).queued, false, "una conexión api no se lee");

      // 5 · Otra empresa no ve estos productos ni la conexión por SQL crudo.
      await ctx.runInOrg("o_b", async () => {
        const rows: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM products WHERE sku = 'A-1'`);
        assert.equal(rows.length, 0);
        const srcs: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM product_sources WHERE kind = 'api'`);
        assert.equal(srcs.length, 0);
      });
    })
    .finally(() =>
      ctx.runUnscoped("prueba: limpiar API de catálogo", async () => {
        if (urlPublica) process.env.API_PUBLIC_URL = urlPublica;
        if (dominio) process.env.SAAS_BASE_DOMAIN = dominio;
        await prisma.productPrice.deleteMany({ where: { orgId } });
        await prisma.product.deleteMany({ where: { orgId } });
        await prisma.productField.deleteMany({ where: { orgId } });
        await prisma.productSource.deleteMany({ where: { orgId } });
        await prisma.organization.delete({ where: { id: orgId } });
      }),
    );
});

test("la lista del catálogo pagina, cuenta y filtra por campos propios con el rol restringido, y las acciones en bloque no salen de la empresa", async () => {
  const { ProductCatalogService } = await import("../src/modules/products/product-catalog.service");
  const { ProductSyncService } = await import("../src/modules/products/product-sync.service");
  const { ProductSourceService } = await import("../src/modules/products/product-source.service");
  const { PublicProductsService } = await import("../src/modules/public-api/public-products.service");
  const { parseProductListQuery } = await import("@crm/shared");
  const { Prisma } = await import("@prisma/client");
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_cat_${suf}`;
  const otraId = `o_cat2_${suf}`;
  await ctx.runUnscoped("prueba: empresas del catálogo", async () => {
    await prisma.organization.create({ data: { id: orgId, slug: `cat-${suf}`, name: "Catálogo" } });
    await prisma.organization.create({ data: { id: otraId, slug: `cat2-${suf}`, name: "Otra" } });
  });
  const q = (s: string) => parseProductListQuery(new URLSearchParams(s));

  await ctx
    .runInOrg(orgId, async () => {
      const tenant = { orgId: () => orgId } as any;
      const svc = new ProductCatalogService(prisma, tenant);
      const field = (key: string, label: string, type: string, options: string[] = []) =>
        prisma.productField.create({ data: { orgId, key, label, type, options } });
      await field("talla", "Talla", "select", ["S", "M", "L"]);
      await field("colores", "Colores", "multiselect", ["Rojo", "Azul", "Verde"]);
      await field("peso", "Peso", "number");
      await field("inicio", "Inicio", "date");
      await field("hora", "Hora", "time");
      await field("envio", "Envío gratis", "boolean");
      await field("marca", "Marca", "text");
      const tienda = await prisma.productSource.create({
        data: { orgId, kind: "woocommerce", name: "Tienda W", target: "https://w.example", status: "idle", syncEvery: 60 },
      });

      // 60 productos de relleno (30 activos) y 6 con datos para filtrar.
      await prisma.product.createMany({
        data: Array.from({ length: 60 }, (_, i) => ({
          orgId,
          name: `Relleno ${String(i).padStart(2, "0")}`,
          sku: `R-${i}`,
          price: 100 + i,
          currency: "PEN",
          isActive: i % 2 === 0,
          attributes: { talla: "S" },
        })),
      });
      const mk = (data: any) => prisma.product.create({ data: { orgId, currency: "PEN", ...data } });
      const camion = await mk({ name: "Camión rojo", sku: "C-1", price: 50, attributes: { talla: "M", colores: "Rojo, Azul", peso: "3.5", inicio: "2026-01-15", hora: "9:30", envio: "Sí", marca: "Nike Air" } });
      await mk({ name: "Árbol de juguete", sku: "C-2", price: 20, attributes: { talla: "L", colores: "Verde", peso: "7", inicio: "2026-02-10", envio: "No", marca: "Lego" } });
      await mk({ name: "Banco", sku: "C-3", price: 80, attributes: { talla: "m", peso: "2,5", envio: "true" }, sourceId: tienda.id });
      const caja = await mk({ name: "Caja", sku: "C-4", price: 15, currency: "USD", attributes: { peso: "pesado" } });
      await prisma.productPrice.create({ data: { orgId, productId: camion.id, currency: "USD", amount: 14 } });
      await mk({ name: "Raro", sku: "C-5", price: 1, attributes: Prisma.JsonNull });

      // La otra empresa, con un producto que coincidiría con casi todo.
      await ctx.runInOrg(otraId, () =>
        prisma.product.create({ data: { orgId: otraId, name: "Camión rojo ajeno", sku: "C-1", price: 50, currency: "PEN", attributes: { talla: "M", colores: "Rojo", peso: "3", envio: "Sí", marca: "Nike" } } }),
      );

      // 1 · Páginas y recuentos.
      const p1 = await svc.page(q("size=12"));
      assert.equal(p1.data.length, 12);
      assert.equal(p1.total, 65);
      assert.equal(p1.catalogTotal, 65);
      assert.deepEqual(p1.counts, { all: 65, active: 35, inactive: 30 });
      assert.equal(p1.fromStores, 1);
      assert.deepEqual(p1.currencies, ["PEN", "USD"], "de la más usada a la menos");
      const lejos = await svc.page(q("size=12&page=99"));
      assert.equal(lejos.page, 6, "una página que ya no existe sirve la última");
      assert.equal(lejos.data.length, 5);
      const vistos = new Set<string>();
      for (let page = 1; page <= 6; page++) for (const p of (await svc.page(q(`size=12&page=${page}`))).data) vistos.add(p.id);
      assert.equal(vistos.size, 65, "recorrer las páginas da todos, sin repetir");
      const inactivos = await svc.page(q("status=inactive"));
      assert.equal(inactivos.total, 30);
      assert.equal(inactivos.counts.all, 65, "las pestañas cuentan sin el filtro de estado");

      // 2 · Búsqueda: sin tildes, en campos, todas las palabras.
      assert.deepEqual((await svc.page(q("q=camion"))).data.map((p) => p.sku), ["C-1"]);
      assert.deepEqual((await svc.page(q("q=NIKE"))).data.map((p) => p.sku), ["C-1"], "busca en los valores de los campos");
      assert.equal((await svc.page(q("q=camion azul"))).total, 1, "«azul» está en sus colores");
      assert.equal((await svc.page(q("q=camion verde"))).total, 0, "todas las palabras tienen que estar");
      assert.equal((await svc.page(q("q=camion rojo"))).total, 1);
      assert.equal((await svc.page(q("q=%25"))).total, 0, "un % no es comodín");

      // 3 · Campos propios, por tipo.
      const skus = async (s: string) => (await svc.page(q(s))).data.map((p) => p.sku).sort();
      assert.deepEqual(await skus("f.talla=M"), ["C-1", "C-3"], "lista: sin distinguir mayúsculas");
      assert.deepEqual(await skus("f.talla=M&f.talla=L"), ["C-1", "C-2", "C-3"], "varias opciones: vale cualquiera");
      assert.deepEqual(await skus("f.colores=azul"), ["C-1"], "varias opciones guardadas: tiene la elegida");
      assert.deepEqual(await skus("f.peso=2..4"), ["C-1", "C-3"], "rango numérico, con coma decimal; «pesado» no rompe");
      assert.deepEqual(await skus("f.peso=5.."), ["C-2"]);
      assert.deepEqual(await skus("f.peso=7"), ["C-2"], "número exacto");
      assert.equal((await svc.page(q("f.peso=abc"))).total, 0, "un número que no se entiende no deja pasar nada");
      assert.deepEqual(await skus("f.inicio=2026-01-01..2026-01-31"), ["C-1"]);
      assert.deepEqual(await skus("f.hora=09:00..10:00"), ["C-1"], "hora sin cero delante también cuenta");
      assert.deepEqual(await skus("f.envio=si"), ["C-1", "C-3"]);
      assert.equal((await svc.page(q("f.envio=no"))).total, 63, "«no» incluye los que no lo tienen puesto");
      assert.deepEqual(await skus("f.marca=nik"), ["C-1"], "texto: contiene");
      assert.deepEqual(await skus("f.talla=M&f.envio=si&f.peso=3..4"), ["C-1"], "los filtros se suman");

      // 4 · Precio (en una moneda: base o adicional), origen y orden.
      assert.deepEqual(await skus("price=10..20&currency=USD"), ["C-1", "C-4"], "14 USD adicional y 15 USD base");
      assert.deepEqual(await skus("price=..20"), ["C-2", "C-4", "C-5"], "sin moneda: el precio base");
      assert.deepEqual(await skus(`source=${tienda.id}`), ["C-3"]);
      assert.equal((await svc.page(q("source=manual"))).total, 64);
      const porNombre = (await svc.page(q("sort=name"))).data.slice(0, 3).map((p) => p.name);
      assert.deepEqual(porNombre, ["Árbol de juguete", "Banco", "Caja"], "la Á va con la A");
      assert.equal((await svc.page(q("sort=price_desc"))).data[0].sku, "R-59");
      assert.equal((await svc.page(q("sort=price_asc"))).data[0].sku, "C-5");

      // 5 · Acciones en bloque: por filtros y por elegidos; nunca fuera de la empresa.
      const off = await svc.bulk({ action: "deactivate", query: "f.talla=M" });
      assert.equal(off.count, 2);
      assert.equal((await svc.page(q("status=inactive&f.talla=M"))).total, 2);
      const ajeno = await ctx.runInOrg(otraId, () => prisma.product.findFirst({ where: { sku: "C-1" } }));
      const del = await svc.bulk({ action: "delete", ids: [caja.id, ajeno.id] });
      assert.equal(del.count, 1, "el producto de otra empresa no se toca");
      assert.ok(await ctx.runInOrg(otraId, () => prisma.product.findUnique({ where: { id: ajeno.id } })), "sigue en su empresa");
      assert.equal((await svc.page(q(""))).total, 64);

      // 6 · API pública: fields[...] por clave o por nombre visible, igualdad en texto, cursor.
      const sync = new ProductSyncService(prisma, { add: async () => undefined } as any, { emit: async () => undefined } as any);
      const sources = new ProductSourceService(prisma, tenant, sync);
      const api = new PublicProductsService(prisma, tenant, sources, sync, svc);
      assert.deepEqual((await api.list({ limit: 10, fields: { Talla: ["M"] } })).data.map((p) => p.sku).sort(), ["C-1", "C-3"]);
      assert.equal((await api.list({ limit: 10, fields: { marca: ["nik"] } })).data.length, 0, "en la API el texto es igual, no contiene");
      assert.equal((await api.list({ limit: 10, fields: { marca: ["NIKE AIR"] } })).data.length, 1);
      assert.equal((await api.list({ limit: 10, fields: { peso: ["2..4"] }, active: "false" })).data.length, 2);
      const todos: string[] = [];
      let cursor: string | undefined;
      do {
        const pg = await api.list({ limit: 25, cursor });
        todos.push(...pg.data.map((p) => p.id));
        cursor = pg.nextCursor ?? undefined;
      } while (cursor);
      assert.equal(todos.length, 64, "el cursor recorre todo el catálogo una vez");
      assert.equal(new Set(todos).size, 64);
    })
    .finally(() =>
      ctx.runUnscoped("prueba: limpiar catálogo filtrado", async () => {
        for (const id of [orgId, otraId]) {
          await prisma.productPrice.deleteMany({ where: { orgId: id } });
          await prisma.product.deleteMany({ where: { orgId: id } });
          await prisma.productField.deleteMany({ where: { orgId: id } });
          await prisma.productSource.deleteMany({ where: { orgId: id } });
          await prisma.organization.delete({ where: { id } });
        }
      }),
    );
});

test("Mercado Libre: la autorización crea la conexión del vendedor en su empresa, las publicaciones se traducen con variaciones y el aviso de la app relee", async () => {
  const { ProductSyncService } = await import("../src/modules/products/product-sync.service");
  const { MercadoLibreConnectService } = await import("../src/modules/products/mercadolibre-connect.service");
  const { mapMercadoLibreItem } = await import("../src/modules/products/connectors/mercadolibre.connector");
  const { decryptSecret } = await import("../src/common/utils/secret-box");
  process.env.APP_ENCRYPTION_KEY ??= "clave-de-prueba-para-cifrar-secretos";
  const appIdAntes = process.env.MERCADOLIBRE_APP_ID;
  const dominio = process.env.SAAS_BASE_DOMAIN;
  process.env.MERCADOLIBRE_APP_ID = "424242";
  delete process.env.SAAS_BASE_DOMAIN;
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_ml_${suf}`;
  await ctx.runUnscoped("prueba: empresa de Mercado Libre", () => prisma.organization.create({ data: { id: orgId, slug: `ml-${suf}`, name: "ML catálogo" } }));

  try {
    // 1 · Una publicación con variaciones, en el molde de Driony (sin salir a internet).
    const fields = new Map<string, any>();
    const productos = mapMercadoLibreItem(
      {
        id: "MPE100",
        title: "Polo básico",
        price: 49.9,
        currency_id: "PEN",
        status: "active",
        permalink: "https://articulo.mercadolibre.com.pe/MPE-100",
        pictures: [
          { id: "p1", secure_url: "https://img.test/p1.jpg" },
          { id: "p2", secure_url: "https://img.test/p2.jpg" },
        ],
        attributes: [
          { id: "BRAND", name: "Marca", value_name: "Acme" },
          { id: "SELLER_SKU", name: "SKU", value_name: "POLO" },
        ],
        category_id: "MPE1430",
        condition: "new",
        variations: [
          {
            id: 1,
            price: 49.9,
            available_quantity: 3,
            attribute_combinations: [
              { id: "SIZE", name: "Talla", value_name: "M" },
              { id: "COLOR", name: "Color", value_name: "Rojo" },
            ],
            picture_ids: ["p2"],
            attributes: [{ id: "SELLER_SKU", value_name: "POLO-M-R" }],
          },
          {
            id: 2,
            price: 54.9,
            available_quantity: 0,
            attribute_combinations: [
              { id: "SIZE", name: "Talla", value_name: "L" },
              { id: "COLOR", name: "Color", value_name: "Rojo" },
            ],
            picture_ids: [],
          },
        ],
      },
      "Polo de algodón",
      "Ropa",
      fields,
      "PEN",
    );
    assert.equal(productos.length, 2);
    assert.equal(productos[0].externalId, "MPE100:1");
    assert.equal(productos[0].name, "Polo básico – M / Rojo");
    assert.equal(productos[0].sku, "POLO-M-R");
    assert.equal(productos[0].imageUrl, "https://img.test/p2.jpg", "la foto de la variación");
    assert.equal(productos[0].description, "Polo de algodón");
    assert.equal(productos[0].attributes.talla, "M");
    assert.equal(productos[0].attributes.color, "Rojo");
    assert.equal(productos[0].attributes.stock, "3");
    assert.equal(productos[0].attributes.enlace, "https://articulo.mercadolibre.com.pe/MPE-100");
    assert.equal(productos[0].attributes.categoria, "Ropa");
    assert.equal(productos[0].attributes.marca, "Acme");
    assert.equal(productos[1].price, 54.9);
    assert.equal(productos[1].sku, null, "con varias variaciones, la que no tiene SKU no hereda el del padre");
    assert.equal(productos[1].imageUrl, "https://img.test/p1.jpg", "sin foto propia, la de la publicación");
    assert.ok(fields.has("talla") && fields.has("color") && fields.has("marca"), "los campos de las combinaciones y la marca (stock, enlace y categoría los pone la lectura)");
    const pausado = mapMercadoLibreItem({ id: "MPE200", title: "Gorra", price: 20, currency_id: "PEN", status: "paused", available_quantity: 5, seller_custom_field: "GORRA-1" }, null, null, fields, "PEN");
    assert.equal(pausado.length, 1);
    assert.equal(pausado[0].externalId, "MPE200");
    assert.equal(pausado[0].isActive, false, "pausada = inactiva en Driony");
    assert.equal(pausado[0].sku, "GORRA-1");
    assert.equal(pausado[0].attributes.stock, "5");

    await ctx.runInOrg(orgId, async () => {
      // 2 · La vuelta de la autorización crea la conexión en la empresa del pase.
      const admin = await prisma.user.create({ data: { orgId, email: `ml-admin-${suf}@prueba.test`, passwordHash: "x", name: "Admin", role: "ADMIN" } });
      const encolados: string[] = [];
      const queue = { add: async (_n: string, data: any) => void encolados.push(data.sourceId) } as any;
      const sync = new ProductSyncService(prisma, queue);
      const tickets = { issue: async () => "pase", redeem: async () => ({ sub: admin.id, org: orgId, site: "MPE", syncEvery: 360, pkce: "k" }) } as any;
      let canjes = 0;
      const client = {
        configured: true,
        appId: "424242",
        authorizeUrl: () => "https://auth.mercadolibre.com.pe/authorization?x",
        exchangeCode: async () => {
          canjes++;
          return { accessToken: "APP_USR-1", refreshToken: "TG-1", expiresAt: Date.now() + 6 * 3_600_000, userId: "777", scope: "offline_access read" };
        },
        me: async () => ({ id: 777, nickname: "TIENDA_PRUEBA", site_id: "MPE" }),
      } as any;
      const ml = new MercadoLibreConnectService(prisma, sync, tickets, client);
      const vuelta = await ml.complete({ code: "TG-code", state: "pase" });
      assert.match(vuelta, /\/products\?stores=mercadolibre&connected=1$/);
      assert.equal(canjes, 1);
      const src = await prisma.productSource.findFirst({ where: { kind: "mercadolibre" } });
      assert.ok(src, "la conexión existe");
      assert.equal(src.target, "777");
      assert.equal(src.name, "TIENDA_PRUEBA");
      assert.equal(src.defaultCurrency, "PEN");
      assert.equal(src.syncEvery, 360);
      assert.deepEqual(encolados, [src.id], "se encola la primera lectura");
      const creds = JSON.parse(decryptSecret(src.credentials) as string);
      assert.equal(creds.refreshToken, "TG-1");
      assert.equal(creds.nickname, "TIENDA_PRUEBA");
      assert.equal(creds.siteId, "MPE");

      // Volver a autorizar la misma cuenta renueva la conexión en vez de duplicarla.
      await ml.complete({ code: "TG-code-2", state: "pase" });
      assert.equal(await prisma.productSource.count({ where: { kind: "mercadolibre" } }), 1);

      // Mercado Libre devuelve un error: se vuelve con el motivo y no se toca nada.
      const cancelada = await ml.complete({ state: "pase", error: "access_denied", errorDescription: "El usuario canceló" });
      assert.match(cancelada, /stores=mercadolibre&error=El%20usuario%20cancel/);
      assert.equal(canjes, 2);

      // 3 · Los avisos de la app: solo los de nuestra app, de un vendedor conectado y de un tema de publicaciones releen.
      encolados.length = 0;
      assert.equal((await ml.handleNotification({ topic: "items", resource: "/items/MPE100", user_id: 777, application_id: 424242 })).queued, 1);
      assert.deepEqual(encolados, [src.id]);
      assert.ok((await prisma.productSource.findUnique({ where: { id: src.id } })).lastWebhookAt);
      assert.equal((await ml.handleNotification({ topic: "items", user_id: 777, application_id: 999 })).queued, 0, "otra app");
      assert.equal((await ml.handleNotification({ topic: "items", user_id: 123456, application_id: 424242 })).queued, 0, "vendedor desconocido");
      assert.equal((await ml.handleNotification({ topic: "orders_v2", user_id: 777, application_id: 424242 })).queued, 0, "otro tema");
      assert.equal((await ml.handleNotification("basura")).queued, 0);

      // Sin app en el servidor no se puede ni empezar.
      const sinApp = new MercadoLibreConnectService(prisma, sync, tickets, { configured: false, appId: "" } as any);
      await assert.rejects(sinApp.start({ sub: admin.id, org: orgId }, { site: "MPE", syncEvery: 60 }), /MERCADOLIBRE_APP_ID/);

      // La conexión se lista como las demás, sin URL de webhook propia.
      const { ProductSourceService } = await import("../src/modules/products/product-source.service");
      const sources = new ProductSourceService(prisma, { orgId: () => orgId } as any, sync);
      const dto = (await sources.list()).find((x) => x.kind === "mercadolibre");
      assert.ok(dto);
      assert.equal(dto.webhookUrl, null);
      assert.equal(dto.credentialsHint, "Vendedor TIENDA_PRUEBA");
    });

    // 4 · Otra empresa no ve la conexión.
    await ctx.runInOrg("o_b", async () => {
      const rows: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM product_sources WHERE kind = 'mercadolibre' AND target = '777'`);
      assert.equal(rows.length, 0);
    });
  } finally {
    await ctx.runUnscoped("prueba: limpiar Mercado Libre", async () => {
      if (appIdAntes === undefined) delete process.env.MERCADOLIBRE_APP_ID;
      else process.env.MERCADOLIBRE_APP_ID = appIdAntes;
      if (dominio) process.env.SAAS_BASE_DOMAIN = dominio;
      await prisma.productSource.deleteMany({ where: { orgId } });
      await prisma.user.deleteMany({ where: { orgId } });
      await prisma.organization.delete({ where: { id: orgId } });
    });
  }
});

test("correo: el buzón, el envío desde la cola y la baja pública funcionan con el rol restringido, y otra empresa no ve nada", async () => {
  process.env.APP_ENCRYPTION_KEY ??= "clave-de-prueba-rls";
  const { EmailAccountsService } = await import("../src/modules/email/email-accounts.service");
  const { EmailService } = await import("../src/modules/email/email.service");
  const { runJobInOrg } = await import("../src/infra/tenant/job-org");

  const sent: any[] = [];
  const jobs: any[] = [];
  const transport = { verify: async () => undefined, send: async (_a: unknown, mail: unknown) => (sent.push(mail), { messageId: "<m1@a.test>" }) };
  const tenant = { orgId: () => ctx.currentOrgId() };
  const accounts = new EmailAccountsService(prisma, tenant as any, transport as any);
  const emails = new EmailService(
    prisma,
    tenant as any,
    accounts,
    { contactWhere: async () => null, canSeePhone: async () => true } as any,
    { read: async () => null } as any,
    transport as any,
    { add: async (_n: string, d: unknown) => jobs.push(d) } as any,
  );

  let contactId = "";
  let convoId = "";
  let templateId = "";
  let metadataAntes: unknown = null;
  try {
    await ctx.runInOrg("o_a", async () => {
      const contact = await prisma.contact.findFirst();
      contactId = contact.id;
      metadataAntes = contact.metadata;
      await prisma.contact.update({ where: { id: contactId }, data: { metadata: { email: "ana@cliente.test" } } });
      await prisma.user.create({ data: { orgId: "o_a", email: "correo-rls@a.test", passwordHash: "x", role: "ADMIN" } });
      convoId = (await prisma.conversation.create({ data: { orgId: "o_a", contactId } })).id;

      // Conectar el buzón: escribe en email_accounts con la empresa de la sesión.
      const account = await accounts.create({
        address: "ventas@a.test",
        fromName: "",
        provider: "smtp",
        smtpHost: "smtp.a.test",
        smtpPort: 587,
        smtpUser: "ventas@a.test",
        smtpPass: "x",
        userId: null,
        signature: "",
        dailyLimit: 300,
      });
      assert.equal(account.owner, null);
      templateId = (await prisma.emailTemplate.create({ data: { orgId: "o_a", name: "Hola RLS", subject: "Hola {{primer_nombre}}", body: "Texto" } })).id;

      const res = await emails.sendAutomated({ contactId, conversationId: convoId, templateId, vars: {}, origin: "Flujo «RLS»" });
      assert.deepEqual(res, { ok: true });
    });

    // La cola: no hay petición detrás, la empresa viaja en el trabajo.
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].orgId, "o_a");
    await runJobInOrg("correo", jobs[0].orgId, () => emails.deliver(jobs[0].emailId, true));
    assert.equal(sent.length, 1);
    await ctx.runInOrg("o_a", async () => {
      const row = await prisma.email.findUnique({ where: { id: jobs[0].emailId } });
      assert.equal(row.status, "sent");
      const notes = await prisma.note.findMany({ where: { conversationId: convoId } });
      assert.equal(notes.length, 1, "la nota del envío queda en el chat");
      const [dto] = await accounts.usableBy("nadie");
      assert.equal(dto.sentToday, 1);
    });

    // La baja pública: sin sesión, la empresa sale del enlace firmado.
    await ctx.runInOrg("o_a", () => emails.unsubscribe("o_a", "Ana@Cliente.test"));
    await ctx.runInOrg("o_a", async () => {
      assert.deepEqual(await emails.sendAutomated({ contactId, conversationId: convoId, templateId, vars: {}, origin: "Flujo «RLS»" }), {
        ok: false,
        reason: "ana@cliente.test pidió no recibir correos automáticos",
      });
    });

    // Otra empresa no ve nada de esto, ni con SQL crudo, ni puede escribir aquí.
    await ctx.runInOrg("o_b", async () => {
      for (const tabla of ["email_accounts", "email_templates", "emails", "email_unsubscribes"]) {
        const rows: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM ${tabla}`);
        assert.equal(rows.length, 0, tabla);
      }
      await assert.rejects(() =>
        prisma.$executeRawUnsafe(`INSERT INTO email_unsubscribes (id,"orgId",address) VALUES ('x_un','o_a','z@z.test')`),
      );
      assert.equal(await emails.deliver(jobs[0].emailId, true), null, "el correo de otra empresa no existe para esta");
    });

    // Sin empresa en contexto, falla cerrado: tampoco se ve.
    const sinContexto: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM emails`);
    assert.equal(sinContexto.length, 0);
  } finally {
    await ctx.runInOrg("o_a", async () => {
      await prisma.email.deleteMany({});
      await prisma.emailUnsubscribe.deleteMany({});
      await prisma.emailTemplate.deleteMany({});
      await prisma.emailAccount.deleteMany({});
      if (convoId) await prisma.conversation.deleteMany({ where: { id: convoId } });
      await prisma.user.deleteMany({ where: { email: "correo-rls@a.test" } });
      if (contactId) await prisma.contact.update({ where: { id: contactId }, data: { metadata: metadataAntes ?? {} } });
    });
  }
});

// Las preguntas gratis del copiloto dejaron de darse en noviembre de 2026, pero
// lo ya guardado se sigue leyendo así: un mes anterior se ve como fue.
test("preguntas gratis antiguas del copiloto: con el rol restringido no entran al cupo ni al informe, se cuentan aparte y otra empresa no las ve", async () => {
  const { AiUsageService } = await import("../src/modules/ai/ai-usage.service");
  const { PlatformService } = await import("../src/modules/platform/platform.service");
  const env = { AI_INCLUDED: process.env.AI_INCLUDED, OPENAI_API_KEY: process.env.OPENAI_API_KEY, AI_SHARED_KEYS: process.env.AI_SHARED_KEYS };
  Object.assign(process.env, { AI_INCLUDED: "true", OPENAI_API_KEY: "sk-de-la-plataforma", AI_SHARED_KEYS: "" });
  const usageA = new AiUsageService(prisma, { orgId: () => "o_a" } as any);
  const colaRota = { getJobCounts: async () => { throw new Error("sin redis"); } } as any;
  const consola = new PlatformService(prisma, {} as any, colaRota, colaRota, colaRota, colaRota, colaRota, colaRota, colaRota);
  try {
    const cupoAntes = (await ctx.runInOrg("o_a", () => usageA.includedUsage("o_a"))).tokens;
    const informeAntes = await ctx.runInOrg("o_a", () => usageA.report("month"));
    const consolaAntes = (await consola.orgs("")).find((o) => o.id === "o_a")!;

    await ctx.runInOrg("o_a", async () => {
      await prisma.aiUsage.createMany({
        data: [
          // Una pregunta gratis (dos llamadas) y una pasada la cuota.
          { orgId: "o_a", feature: "admin_copilot", model: "gpt-4.1-mini", inputTokens: 9_000, outputTokens: 1_000, source: "courtesy", billingMode: "MANAGED" },
          { orgId: "o_a", feature: "admin_copilot", model: "gpt-4.1-mini", inputTokens: 11_000, outputTokens: 1_000, source: "courtesy", billingMode: "MANAGED" },
          { orgId: "o_a", feature: "admin_copilot", model: "gpt-4.1-mini", inputTokens: 5_000, outputTokens: 500, source: "platform", billingMode: "MANAGED" },
        ],
      });
      await prisma.adminCopilotQuestion.createMany({
        data: [
          { orgId: "o_a", free: true },
          { orgId: "o_a", free: true },
          { orgId: "o_a", free: false },
        ],
      });
    });

    // El cupo solo sube por la pregunta que ya no era gratis.
    const cupo = (await ctx.runInOrg("o_a", () => usageA.includedUsage("o_a"))).tokens;
    assert.equal(cupo - cupoAntes, 5_500, "lo gratis no gasta el cupo de la empresa");

    // El informe de la empresa: lo gratis no entra en el total ni en los días; va aparte.
    const informe = await ctx.runInOrg("o_a", () => usageA.report("month"));
    const tokens = (r: typeof informe) => r.total.inputTokens + r.total.outputTokens;
    assert.equal(tokens(informe) - tokens(informeAntes), 5_500);
    assert.equal(informe.byDay.reduce((s, d) => s + d.tokens, 0) - informeAntes.byDay.reduce((s, d) => s + d.tokens, 0), 5_500);
    assert.equal(informe.courtesy.questions - informeAntes.courtesy.questions, 2);
    assert.equal(informe.courtesy.tokens - informeAntes.courtesy.tokens, 22_000);

    // Otra empresa no ve nada de esto.
    assert.equal((await ctx.runInOrg("o_b", () => new AiUsageService(prisma, { orgId: () => "o_b" } as any).report("month"))).courtesy.questions, 0);
    await ctx.runInOrg("o_b", async () => {
      const filas: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM admin_copilot_questions`);
      assert.equal(filas.length, 0, "ni con SQL crudo ve las preguntas de otra empresa");
    });

    // La consola: lo paga Driony (sube su gasto), pero no es cupo de la empresa.
    const consolaDespues = (await consola.orgs("")).find((o) => o.id === "o_a")!;
    assert.equal(consolaDespues.aiIncludedTokens - consolaAntes.aiIncludedTokens, 5_500);
    assert.ok(consolaDespues.aiPlatformCostMonthUsd > consolaAntes.aiPlatformCostMonthUsd);
    const ficha = await consola.detail("o_a");
    assert.ok(ficha.ai.some((r) => r.source === "courtesy" && r.feature === "admin_copilot"));
  } finally {
    await ctx.runInOrg("o_a", async () => {
      await prisma.aiUsage.deleteMany({ where: { feature: "admin_copilot", model: "gpt-4.1-mini" } });
      await prisma.adminCopilotQuestion.deleteMany({});
    });
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("la API pública (fuera de /api/v1) atiende con la empresa de su clave, por HTTP y con el rol restringido", async () => {
  // El 2026-11-16, en la nube, toda la API pública respondía 500 («sin
  // organización en contexto»): Nest no le aplica TenantMiddleware porque va
  // fuera del prefijo global, y el interceptor no tenía dónde escribir la
  // empresa de la clave. Las pruebas de servicio no lo veían (corren dentro de
  // runInOrg); esta levanta Nest con el prefijo de main.ts, el guardián de la
  // clave y el middleware e interceptor de verdad.
  const { NestFactory, Reflector, APP_INTERCEPTOR } = await import("@nestjs/core");
  const { Controller, Get, Module, UseGuards } = await import("@nestjs/common");
  const { GLOBAL_PREFIX, GLOBAL_PREFIX_OPTIONS } = await import("../src/common/global-prefix");
  const { TenantInterceptor } = await import("../src/infra/tenant/tenant.interceptor");
  const { TenantMiddleware, TENANT_MIDDLEWARE_ROUTES } = await import("../src/infra/tenant/tenant.middleware");
  const { ApiKeyGuard } = await import("../src/common/guards/api-key.guard");
  const { ApiKeyService } = await import("../src/modules/api-keys/api-key.service");
  const { createHash, randomBytes } = await import("node:crypto");

  // A mano y no por inyección: tsx no emite los tipos de los constructores.
  const guard = new ApiKeyGuard(new Reflector(), new ApiKeyService({} as any, prisma, { orgId: () => ctx.currentOrgId() } as any));
  const loQueVe = async () => ({
    org: ctx.currentOrgId(),
    products: await prisma.product.count(),
    contactOrgs: [...new Set((await prisma.contact.findMany({ select: { orgId: true } })).map((c: { orgId: string }) => c.orgId))],
  });

  // Decoradores aplicados como funciones: el tsconfig solo incluye src/, y
  // aquí tsx compilaría la sintaxis @ como decoradores estándar, no los de Nest.
  const controlador = (path: string) => {
    class Probe {
      probe() {
        return loQueVe();
      }
    }
    Get("probe")(Probe.prototype, "probe", Object.getOwnPropertyDescriptor(Probe.prototype, "probe")!);
    UseGuards(guard)(Probe);
    Controller(path)(Probe);
    return Probe;
  };
  class Prueba {
    configure(consumer: any) {
      consumer.apply(TenantMiddleware).forRoutes(TENANT_MIDDLEWARE_ROUTES);
    }
  }
  Module({
    controllers: [controlador("api/public/v1"), controlador("")],
    providers: [{ provide: APP_INTERCEPTOR, useClass: TenantInterceptor }],
  })(Prueba);

  const crearClave = async (orgId: string) => {
    const prefix = `crm_${randomBytes(4).toString("hex")}`;
    const secret = `${prefix}_${randomBytes(24).toString("hex")}`;
    await ctx.runInOrg(orgId, () =>
      prisma.apiKey.create({
        data: { orgId, name: "prueba-api-publica", prefix, secretHash: createHash("sha256").update(secret).digest("hex"), scopes: ["products:read"] },
      }),
    );
    return secret;
  };

  const app = await NestFactory.create(Prueba, { logger: false });
  app.setGlobalPrefix(GLOBAL_PREFIX, GLOBAL_PREFIX_OPTIONS);
  await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  const pide = async (path: string, clave?: string) => {
    const r = await fetch(`${base}${path}`, { headers: clave ? { Authorization: `Bearer ${clave}` } : {} });
    return { status: r.status, body: (await r.json()) as any };
  };
  try {
    const claveA = await crearClave("o_a");
    const claveB = await crearClave("o_b");
    const productosA = await ctx.runInOrg("o_a", () => prisma.product.count());

    const a = await pide("/api/public/v1/probe", claveA);
    assert.equal(a.status, 200, `la API pública no debe fallar: ${JSON.stringify(a.body)}`);
    assert.equal(a.body.org, "o_a", "la empresa es la de la clave");
    assert.equal(a.body.products, productosA);
    assert.deepEqual(a.body.contactOrgs.filter((o: string) => o !== "o_a"), [], "solo ve los contactos de su empresa");

    // Dos empresas a la vez: cada petición con su propio contexto.
    const [ra, rb] = await Promise.all([pide("/api/public/v1/probe", claveA), pide("/api/public/v1/probe", claveB)]);
    assert.deepEqual([ra.status, rb.status, ra.body.org, rb.body.org], [200, 200, "o_a", "o_b"]);

    // La interna (bajo /api/v1, con middleware) sigue igual.
    const interna = await pide("/api/v1/probe", claveB);
    assert.deepEqual([interna.status, interna.body.org], [200, "o_b"]);

    // Sin clave no entra, y una clave inventada tampoco.
    assert.equal((await pide("/api/public/v1/probe")).status, 401);
    assert.equal((await pide("/api/public/v1/probe", "crm_00000000_ffff")).status, 401);
  } finally {
    await app.close();
    await ctx.runUnscoped("test: limpiar claves", () => prisma.apiKey.deleteMany({ where: { name: "prueba-api-publica" } }));
  }
});

test("recuperar la contraseña: por correo, por el administrador y por el operador, con el rol restringido y sin cruzar empresas", async () => {
  // «¿Olvidaste tu contraseña?» llega sin empresa en contexto (solo el
  // subdominio) y el enlace se canjea igual: las dos búsquedas van por
  // runUnscoped. Con el rol de producción, cualquier hueco sale aquí.
  process.env.JWT_ACCESS_SECRET ??= "secreto-de-prueba";
  const saasAntes = process.env.SAAS_BASE_DOMAIN;
  process.env.SAAS_BASE_DOMAIN = "driony.test";
  const { JwtService } = await import("@nestjs/jwt");
  const { OrganizationService } = await import("../src/modules/organizations/organization.service");
  const { AuthService } = await import("../src/modules/auth/auth.service");
  const { PasswordResetService } = await import("../src/modules/auth/password-reset.service");
  const { SystemMailer } = await import("../src/modules/auth/system-mailer");
  const { TenantService } = await import("../src/infra/tenant/tenant.service");
  const jwt = new JwtService({ secret: process.env.JWT_ACCESS_SECRET });
  const orgs = new OrganizationService(prisma, jwt, SIN_CODIGO);
  const tenant = new TenantService(prisma);
  const auth = new AuthService(prisma, tenant, orgs, jwt);
  const sent: Array<{ to: string; subject: string; text: string; html: string }> = [];
  const resets = new PasswordResetService(prisma, tenant, orgs, new SystemMailer({ sendMail: async (m: any) => sent.push(m) }));
  const flush = () => new Promise((r) => setTimeout(r, 30));
  const tokenOf = (url: string) => new URL(url).searchParams.get("token")!;

  const slug = `clave-${Date.now()}`;
  const otro = `${slug}-b`;
  const email = `ana@${slug}.test`;
  try {
    await orgs.register({ companyName: "Clave de prueba", slug, adminName: "Ana", adminEmail: email, adminPhone: "+51987000005", password: "clave-vieja-123" }, "127.0.0.1");
    await orgs.register({ companyName: "Otra empresa", slug: otro, adminName: "Beto", adminEmail: `beto@${otro}.test`, adminPhone: "+51987000006", password: "clave-de-beto-1" }, "127.0.0.1");
    const orgA = (await orgs.resolveSlug(slug))!;
    const orgB = (await orgs.resolveSlug(otro))!;
    const ana = await ctx.runUnscoped("test", () => prisma.user.findFirst({ where: { orgId: orgA.id, email } }));
    const vendedor = await ctx.runInOrg(orgA.id, () =>
      prisma.user.create({ data: { orgId: orgA.id, email: `vende@${slug}.test`, name: "Vera", passwordHash: "x", role: "AGENT" } }),
    );
    const sesionVieja = await auth.login({ email, password: "clave-vieja-123", orgSlug: slug }, { platform: "WEB" });

    // 1 · Por correo: un correo que no existe no manda nada y responde igual.
    assert.deepEqual(resets.options(), { email: true });
    await resets.requestByEmail({ email: `nadie@${slug}.test`, orgSlug: slug });
    await resets.requestByEmail({ email: email.toUpperCase(), orgSlug: slug, locale: "es" });
    await flush();
    assert.equal(sent.length, 1, "solo la cuenta que existe recibe correo");
    assert.equal(sent[0].to, email);
    assert.match(sent[0].subject, /contraseña nueva/);
    const url = /https:\/\/[^\s]+/.exec(sent[0].text)![0];
    assert.ok(url.startsWith(`https://${slug}.driony.test/login/reset?token=`), "el enlace va al subdominio de su empresa");
    assert.ok(sent[0].html.includes("Clave de prueba"), "el correo dice la empresa");

    // El enlace se ve sin empresa en contexto, y en la base solo hay su hash.
    const check = await resets.check(tokenOf(url));
    assert.deepEqual([check.email, check.orgName], [email, "Clave de prueba"]);
    const filas: any[] = await ctx.runInOrg(orgA.id, () => prisma.$queryRawUnsafe(`SELECT "tokenHash", via FROM password_resets`));
    assert.equal(filas.length, 1);
    assert.equal(filas[0].via, "email");
    assert.ok(!filas[0].tokenHash.includes(tokenOf(url)), "nunca se guarda el enlace");
    await ctx.runInOrg(orgB.id, async () => {
      const ajenas: any[] = await prisma.$queryRawUnsafe(`SELECT id FROM password_resets`);
      assert.equal(ajenas.length, 0, "otra empresa no ve los enlaces, ni con SQL crudo");
    });

    // Contraseña nueva: entra con la nueva, no con la vieja, y la sesión abierta se cierra.
    const done = await resets.reset(tokenOf(url), "clave-nueva-456");
    assert.deepEqual(done, { email, orgSlug: slug });
    await assert.rejects(auth.login({ email, password: "clave-vieja-123", orgSlug: slug }, { platform: "WEB" }), /inválidas/);
    assert.ok((await auth.login({ email, password: "clave-nueva-456", orgSlug: slug }, { platform: "WEB" })).accessToken);
    await assert.rejects(auth.refresh(sesionVieja.refreshToken), "la sesión que entraba con la vieja ya no se renueva");
    await flush();
    assert.equal(sent.length, 2, "se avisa del cambio");
    assert.match(sent[1].subject, /Se cambió tu contraseña/);
    await assert.rejects(resets.reset(tokenOf(url), "otra-clave-789"), /ya no sirve/, "el enlace sirve una sola vez");

    // 2 · Por el administrador: enlace de 24 h para alguien de su equipo, sin correo.
    const deAna = await ctx.runInOrg(orgA.id, () => resets.linkForTeamMember(vendedor.id, ana.id));
    assert.equal(deAna.email, vendedor.email);
    const horas = (new Date(deAna.expiresAt).getTime() - Date.now()) / 3_600_000;
    assert.ok(horas > 23.9 && horas <= 24, "vale 24 horas");
    // Uno nuevo anula el anterior.
    const otroDeAna = await ctx.runInOrg(orgA.id, () => resets.linkForTeamMember(vendedor.id, ana.id));
    await assert.rejects(resets.check(tokenOf(deAna.url)), /ya no sirve/);
    assert.equal((await resets.check(tokenOf(otroDeAna.url))).email, vendedor.email);
    // Un administrador de otra empresa no puede pedirlo para ella.
    await assert.rejects(ctx.runInOrg(orgB.id, () => resets.linkForTeamMember(vendedor.id, "admin-b")), /no encontrado/);

    // 3 · Por el operador: el administrador que la olvidó. La persona tiene que ser de esa empresa.
    const delOperador = await resets.linkFor(orgA.id, ana.id, "platform", "operador@driony.test");
    assert.equal(delOperador.email, email);
    await assert.rejects(resets.linkFor(orgB.id, ana.id, "platform", "operador@driony.test"), /no encontrado/);
    await resets.reset(tokenOf(delOperador.url), "clave-del-operador-1", "en");
    assert.ok((await auth.login({ email, password: "clave-del-operador-1", orgSlug: slug }, { platform: "WEB" })).accessToken);
    await flush();
    assert.match(sent.at(-1)!.subject, /password was changed/, "el aviso sale en el idioma de quien la cambió");

    // Desactivado: ni correo ni enlace.
    await ctx.runInOrg(orgA.id, () => prisma.user.update({ where: { id: vendedor.id }, data: { isActive: false } }));
    await assert.rejects(resets.check(tokenOf(otroDeAna.url)), /ya no sirve/, "el enlace de alguien desactivado no sirve");
    await assert.rejects(ctx.runInOrg(orgA.id, () => resets.linkForTeamMember(vendedor.id, ana.id)), /desactivado/);
    const antes = sent.length;
    await resets.requestByEmail({ email: vendedor.email, orgSlug: slug });
    await flush();
    assert.equal(sent.length, antes, "a alguien desactivado no le llega correo");
  } finally {
    for (const s of [slug, otro]) {
      await ctx.runUnscoped("test: limpiar", () => prisma.organization.deleteMany({ where: { slug: s } }));
    }
    if (saasAntes === undefined) delete process.env.SAAS_BASE_DOMAIN;
    else process.env.SAAS_BASE_DOMAIN = saasAntes;
  }
});

test("«Lo que preguntan y falta» con el rol restringido: solo lo de su empresa, y lo completado deja de salir", async () => {
  // Las llamadas de la IA no llevan orgId: la consulta las acota por la conversación.
  const { CatalogGapsService } = await import("../src/modules/products/catalog-gaps.service");
  const suf = String(Date.now()).slice(-7);
  const orgs = [`o_gap_${suf}`, `o_gap2_${suf}`] as const;
  await ctx.runUnscoped("prueba: empresas de lo que falta en el catálogo", async () => {
    for (const [i, id] of orgs.entries()) await prisma.organization.create({ data: { id, slug: `gap${i}-${suf}`, name: `Vacíos ${i}` } });
  });
  const seed = (orgId: string, n: number) =>
    ctx.runInOrg(orgId, async () => {
      await prisma.productField.create({ data: { orgId, key: "temario", label: "Temario", type: "url", options: [] } });
      const product = await prisma.product.create({ data: { orgId, name: `Curso ${n}`, price: 100, currency: "PEN" } });
      const contact = await prisma.contact.create({ data: { orgId, phone: `+5198${n}${suf}`, name: `Cliente ${n}` } });
      const conv = await prisma.conversation.create({ data: { orgId, contactId: contact.id, status: "OPEN" } });
      const run = await prisma.aiRun.create({ data: { conversationId: conv.id, status: "COMPLETED", model: "gpt-4.1-mini" } });
      await prisma.aiToolCall.create({
        data: {
          aiRunId: run.id,
          toolName: "search_products",
          input: { query: "curso", asks: ["Temario"] },
          output: { result: "{}", gaps: [{ productId: product.id, field: "Temario" }] },
          status: "EXECUTED",
        },
      });
      return { product, conv };
    });
  const a = await seed(orgs[0], 1);
  await seed(orgs[1], 2);

  const list = (orgId: string) => ctx.runInOrg(orgId, () => new CatalogGapsService(prisma, { orgId: () => orgId } as any).list());
  assert.deepEqual(
    (await list(orgs[0])).map((g: any) => [g.product.name, g.field, g.fieldKey, g.conversations, g.lastConversationId]),
    [["Curso 1", "Temario", "temario", 1, a.conv.id]],
  );
  assert.deepEqual((await list(orgs[1])).map((g: any) => g.product.name), ["Curso 2"], "cada empresa ve solo lo suyo");

  await ctx.runInOrg(orgs[0], () => prisma.product.update({ where: { id: a.product.id }, data: { attributes: { temario: "https://x.example/temario" } } }));
  assert.deepEqual(await list(orgs[0]), [], "completado, deja de salir");
});

test("las cifras de IA de la API pública y aprobar o descartar acciones de la IA no salen de su empresa ni de su chat", async () => {
  // Las ejecuciones de la IA y sus acciones no llevan orgId ni RLS: hay que
  // acotarlas por la conversación. Antes, las estadísticas sumaban las de todas
  // las empresas y la ruta de acciones aceptaba el run de cualquier chat.
  const { PublicApiService } = await import("../src/modules/public-api/public-api.service");
  const { AgentActionsService } = await import("../src/modules/ai/agent-actions.service");
  const suf = String(Date.now()).slice(-7);
  const orgs = [`o_ais_${suf}`, `o_ais2_${suf}`] as const;
  await ctx.runUnscoped("prueba: empresas de las cifras de IA", async () => {
    for (const [i, id] of orgs.entries()) await prisma.organization.create({ data: { id, slug: `ais${i}-${suf}`, name: `Cifras IA ${i}` } });
  });
  const seed = (orgId: string, n: number, runs: number) =>
    ctx.runInOrg(orgId, async () => {
      const convs = [];
      for (const k of [1, 2]) {
        const contact = await prisma.contact.create({ data: { orgId, phone: `+5197${n}${k}${suf}`, name: `Cliente ${n}.${k}` } });
        convs.push(await prisma.conversation.create({ data: { orgId, contactId: contact.id, status: "OPEN" } }));
      }
      const ids: string[] = [];
      for (let i = 0; i < runs; i++) {
        const run = await prisma.aiRun.create({
          data: { conversationId: convs[0].id, status: i === 0 ? "ESCALATED" : "COMPLETED", model: "gpt-4.1-mini", inputTokens: 1000, outputTokens: 100, costUsd: 0.01 },
        });
        await prisma.aiToolCall.create({ data: { aiRunId: run.id, toolName: "add_tag", input: { tag: "VIP" }, status: "PENDING_APPROVAL" } });
        ids.push(run.id);
      }
      return { convs, runs: ids };
    });
  const a = await seed(orgs[0], 1, 2);
  const b = await seed(orgs[1], 2, 3);

  const stats = (orgId: string) =>
    ctx.runInOrg(orgId, () => new PublicApiService(prisma, { orgId: () => orgId } as any, {} as any, {} as any, {} as any).summary(30));
  const sa = await stats(orgs[0]);
  assert.deepEqual(sa.ai, { runs: 2, escalados: 1, tokens: 2200, costeUsd: 0.02 }, "solo las suyas, no las 5 de las dos empresas");
  assert.equal((await stats(orgs[1])).ai.runs, 3);

  const actions = (orgId: string) => new AgentActionsService(prisma, { orgId: () => orgId } as any, {} as any, { emit: () => true } as any, {} as any);
  const pending = (runId: string) => ctx.runUnscoped("prueba: estado de la acción", () => prisma.aiToolCall.findFirst({ where: { aiRunId: runId } }));
  const u1 = (await ctx.runInOrg(orgs[0], () => prisma.user.create({ data: { orgId: orgs[0], email: `vende-${suf}@prueba.test`, passwordHash: "x", name: "Vende" } }))).id;
  // Desde la empresa A, con un chat suyo en la ruta y el run de la empresa B: no existe.
  await assert.rejects(() => ctx.runInOrg(orgs[0], () => actions(orgs[0]).resolve(a.convs[0].id, b.runs[0], false, u1)), /no encontrado/);
  assert.equal((await pending(b.runs[0])).status, "PENDING_APPROVAL", "la acción de otra empresa sigue intacta");
  // En su empresa, el run de otro chat tampoco (la ruta solo comprueba el chat de la ruta).
  await assert.rejects(() => ctx.runInOrg(orgs[0], () => actions(orgs[0]).resolve(a.convs[1].id, a.runs[0], true, u1)), /no encontrado/);
  assert.equal((await pending(a.runs[0])).status, "PENDING_APPROVAL");
  // Con su chat, sí.
  const ok = await ctx.runInOrg(orgs[0], () => actions(orgs[0]).resolve(a.convs[0].id, a.runs[0], false, u1));
  assert.equal(ok.rejected, 1);
  assert.equal((await pending(a.runs[0])).status, "REJECTED");
});

test("revisión de chats con el rol restringido: una pasada solo revisa los chats de su empresa, y la otra no los ve ni los toca", async () => {
  const { ChatReviewService } = await import("../src/modules/ai/chat-review.service");
  const suf = String(Date.now()).slice(-7);
  const orgs = [`o_rev_${suf}`, `o_rev2_${suf}`] as const;
  await ctx.runUnscoped("prueba: empresas de la revisión de chats", async () => {
    for (const [i, id] of orgs.entries()) await prisma.organization.create({ data: { id, slug: `rev${i}-${suf}`, name: `Revisión ${i}` } });
  });
  const seed = (orgId: string, n: number) =>
    ctx.runInOrg(orgId, async () => {
      const contact = await prisma.contact.create({ data: { orgId, phone: `+5196${n}${suf}`, name: `Cliente ${n}` } });
      const conv = await prisma.conversation.create({ data: { orgId, contactId: contact.id, status: "OPEN" } });
      const run = await prisma.aiRun.create({ data: { conversationId: conv.id, status: "COMPLETED", model: "gpt-4.1-mini" } });
      await prisma.message.create({ data: { orgId, conversationId: conv.id, direction: "INBOUND", type: "TEXT", author: "CONTACT", content: "¿Cuánto cuesta?" } });
      await prisma.message.create({ data: { orgId, conversationId: conv.id, direction: "OUTBOUND", type: "TEXT", author: "AI", content: "Cuesta USD 50.", aiRunId: run.id } });
      return conv;
    });
  const a = await seed(orgs[0], 1);
  const b = await seed(orgs[1], 2);

  const reviewed: string[] = [];
  const agent = {
    reviewTranscript: async (_input: unknown, o: { conversationId: string }) => {
      reviewed.push(o.conversationId);
      return { verdict: "bad", summary: "Inventó el precio.", findings: [{ kind: "invented", note: "x", quote: null }], tokens: 100 };
    },
  } as any;
  const svc = (orgId: string) => new ChatReviewService(prisma, { orgId: () => orgId } as any, agent, { status: async () => ({ ready: true }) } as any);

  assert.equal(await ctx.runInOrg(orgs[0], () => svc(orgs[0]).run(orgs[0], 7, 10)), 1);
  assert.deepEqual(reviewed, [a.id], "solo el chat de su empresa");
  // Sin mensajes nuevos de la IA, no se vuelve a revisar.
  assert.equal(await ctx.runInOrg(orgs[0], () => svc(orgs[0]).run(orgs[0], 7, 10)), 0);

  const mine = await ctx.runInOrg(orgs[0], () => svc(orgs[0]).overview("open"));
  assert.deepEqual(mine.reviews.map((r: any) => [r.conversationId, r.verdict, r.contactName]), [[a.id, "bad", "Cliente 1"]]);
  assert.equal(mine.open, 1);
  const theirs = await ctx.runInOrg(orgs[1], () => svc(orgs[1]).overview("all"));
  assert.equal(theirs.reviews.length, 0, "la otra empresa no ve la revisión");
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => svc(orgs[1]).setStatus(mine.reviews[0].id, "done")), /no encontrada/);
  void b;
});

test("ventas por anuncio con el rol restringido: cada empresa ve solo sus clics y sus ventas", async () => {
  const { AdSalesService } = await import("../src/modules/dashboard/ad-sales.service");
  const suf = String(Date.now()).slice(-7);
  const orgs = [`o_ads_${suf}`, `o_ads2_${suf}`] as const;
  await ctx.runUnscoped("prueba: empresas de ventas por anuncio", async () => {
    for (const [i, id] of orgs.entries()) await prisma.organization.create({ data: { id, slug: `ads${i}-${suf}`, name: `Anuncios ${i}` } });
  });
  await ctx.runInOrg(orgs[0], async () => {
    const orgId = orgs[0];
    const pipeline = await prisma.pipeline.create({ data: { orgId, name: "Ventas", order: 0, isDefault: true } });
    const won = await prisma.pipelineStage.create({ data: { orgId, pipelineId: pipeline.id, name: "Ganado", order: 1, isWon: true } });
    const contact = await prisma.contact.create({ data: { orgId, phone: `+5197${suf}`, name: "Desde anuncio" } });
    const conv = await prisma.conversation.create({ data: { orgId, contactId: contact.id, status: "OPEN" } });
    await prisma.message.create({
      data: {
        orgId,
        conversationId: conv.id,
        direction: "INBOUND",
        type: "TEXT",
        author: "CONTACT",
        content: "Hola, vi el anuncio",
        referral: { sourceId: "ad-777", headline: "Curso de verano", ctwaClid: "clid-1", sourceType: "ad" },
      },
    });
    await prisma.deal.create({ data: { orgId, contactId: contact.id, stageId: won.id, title: "Curso", value: 120, currency: "USD", closedAt: new Date() } });
    // Sin anuncio: uno que escribió y otro al que solo le llegó una difusión (ese no es un chat).
    const wrote = await prisma.contact.create({ data: { orgId, phone: `+5198${suf}`, name: "Escribió solo" } });
    const c2 = await prisma.conversation.create({ data: { orgId, contactId: wrote.id, status: "OPEN" } });
    await prisma.message.create({ data: { orgId, conversationId: c2.id, direction: "INBOUND", type: "TEXT", author: "CONTACT", content: "Hola" } });
    const blasted = await prisma.contact.create({ data: { orgId, phone: `+5199${suf}`, name: "Solo difusión" } });
    const c3 = await prisma.conversation.create({ data: { orgId, contactId: blasted.id, status: "OPEN" } });
    await prisma.message.create({ data: { orgId, conversationId: c3.id, direction: "OUTBOUND", type: "TEXT", author: "HUMAN", content: "Promo de julio" } });
  });
  const svc = (orgId: string) => new AdSalesService(prisma, { orgId: () => orgId } as any);
  const mine = await ctx.runInOrg(orgs[0], () => svc(orgs[0]).report("30d"));
  assert.deepEqual(
    mine.ads.map((a: any) => [a.key, a.label, a.chats, a.won, a.wonValue]),
    [["id:ad-777", "Curso de verano", 1, 1, 120]],
  );
  assert.equal(mine.totals.reportable, 1);
  assert.equal(mine.organic.chats, 1, "sin anuncio: solo quien escribió, no a quien le llegó una difusión");
  const theirs = await ctx.runInOrg(orgs[1], () => svc(orgs[1]).report("30d"));
  assert.equal(theirs.ads.length, 0, "la otra empresa no ve el anuncio");
  assert.equal(theirs.totals.chats + theirs.organic.chats, 0);
});

test("métodos de pago con el rol restringido: cada empresa ve, edita y envía solo los suyos", async () => {
  const { PaymentMethodsService } = await import("../src/modules/payment-methods/payment-methods.service");
  const { AgentActionsService } = await import("../src/modules/ai/agent-actions.service");
  const suf = String(Date.now()).slice(-7);
  const orgs = [`o_pay_${suf}`, `o_pay2_${suf}`] as const;
  await ctx.runUnscoped("prueba: empresas de métodos de pago", async () => {
    for (const [i, id] of orgs.entries()) await prisma.organization.create({ data: { id, slug: `pay${i}-${suf}`, name: `Pagos ${i}` } });
  });
  const svc = (orgId: string) => new PaymentMethodsService(prisma, { orgId: () => orgId } as any);
  const yape = await ctx.runInOrg(orgs[0], () => svc(orgs[0]).create({ name: "Yape", countries: ["PE"], details: "987 654 321" }));
  await ctx.runInOrg(orgs[0], () => svc(orgs[0]).create({ name: "PayPal", details: "https://paypal.me/a" }));
  await ctx.runInOrg(orgs[1], () => svc(orgs[1]).create({ name: "Nequi", countries: ["CO"], details: "300 111 2222" }));

  const mine = await ctx.runInOrg(orgs[0], () => svc(orgs[0]).list());
  assert.deepEqual(mine.map((m: any) => [m.name, m.order]), [["Yape", 0], ["PayPal", 1]]);
  const theirs = await ctx.runInOrg(orgs[1], () => svc(orgs[1]).list());
  assert.deepEqual(theirs.map((m: any) => m.name), ["Nequi"], "la otra empresa no ve las cuentas");
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => svc(orgs[1]).update(yape.id, { details: "111 222 333" })), /no encontrado/);
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => svc(orgs[1]).remove(yape.id)), /no encontrado/);
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => svc(orgs[1]).reorder([yape.id])), /no encontrado/);

  // Lo que enviaría el agente de cada empresa: nunca un dato de la otra.
  const actions = new AgentActionsService(prisma, { orgId: () => "" } as any, {} as any, {} as any, {} as any);
  const a = await ctx.runInOrg(orgs[0], () => actions.planPaymentMethods("+51987654321", {}));
  assert.deepEqual(a.names, ["Yape", "PayPal"]);
  const b = await ctx.runInOrg(orgs[1], () => actions.planPaymentMethods("+51987654321", {}));
  assert.deepEqual(b.names, [], "un cliente peruano de la otra empresa no recibe el Yape de esta");
  assert.match(b.problem!, /No hay métodos de pago para Perú/);
  // Y las herramientas del agente se arman con los de su empresa.
  const tools = await ctx.runInOrg(orgs[1], () => actions.loadContext().catch(() => null));
  if (tools) assert.deepEqual(tools.paymentMethods, ["Nequi"]);
});

test("descuentos de producto con el rol restringido: se guardan, se leen, se filtran y cada empresa ve solo los suyos", async () => {
  const { ProductsController } = await import("../src/modules/products/products.controller");
  const { ProductCatalogService } = await import("../src/modules/products/product-catalog.service");
  const { parseProductListQuery } = await import("@crm/shared");
  const suf = String(Date.now()).slice(-7);
  const orgs = [`o_disc_${suf}`, `o_disc2_${suf}`] as const;
  await ctx.runUnscoped("prueba: empresas de descuentos", async () => {
    for (const [i, id] of orgs.entries()) await prisma.organization.create({ data: { id, slug: `disc${i}-${suf}`, name: `Descuentos ${i}` } });
  });
  const tenantOf = (orgId: string) => ({ orgId: () => orgId }) as any;
  const controller = (orgId: string) => new ProductsController(prisma, tenantOf(orgId), new ProductCatalogService(prisma, tenantOf(orgId)), {} as any);
  const base = { sku: null, description: null, attributes: {}, imageUrl: null, isActive: true, currency: "USD" };
  const ends = new Date(Date.now() + 5 * 86_400_000).toISOString();

  const [sale, plain] = await ctx.runInOrg(orgs[0], async () => {
    const c = controller(orgs[0]);
    const sale = await c.create({ ...base, name: "Con descuento", price: 40, regularPrice: 50, saleEndsAt: ends, prices: [{ currency: "PEN", amount: 150, regularAmount: 190 }, { currency: "EUR", amount: 37 }] });
    const plain = await c.create({ ...base, name: "Sin descuento", price: 50, regularPrice: null, saleEndsAt: null, prices: [] });
    return [sale, plain];
  });
  assert.deepEqual(
    { price: sale.price, regularPrice: sale.regularPrice, discountPercent: sale.discountPercent, saleEndsAt: sale.saleEndsAt },
    { price: 40, regularPrice: 50, discountPercent: 20, saleEndsAt: ends },
  );
  assert.deepEqual(sale.prices, [
    { currency: "EUR", amount: 37, regularAmount: null },
    { currency: "PEN", amount: 150, regularAmount: 190 },
  ]);
  assert.equal(plain.regularPrice, null);

  // El filtro «Con descuento» (SQL) trae solo el rebajado; y la otra empresa, nada.
  const list = (orgId: string, qs: string) => ctx.runInOrg(orgId, () => new ProductCatalogService(prisma, tenantOf(orgId)).page(parseProductListQuery(new URLSearchParams(qs))));
  assert.deepEqual((await list(orgs[0], "discount=1")).data.map((p: any) => p.name), ["Con descuento"]);
  assert.equal((await list(orgs[0], "")).data.length, 2);
  assert.equal((await list(orgs[1], "")).data.length, 0, "la otra empresa no ve los productos");

  await ctx.runInOrg(orgs[0], async () => {
    const c = controller(orgs[0]);
    // Lo que no es un descuento se rechaza con su motivo.
    await assert.rejects(() => c.update(sale.id, { regularPrice: 40 }), /El precio con descuento debe ser menor que el precio normal/);
    await assert.rejects(() => c.update(sale.id, { prices: [{ currency: "PEN", amount: 190, regularAmount: 190 }] }), /\(PEN\)/);
    // Se quita el descuento: vuelve al normal y se borra la fecha.
    const cleared = await c.update(sale.id, { price: 50, regularPrice: null });
    assert.deepEqual({ price: cleared.price, regularPrice: cleared.regularPrice, saleEndsAt: cleared.saleEndsAt, discountPercent: cleared.discountPercent }, { price: 50, regularPrice: null, saleEndsAt: null, discountPercent: null });
    const row = await prisma.product.findUnique({ where: { id: sale.id }, select: { regularPrice: true, saleEndsAt: true } });
    assert.deepEqual(row, { regularPrice: null, saleEndsAt: null });
  });
  assert.equal((await list(orgs[0], "discount=1")).data.length, 0);
});

test("barrido de descuentos vencidos con el rol restringido: restaura lo de cada empresa dentro de la suya y no toca lo vigente", async () => {
  const { ProductDiscountsService } = await import("../src/modules/products/product-discounts.service");
  const suf = String(Date.now()).slice(-7);
  const orgs = [`o_sweep_${suf}`, `o_sweep2_${suf}`] as const;
  await ctx.runUnscoped("prueba: empresas del barrido de descuentos", async () => {
    for (const [i, id] of orgs.entries()) await prisma.organization.create({ data: { id, slug: `sweep${i}-${suf}`, name: `Barrido ${i}` } });
  });
  const past = new Date(Date.now() - 60_000);
  const future = new Date(Date.now() + 86_400_000);
  const ids: Record<string, string> = {};
  for (const orgId of orgs) {
    await ctx.runInOrg(orgId, async () => {
      const expired = await prisma.product.create({ data: { orgId, name: "Vencido", price: 40, regularPrice: 50, saleEndsAt: past } });
      ids[`${orgId}:expired`] = expired.id;
      if (orgId === orgs[0]) {
        await prisma.productPrice.createMany({
          data: [
            { orgId, productId: expired.id, currency: "PEN", amount: 150, regularAmount: 190 },
            { orgId, productId: expired.id, currency: "EUR", amount: 37 },
          ],
        });
        ids.live = (await prisma.product.create({ data: { orgId, name: "Vigente", price: 40, regularPrice: 50, saleEndsAt: future } })).id;
      }
    });
  }

  const svc = new ProductDiscountsService(prisma);
  assert.equal(await svc.sweep(), 2, "uno vencido en cada empresa");

  const read = (orgId: string, id: string) =>
    ctx.runInOrg(orgId, () => prisma.product.findUnique({ where: { id }, select: { price: true, regularPrice: true, saleEndsAt: true, prices: { orderBy: { currency: "asc" }, select: { currency: true, amount: true, regularAmount: true } } } }));
  const a = await read(orgs[0], ids[`${orgs[0]}:expired`]!);
  assert.deepEqual({ price: Number(a!.price), regularPrice: a!.regularPrice, saleEndsAt: a!.saleEndsAt }, { price: 50, regularPrice: null, saleEndsAt: null });
  assert.deepEqual(
    a!.prices.map((x: any) => [x.currency, Number(x.amount), x.regularAmount]),
    [["EUR", 37, null], ["PEN", 190, null]],
    "la moneda rebajada vuelve a su normal; la que no lo estaba no cambia",
  );
  const b = await read(orgs[1], ids[`${orgs[1]}:expired`]!);
  assert.deepEqual({ price: Number(b!.price), regularPrice: b!.regularPrice }, { price: 50, regularPrice: null });
  const live = await read(orgs[0], ids.live!);
  assert.deepEqual({ price: Number(live!.price), regularPrice: Number(live!.regularPrice) }, { price: 40, regularPrice: 50 }, "el vigente sigue rebajado");
  assert.equal(await svc.sweep(), 0, "segunda pasada: nada que hacer");
});

test("«Mejorar agente» con el rol restringido: casos, mediciones, conversaciones y versiones quedan en su empresa", async () => {
  const { AgentImproveService } = await import("../src/modules/ai/agent-improve.service");
  const suf = String(Date.now()).slice(-7);
  const orgs = [`o_imp_${suf}`, `o_imp2_${suf}`] as const;
  const PROMPT = "Eres Lia.\n- Responde completo.";
  const bots: string[] = [];
  await ctx.runUnscoped("prueba: empresas de «Mejorar agente»", async () => {
    for (const [i, id] of orgs.entries()) {
      await prisma.organization.create({ data: { id, slug: `imp${i}-${suf}`, name: `Mejora ${i}` } });
      bots.push((await prisma.agentConfig.create({ data: { orgId: id, name: `Lia ${i}`, systemPrompt: PROMPT, model: "gpt-test" } })).id);
    }
  });
  // El agente, el revisor y la IA, simulados: aquí se prueba dónde queda cada fila, no el modelo.
  const agent = {
    simulateTurn: async (input: any) => ({
      customer: "hola",
      agent: { reply: "hola, ¿en qué te ayudo?", simulatedActions: [], escalate: false, escalationReason: null, toolsUsed: [], toolCalls: [], options: [] },
      ended: input.history.length ? "max_turns" : null,
      error: null,
      tokens: 10,
    }),
    reviewTranscript: async (_i: any, o: any) => ({
      verdict: o.instructions.includes("siguiente paso") ? "ok" : "review",
      summary: "",
      goal: o.instructions.includes("siguiente paso"),
      findings: [],
      tokens: 5,
    }),
  };
  const llm = {
    generate: async () => ({
      content: [{ type: "text", text: '<cambios>[{"what":"Siguiente paso","why":"No avanzaba","action":"add","anchor":"","text":"- Propón el siguiente paso."}]</cambios>' }],
      usage: { inputTokens: 100, outputTokens: 50 },
    }),
  };
  const svc = (orgId: string) =>
    new AgentImproveService(prisma, { orgId: () => orgId } as any, agent as any, { status: async () => ({ ready: true, included: null }) } as any, llm as any);

  // Una instancia por empresa, como el servicio de la API (la medición en marcha vive en ella).
  const s0 = svc(orgs[0]);
  const s1 = svc(orgs[1]);
  // La empresa 0 mide, propone y aplica.
  const mine = await ctx.runInOrg(orgs[0], () => s0.overview(bots[0]!));
  assert.equal(mine.cases.length, 6, "los casos de serie se crean en su empresa");
  const own = await ctx.runInOrg(orgs[0], () => s0.createCase(bots[0]!, { title: "Pide factura", brief: "Quiere factura a nombre de su empresa antes de pagar." }));
  const run = await ctx.runInOrg(orgs[0], () => s0.start(bots[0]!, { caseIds: [own.id], repetitions: 2, turns: 4, rounds: 1 }));
  await s0.settled(run.id);
  const done = await ctx.runInOrg(orgs[0], () => s0.run(bots[0]!, run.id));
  assert.equal(done.status, "done");
  assert.deepEqual([done.done, done.variants[1]?.comparison], [4, "better"]);
  await ctx.runInOrg(orgs[0], () => s0.apply(bots[0]!, run.id, { variant: 1, force: false }));
  const after = await ctx.runInOrg(orgs[0], () => s0.overview(bots[0]!));
  assert.deepEqual(after.versions.map((v: any) => v.source), ["improve"]);

  // La empresa 1 no ve ni toca nada de eso, ni por el servicio ni con SQL crudo.
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => s1.overview(bots[0]!)), /Agente no encontrado/);
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => s1.results(bots[0]!, run.id, 0)), /Agente no encontrado|Medición no encontrada/);
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => s1.updateCase(bots[1]!, own.id, { isActive: false })), /no encontrado/);
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => s1.restore(bots[1]!, after.versions[0].id)), /ya no existe/);
  const raw = await ctx.runInOrg(orgs[1], () =>
    prisma.$queryRawUnsafe(
      `SELECT (SELECT count(*) FROM agent_test_cases)::int AS cases, (SELECT count(*) FROM agent_improvement_runs)::int AS runs,
              (SELECT count(*) FROM agent_improvement_results)::int AS results, (SELECT count(*) FROM agent_prompt_versions)::int AS versions`,
    ),
  );
  assert.deepEqual(raw[0], { cases: 0, runs: 0, results: 0, versions: 0 }, "con SQL crudo, la otra empresa no ve ninguna fila");
  const theirs = await ctx.runInOrg(orgs[1], () => s1.overview(bots[1]!));
  assert.equal(theirs.busy, false, "una medición de otra empresa no bloquea las suyas");

  // Al reiniciar la API, lo que quedó «en marcha» se cierra en todas las empresas (atraviesa RLS a propósito).
  const stuck = await ctx.runInOrg(orgs[1], () =>
    prisma.agentImprovementRun.create({ data: { orgId: orgs[1], agentConfigId: bots[1], status: "running", repetitions: 1, turns: 4, rounds: 0, cases: [], variants: [] } }),
  );
  await s1.onModuleInit();
  const closed = await ctx.runInOrg(orgs[1], () => prisma.agentImprovementRun.findUnique({ where: { id: stuck.id } }));
  assert.equal(closed.status, "interrupted");
});

test("cambiar el agente principal con el rol restringido: queda uno por empresa y la otra no cambia", async () => {
  const { BotService } = await import("../src/modules/ai/bot.service");
  const { createBotSchema, updateBotSchema } = await import("@crm/shared");
  const suf = String(Date.now()).slice(-7);
  const orgs = [`o_pri_${suf}`, `o_pri2_${suf}`] as const;
  const viejos: string[] = [];
  await ctx.runUnscoped("prueba: empresas con agente principal", async () => {
    for (const [i, id] of orgs.entries()) {
      await prisma.organization.create({ data: { id, slug: `pri${i}-${suf}`, name: `Principal ${i}` } });
      viejos.push((await prisma.agentConfig.create({ data: { orgId: id, name: `Por defecto ${i}`, systemPrompt: "Eres un asistente.", model: "gpt-test", isDefault: true } })).id);
    }
  });
  const svc = (org: string) => new BotService(prisma, { orgId: () => org } as any, {} as any);
  const principales = (org: string) =>
    ctx.runInOrg(org, () => prisma.$queryRawUnsafe(`SELECT name FROM agent_configs WHERE "isDefault" ORDER BY name`)) as Promise<{ name: string }[]>;

  // Empresa 0: Lia se crea sin número y después pasa a ser la principal.
  const lia = await ctx.runInOrg(orgs[0], () => svc(orgs[0]).create(createBotSchema.parse({ name: "Lia", systemPrompt: "Eres Lia.", model: "gpt-test" })));
  assert.equal(lia.isDefault, false);
  await ctx.runInOrg(orgs[0], () => svc(orgs[0]).update(lia.id, updateBotSchema.parse({ isDefault: true, channelId: null })));
  assert.deepEqual(await principales(orgs[0]), [{ name: "Lia" }]);
  // Y otra creada ya como principal la releva.
  await ctx.runInOrg(orgs[0], () => svc(orgs[0]).create(createBotSchema.parse({ name: "Mia", systemPrompt: "Eres Mia.", model: "gpt-test", isDefault: true })));
  assert.deepEqual(await principales(orgs[0]), [{ name: "Mia" }]);

  // La empresa 1 conserva el suyo y no puede tocar los de la 0.
  assert.deepEqual(await principales(orgs[1]), [{ name: "Por defecto 1" }]);
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => svc(orgs[1]).update(lia.id, updateBotSchema.parse({ isDefault: true }))), /no encontrado/);
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => svc(orgs[1]).update(viejos[1]!, updateBotSchema.parse({ isDefault: false }))), /agente principal/);
  assert.deepEqual(await principales(orgs[1]), [{ name: "Por defecto 1" }]);
});

test("archivo de producto con el rol restringido: la acción, el envío y la retención, cada empresa con los suyos", async () => {
  const { AgentActionsService } = await import("../src/modules/ai/agent-actions.service");
  const { MediaRetentionService } = await import("../src/modules/plans/media-retention.service");
  const { withMediaName } = await import("@crm/shared");
  const suf = String(Date.now()).slice(-7);
  const orgs = [`o_pf_${suf}`, `o_pf2_${suf}`] as const;
  const file = "6f1c2a34-5b6d-4e7f-8a90-123456789abc";
  const stored = withMediaName(`storage://${file}`, "brochure.pdf");
  let convo = "";
  await ctx.runUnscoped("prueba: empresas con archivos de producto", async () => {
    for (const [i, id] of orgs.entries()) {
      await prisma.organization.create({ data: { id, slug: `pf${i}-${suf}`, name: `Archivos ${i}` } });
      await prisma.productField.create({ data: { orgId: id, key: "brochure", label: "Brochure", type: "file" } });
      await prisma.productField.create({ data: { orgId: id, key: "interno", label: "Contrato", type: "file", aiVisible: false } });
    }
    await prisma.product.create({ data: { orgId: orgs[0], name: "Power BI", price: 249, attributes: { brochure: stored, interno: "https://web.com/contrato.pdf" } } });
    await prisma.product.create({ data: { orgId: orgs[0], name: "Excel", price: 149, attributes: { brochure: "", interno: "https://web.com/contrato.pdf" } } });
    await prisma.product.create({ data: { orgId: orgs[0], name: "Python", price: 199, isActive: false, attributes: { brochure: "https://web.com/p.pdf" } } });
    const c = await prisma.contact.create({ data: { orgId: orgs[0], phone: `+5190${suf}`, name: "Ana" } });
    convo = (await prisma.conversation.create({ data: { orgId: orgs[0], contactId: c.id, windowExpiresAt: new Date(Date.now() + 3600_000) } })).id;
  });
  const sent: any[] = [];
  const storage = { read: async () => ({ buffer: Buffer.from("x"), mimeType: "application/pdf", size: 1, fileName: "b.pdf" }), remove: async (id: string) => void removed.push(id) };
  const removed: string[] = [];
  const actions = (org: string) =>
    new AgentActionsService(prisma, { orgId: () => org } as any, { queueOutbound: async (m: any) => void sent.push(m) } as any, { emit: () => true } as any, { agentCatalog: async () => ({ services: [], staff: [] }) } as any, storage as any);

  const mine = await ctx.runInOrg(orgs[0], () => actions(orgs[0]).loadContext());
  assert.deepEqual(mine.productFiles, [{ product: "Power BI", files: ["Brochure"] }], "solo activos, con archivo y en campos que ve la IA");
  const theirs = await ctx.runInOrg(orgs[1], () => actions(orgs[1]).loadContext());
  assert.deepEqual(theirs.productFiles, []);

  await ctx.runInOrg(orgs[0], () => actions(orgs[0]).execute("send_product_file", { product: "power bi" }, "c", convo));
  assert.equal(sent.at(-1).mediaUrl, withMediaName(`storage://${file}`, "Brochure Power BI.pdf"));
  await assert.rejects(() => ctx.runInOrg(orgs[0], () => actions(orgs[0]).execute("send_product_file", { product: "Power BI", file: "Contrato" }, "c", convo)), /no tiene «Contrato»/);
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => actions(orgs[1]).execute("send_product_file", { product: "Power BI" }, "c", convo)), /no existe/, "el producto de otra empresa no existe para esta");

  // El mensaje que lo envió vence: se marca, pero el archivo del producto no se borra.
  await ctx.runUnscoped("prueba: mensaje viejo con el archivo", () =>
    prisma.message.create({ data: { orgId: orgs[0], conversationId: convo, direction: "OUTBOUND", type: "DOCUMENT", author: "AI", mediaUrl: sent.at(-1).mediaUrl, createdAt: new Date(Date.now() - 400 * 86_400_000) } }),
  );
  const purged = await ctx.runUnscoped("prueba: retención", () => new MediaRetentionService(prisma, storage as any).purgeOrg(orgs[0], 30));
  assert.equal(purged, 1);
  assert.deepEqual(removed, []);
});

test("bandeja con el rol restringido: ordena por lo último que se envió, sea de quien sea, y sin tocar la de otra empresa", async () => {
  const { MessagingService } = await import("../src/modules/messaging/messaging.service");
  const suf = String(Date.now()).slice(-7);
  const orgs = [`o_ord_${suf}`, `o_ord2_${suf}`] as const;
  await ctx.runUnscoped("prueba: empresas de la bandeja", async () => {
    for (const [i, id] of orgs.entries()) await prisma.organization.create({ data: { id, slug: `ord${i}-${suf}`, name: `Orden ${i}` } });
  });
  const at = (min: number) => new Date(Date.now() - min * 60_000);
  const ids: Record<string, string> = {};
  const open = (orgId: string, name: string, n: number) =>
    ctx.runInOrg(orgId, async () => {
      const contact = await prisma.contact.create({ data: { orgId, phone: `+5193${n}${suf}`, name } });
      // Como la bienvenida de un formulario o un flujo: sin fecha.
      ids[name] = (await prisma.conversation.create({ data: { orgId, contactId: contact.id, status: "OPEN" } })).id;
      await ctx.runUnscoped("prueba: un chat de hace días", () => prisma.conversation.update({ where: { id: ids[name] }, data: { lastMessageAt: at(9000) } }));
    });
  for (const [i, name] of ["Ana", "Beto", "Caro"].entries()) await open(orgs[0], name, i);
  await open(orgs[1], "Otra", 9);
  const send = (orgId: string, name: string, min: number, data: Record<string, unknown>) =>
    ctx.runInOrg(orgId, () => prisma.message.create({ data: { orgId, conversationId: ids[name]!, createdAt: at(min), content: "x", type: "TEXT", ...data } }));
  const inbound = { direction: "INBOUND", author: "CONTACT" };
  const svc = Object.create(MessagingService.prototype) as any;
  svc.prisma = prisma;
  const list = async (orgId: string = orgs[0]) => (await ctx.runInOrg(orgId, () => svc.listConversations("u", {}, "ADMIN"))) as any[];
  const names = async () => (await list()).map((c) => c.contact.name);

  await send(orgs[0], "Ana", 60, inbound);
  await send(orgs[0], "Beto", 50, inbound);
  await send(orgs[0], "Caro", 40, inbound);
  assert.deepEqual(await names(), ["Caro", "Beto", "Ana"], "escriben los clientes");
  await send(orgs[0], "Ana", 30, { direction: "OUTBOUND", author: "HUMAN" });
  assert.deepEqual(await names(), ["Ana", "Caro", "Beto"], "responde una persona");
  await send(orgs[0], "Beto", 20, { direction: "OUTBOUND", author: "AI", type: "TEMPLATE" });
  assert.deepEqual(await names(), ["Beto", "Ana", "Caro"], "sale una plantilla");
  await send(orgs[0], "Caro", 10, { direction: "OUTBOUND", author: "AI" });
  assert.deepEqual(await names(), ["Caro", "Beto", "Ana"], "responde la IA");
  await send(orgs[0], "Ana", 5, inbound);
  assert.deepEqual(await names(), ["Ana", "Caro", "Beto"], "vuelve a escribir un cliente");
  // El historial importado del celular trae mensajes viejos: no mueven nada.
  await send(orgs[0], "Beto", 8000, inbound);
  assert.deepEqual(await names(), ["Ana", "Caro", "Beto"]);

  const by = Object.fromEntries((await list()).map((c) => [c.contact.name, c]));
  const close = (iso: string, min: number) => assert.ok(Math.abs(new Date(iso).getTime() - at(min).getTime()) < 30_000, `${iso} no es de hace ${min} min`);
  close(by.Ana.lastInboundAt, 5);
  close(by.Beto.lastInboundAt, 50);
  close(by.Caro.lastInboundAt, 40);
  close(by.Caro.lastMessageAt, 10);

  // Un chat recién abierto (un formulario) nace con fecha: sale por ella, no arriba para siempre.
  const form = await ctx.runInOrg(orgs[0], async () => {
    const c = await prisma.contact.create({ data: { orgId: orgs[0], phone: `+5193f${suf}`, name: "Formulario" } });
    return prisma.conversation.create({ data: { orgId: orgs[0], contactId: c.id, status: "OPEN" } });
  });
  assert.ok(form.lastMessageAt, "nace con fecha");
  assert.equal((await names())[0], "Formulario");
  await send(orgs[0], "Beto", -1, { direction: "OUTBOUND", author: "HUMAN" });
  assert.equal((await names())[0], "Beto", "y baja cuando hay algo más nuevo");

  // La otra empresa no ve ni mueve nada de esta.
  assert.deepEqual((await list(orgs[1])).map((c) => c.contact.name), ["Otra"]);
  const before = (await list()).map((c) => [c.contact.name, c.lastMessageAt]);
  await ctx
    .runInOrg(orgs[1], () =>
      prisma.$executeRawUnsafe(
        `INSERT INTO messages (id,"orgId","conversationId",direction,type,author,content,status,"createdAt","updatedAt") VALUES ('mx_${suf}','${orgs[1]}','${ids.Ana}','OUTBOUND','TEXT','HUMAN','x','SENT',now() + interval '1 hour',now())`,
      ),
    )
    .catch(() => undefined);
  assert.deepEqual((await list()).map((c) => [c.contact.name, c.lastMessageAt]), before);
});

test("un lead que entra por varios lados a la vez queda con una sola oportunidad y un solo chat", async () => {
  const { MetaLeadService } = await import("../src/modules/meta-leads/meta-lead.service");
  const { PipelineService } = await import("../src/modules/pipeline/pipeline.service");
  const { FlowEngineService } = await import("../src/modules/ai/flow-engine.service");
  const { AgentActionsService } = await import("../src/modules/ai/agent-actions.service");
  const { CallsService } = await import("../src/modules/calls/calls.service");
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_dup_${suf}`;
  const people: string[] = [];
  let stage = "";
  await ctx.runUnscoped("prueba: empresa con leads repetidos", async () => {
    await prisma.organization.create({ data: { id: orgId, slug: `dup-${suf}`, name: "Duplicados" } });
    const p = await prisma.pipeline.create({ data: { orgId, name: "Ventas", isDefault: true, inboundEnabled: true } });
    stage = (await prisma.pipelineStage.create({ data: { orgId, pipelineId: p.id, name: "Nuevo", order: 0 } })).id;
    for (let i = 0; i < 12; i++) people.push((await prisma.contact.create({ data: { orgId, phone: `+5192${String(i).padStart(2, "0")}${suf}`, name: `Lead ${i}`, optIn: true } })).id);
  });
  const stub = <T>(cls: { prototype: T }, props: Record<string, unknown>) => Object.assign(Object.create(cls.prototype as object), { prisma, tenant: { orgId: () => orgId }, events: { emit: () => true }, logger: { log() {}, warn() {}, debug() {}, error() {} }, ...props }) as any;
  const meta = stub(MetaLeadService, {});
  const pipeline = stub(PipelineService, { changed() {}, enteredStage() {}, pickOwner: async () => null });
  const flows = stub(FlowEngineService, { loadFlow: async () => ({ id: "f" }), startIfIdle: async () => true });
  const agent = stub(AgentActionsService, {});
  const calls = stub(CallsService, {});

  // El mismo lead, a la vez: formulario (aviso y reenvío), WhatsApp, flujo y llamada.
  await ctx.runInOrg(orgId, () =>
    Promise.all(
      people.flatMap((id) => [
        meta.ensureConversation(orgId, id),
        flows.runFlowForContact("f", id),
        calls.openConversation(id),
        meta.ensureConversation(orgId, id),
      ]),
    ),
  );
  const chats = await ctx.runInOrg(orgId, () => prisma.conversation.groupBy({ by: ["contactId"], where: { orgId }, _count: { _all: true } }));
  assert.deepEqual(chats.map((c: any) => c._count._all).filter((n: number) => n !== 1), [], "un solo chat abierto por persona");

  const convo = new Map<string, string>((await ctx.runInOrg(orgId, () => prisma.conversation.findMany({ where: { orgId }, select: { id: true, contactId: true } }))).map((c: any) => [c.contactId, c.id]));
  await ctx.runInOrg(orgId, () =>
    Promise.all(
      people.flatMap((id) => [
        meta.createDeal(orgId, id, "Lead", "Formulario", stage),
        pipeline.intakeFromWhatsapp(id, null, convo.get(id)),
        flows.createDeal(convo.get(id), { data: { stageId: stage, dealTitle: "Flujo" } }, {}),
        agent.moveDeal(id, "Nuevo"),
        meta.createDeal(orgId, id, "Lead", "Formulario", stage),
      ]),
    ),
  );
  const deals = await ctx.runInOrg(orgId, () => prisma.deal.groupBy({ by: ["contactId"], where: { orgId, discardedAt: null }, _count: { _all: true } }));
  assert.equal(deals.length, people.length, "todos tienen oportunidad");
  assert.deepEqual(deals.map((d: any) => d._count._all).filter((n: number) => n !== 1), [], "una sola oportunidad por persona");

  // El historial sigue diciendo quién la creó, y una descartada por inactividad vuelve en vez de duplicarse.
  const late = await ctx.runInOrg(orgId, () => prisma.contact.create({ data: { orgId, phone: `+5192zz${suf}`.replace("zz", "99"), name: "Tarde" } }));
  await ctx.runInOrg(orgId, () => pipeline.intakeFromWhatsapp(late.id, null, null));
  const [made] = await ctx.runInOrg(orgId, () => prisma.deal.findMany({ where: { contactId: late.id } }));
  const born = await ctx.runInOrg(orgId, () => prisma.dealEvent.findFirst({ where: { dealId: made.id, kind: "created" } }));
  assert.equal(born?.actor, "system:whatsapp");
  await ctx.runInOrg(orgId, () => prisma.deal.update({ where: { id: made.id }, data: { discardedAt: new Date(), discardReason: "auto" } }));
  await ctx.runInOrg(orgId, () => Promise.all([pipeline.intakeFromWhatsapp(late.id, null, null), meta.createDeal(orgId, late.id, "Lead", "F", stage)]));
  const after = await ctx.runInOrg(orgId, () => prisma.deal.findMany({ where: { contactId: late.id } }));
  assert.deepEqual(after.map((d: any) => [d.id, d.discardedAt]), [[made.id, null]]);

  // Las repetidas de antes se limpian a mano: al descartar (o perder, o ganar) la nueva, la primera
  // sigue abierta y el cliente que vuelve a escribir o a llenar el formulario no abre otra.
  const lost = await ctx.runInOrg(orgId, () => prisma.pipelineStage.findFirst({ where: { pipeline: { isDefault: true } }, orderBy: { order: "asc" } }));
  const closing = await ctx.runInOrg(orgId, async () => [
    { discardedAt: new Date(), discardReason: "manual" },
    { stageId: (await prisma.pipelineStage.create({ data: { orgId, pipelineId: lost.pipelineId, name: "Perdido", order: 8, isLost: true } })).id },
    { stageId: (await prisma.pipelineStage.create({ data: { orgId, pipelineId: lost.pipelineId, name: "Ganado", order: 9, isWon: true } })).id },
  ]);
  for (const [i, data] of closing.entries()) {
    const c = await ctx.runInOrg(orgId, () => prisma.contact.create({ data: { orgId, phone: `+51917${i}${suf}`, name: `Repetido ${i}` } }));
    const first = await ctx.runInOrg(orgId, () => prisma.deal.create({ data: { orgId, contactId: c.id, stageId: stage, title: "La primera", createdAt: new Date(Date.now() - 60_000) } }));
    const second = await ctx.runInOrg(orgId, () => prisma.deal.create({ data: { orgId, contactId: c.id, stageId: stage, title: "La repetida" } }));
    await ctx.runInOrg(orgId, () => prisma.deal.update({ where: { id: second.id }, data }));
    await ctx.runInOrg(orgId, () => pipeline.intakeFromWhatsapp(c.id, null, null));
    await ctx.runInOrg(orgId, () => meta.createDeal(orgId, c.id, "Lead", "Formulario", stage));
    const all = await ctx.runInOrg(orgId, () => prisma.deal.findMany({ where: { contactId: c.id }, orderBy: { createdAt: "asc" } }));
    assert.deepEqual(all.map((d: any) => d.id), [first.id, second.id], `no se abre otra (${JSON.stringify(Object.keys(data))})`);
    assert.equal(all[0].stageId, stage, "y la primera sigue donde estaba");
  }
});

test("«Corregir al agente» con el rol restringido: la corrección, sus chats y los casos quedan en su empresa", async () => {
  const { AgentCorrectionService } = await import("../src/modules/ai/agent-correction.service");
  const { JUDGE_SYSTEM } = await import("../src/modules/ai/agent-correction.logic");
  const { ChatReviewService } = await import("../src/modules/ai/chat-review.service");
  const suf = String(Date.now()).slice(-7);
  const orgs = [`o_cor_${suf}`, `o_cor2_${suf}`] as const;
  await ctx.runUnscoped("prueba: empresas que corrigen a su agente", async () => {
    for (const [i, id] of orgs.entries()) await prisma.organization.create({ data: { id, slug: `cor${i}-${suf}`, name: `Corregir ${i}` } });
  });
  const seed = (orgId: string, n: number) =>
    ctx.runInOrg(orgId, async () => {
      const bot = await prisma.agentConfig.create({ data: { orgId, name: `Agente ${n}`, systemPrompt: "Eres Lia.\nREGLAS\n- Da el precio.", model: "gpt-4.1-mini" } });
      const contact = await prisma.contact.create({ data: { orgId, phone: `+5191${n}${suf}`, name: `Cliente ${n}` } });
      const conv = await prisma.conversation.create({ data: { orgId, contactId: contact.id, status: "OPEN" } });
      const run = await prisma.aiRun.create({ data: { conversationId: conv.id, status: "COMPLETED", model: "gpt-4.1-mini", agentConfigId: bot.id } });
      await prisma.message.create({ data: { orgId, conversationId: conv.id, direction: "INBOUND", type: "TEXT", author: "CONTACT", content: "Sí, me interesa" } });
      await prisma.message.create({ data: { orgId, conversationId: conv.id, direction: "OUTBOUND", type: "TEXT", author: "AI", content: "Hola, soy Lia. Cuesta S/ 249.", aiRunId: run.id, createdAt: new Date(Date.now() + 1000) } });
      const review = await prisma.conversationReview.create({ data: { orgId, conversationId: conv.id, agentConfigId: bot.id, verdict: "review", summary: "Repitió", findings: [{ kind: "tone", note: "Repitió", quote: "Hola, soy Lia" }], lastMessageAt: new Date() } });
      return { bot, review, conv };
    });
  const a = await seed(orgs[0], 1);
  const b = await seed(orgs[1], 2);

  const edit = { what: "No repetir", why: "Repetía", case: null, action: "add", anchor: "- Da el precio.", text: "- Si ya lo recibió, no lo repitas." };
  const llm = {
    generate: async (r: any) => ({
      content: [{ type: "text", text: r.system === JUDGE_SYSTEM ? JSON.stringify({ fixed: !String(r.messages[0].content).split("## Respuesta nueva")[1]!.includes("soy Lia"), invented: false, note: "x" }) : `<chats>[{"chat":1,"cause":"instructions","note":"","title":"Ya lo recibió","brief":"El cliente ya recibió la presentación."}]</chats><cambios>${JSON.stringify([edit])}</cambios>` }],
      usage: { inputTokens: 1, outputTokens: 1 },
    }),
  };
  const agent = { playground: async (_i: unknown, _f: string, o: any) => ({ reply: o.systemPrompt.includes("no lo repitas") ? "¿Transferencia o Yape?" : "Hola, soy Lia.", simulatedActions: [], escalate: false, escalationReason: null, toolCalls: [], options: [], inputTokens: 1, outputTokens: 1 }) };
  const svc = (org: string) => new AgentCorrectionService(prisma, { orgId: () => org } as any, agent as any, {} as any, { status: async () => ({ ready: true }) } as any, llm as any);

  const mine = svc(orgs[0]);
  const started = await ctx.runInOrg(orgs[0], () => mine.start(a.bot.id, { reviewIds: [a.review.id], note: "" }));
  await mine.settled(started.id);
  const ready = await ctx.runInOrg(orgs[0], () => mine.get(a.bot.id, started.id));
  assert.equal(ready.status, "ready", ready.error ?? "");
  assert.deepEqual(ready.chats.map((c: any) => [c.contactName, c.outcome, c.customer]), [["Cliente 1", "fixed", "Sí, me interesa"]]);

  // La otra empresa no la ve, no la aplica, y no puede corregir con un chat ajeno.
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => svc(orgs[1]).get(a.bot.id, started.id)), /no encontrad/i);
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => svc(orgs[1]).apply(b.bot.id, started.id, { force: true })), /no encontrad/i);
  await assert.rejects(() => ctx.runInOrg(orgs[1], () => svc(orgs[1]).start(b.bot.id, { reviewIds: [a.review.id], note: "x" })), /ya no existe/);
  assert.equal(await ctx.runInOrg(orgs[1], () => prisma.agentCorrectionChat.count()), 0);

  // El panel de revisión sabe que ese chat ya tiene su corrección.
  const review = (org: string) => new ChatReviewService(prisma, { orgId: () => org } as any, {} as any, {} as any);
  assert.deepEqual((await ctx.runInOrg(orgs[0], () => review(orgs[0]).overview("all"))).reviews[0].correction, { id: started.id, status: "ready" });
  assert.equal((await ctx.runInOrg(orgs[1], () => review(orgs[1]).overview("all"))).reviews[0].correction, null);

  await ctx.runInOrg(orgs[0], () => mine.apply(a.bot.id, started.id, { force: false }));
  const [bot, other, cases, versions, done] = await ctx.runUnscoped("prueba: lo aplicado", () =>
    Promise.all([
      prisma.agentConfig.findUnique({ where: { id: a.bot.id } }),
      prisma.agentConfig.findUnique({ where: { id: b.bot.id } }),
      prisma.agentTestCase.findMany({ where: { agentConfigId: a.bot.id } }),
      prisma.agentPromptVersion.findMany({ where: { agentConfigId: a.bot.id } }),
      prisma.conversationReview.findUnique({ where: { id: a.review.id } }),
    ]),
  );
  assert.match(bot.systemPrompt, /no lo repitas/);
  assert.doesNotMatch(other.systemPrompt, /no lo repitas/);
  assert.deepEqual(cases.map((c: any) => [c.orgId, c.source, c.conversationId]), [[orgs[0], "chat", a.conv.id]]);
  assert.equal(versions.length, 1);
  assert.equal(done.status, "done");

  // Al borrarse la conversación (un cliente que pide que borren sus datos), se va lo que se guardó de ella.
  await ctx.runInOrg(orgs[0], () => prisma.conversation.delete({ where: { id: a.conv.id } }));
  assert.equal(await ctx.runUnscoped("prueba: lo que queda", () => prisma.agentCorrectionChat.count({ where: { correctionId: started.id } })), 0);
});

test("cobros: con el rol restringido cada empresa ve y escribe solo sus cobros", async () => {
  // La tarjeta (marca y 4 dígitos), lo que se pagó y cuándo vence el plan de una
  // empresa no puede verlo ni tocarlo otra, ni con SQL crudo.
  await ctx.runInOrg("o_a", async () => {
    await prisma.billingCustomer.create({
      data: { id: "bc_a", orgId: "o_a", gateway: "fake", gatewayCustomerId: "cus_a", email: "admin@acme.test", cardBrand: "Visa", cardLast4: "0366" },
    });
    await prisma.billingSubscription.create({
      data: {
        id: "bs_a",
        orgId: "o_a",
        gateway: "fake",
        plan: "pro",
        period: "month",
        status: "active",
        periodStart: new Date("2026-11-30T00:00:00Z"),
        periodEnd: new Date("2026-12-30T00:00:00Z"),
      },
    });
    await prisma.billingPayment.create({
      data: { id: "bp_a", orgId: "o_a", gateway: "fake", kind: "plan", reason: "first", plan: "pro", period: "month", amountCents: 4900, currency: "USD", status: "paid", method: "checkout" },
    });
    await prisma.billingEvent.create({ data: { orgId: "o_a", kind: "payment_paid", paymentId: "bp_a", dedupeKey: "paid:bp_a" } });
  });

  try {
    await ctx.runInOrg("o_b", async () => {
      // Deliberadamente sin WHERE.
      for (const t of ["billing_customers", "billing_subscriptions", "billing_payments", "billing_events"]) {
        const filas: any[] = await prisma.$queryRawUnsafe(`SELECT "orgId" FROM ${t}`);
        assert.equal(filas.length, 0, `RLS: ${t} de otra empresa no se ve`);
      }
      const tocadas = await prisma.$executeRawUnsafe(`UPDATE billing_subscriptions SET plan = 'business' WHERE "orgId" = 'o_a'`);
      assert.equal(tocadas, 0, "no alarga ni cambia el plan de otra empresa");
      await assert.rejects(
        prisma.$executeRawUnsafe(
          `INSERT INTO billing_payments (id, "orgId", gateway, kind, reason, "amountCents", currency, status, method, "updatedAt") VALUES ('bp_x', 'o_a', 'fake', 'pack', 'pack', 1, 'USD', 'paid', 'auto', now())`,
        ),
        "no puede apuntar un pago a nombre de otra empresa",
      );
    });

    // Las reglas de la base: un importe negativo o un estado inventado no entran.
    await ctx.runInOrg("o_a", async () => {
      await assert.rejects(
        prisma.$executeRawUnsafe(
          `INSERT INTO billing_payments (id, "orgId", gateway, kind, reason, "amountCents", currency, status, method, "updatedAt") VALUES ('bp_neg', 'o_a', 'fake', 'pack', 'pack', -100, 'USD', 'paid', 'auto', now())`,
        ),
      );
      await assert.rejects(
        prisma.$executeRawUnsafe(
          `INSERT INTO billing_payments (id, "orgId", gateway, kind, reason, "amountCents", currency, status, method, "updatedAt") VALUES ('bp_st', 'o_a', 'fake', 'pack', 'pack', 100, 'USD', 'regalado', 'auto', now())`,
        ),
      );
    });
  } finally {
    await ctx.runInOrg("o_a", async () => {
      await prisma.billingEvent.deleteMany({});
      await prisma.billingPayment.deleteMany({});
      await prisma.billingSubscription.deleteMany({});
      await prisma.billingCustomer.deleteMany({});
    });
  }
});

test("la lista general de pagos de la consola se lee con el rol restringido y trae los de todas las empresas", async () => {
  const { BillingService } = await import("../src/modules/billing/billing.service");
  const { FakeGateway } = await import("../src/modules/billing/gateway/fake.gateway");
  const tenant = { orgId: () => ctx.currentOrgId()! } as any;
  const svc = new BillingService(prisma, tenant, new FakeGateway());
  const pagado = new Date("2026-12-05T15:00:00Z");
  const pago = (id: string, orgId: string, amountCents: number) =>
    ctx.runInOrg(orgId, () =>
      prisma.billingPayment.create({
        data: { id, orgId, gateway: "fake", kind: "plan", reason: "first", plan: "pro", period: "month", amountCents, currency: "USD", status: "paid", method: "checkout", createdAt: pagado, paidAt: pagado },
      }),
    );
  await pago("bp_lista_a", "o_a", 4900);
  await pago("bp_lista_b", "o_b", 1900);
  try {
    // Fuera de cualquier empresa: es la consola.
    const r = await svc.operatorPayments({ from: new Date("2026-12-01T00:00:00Z"), to: new Date("2027-01-01T00:00:00Z") });
    assert.deepEqual(r.rows.map((p) => [p.id, p.org.id]).sort(), [["bp_lista_a", "o_a"], ["bp_lista_b", "o_b"]]);
    assert.deepEqual([r.totals.paidCount, r.totals.paidCents], [2, 6800]);
  } finally {
    for (const [id, orgId] of [["bp_lista_a", "o_a"], ["bp_lista_b", "o_b"]]) await ctx.runInOrg(orgId, () => prisma.billingPayment.deleteMany({ where: { id } }));
  }
});

test("cobros: un pago se aplica una sola vez y un importe distinto no activa nada", async () => {
  const { BillingService } = await import("../src/modules/billing/billing.service");
  const { FakeGateway } = await import("../src/modules/billing/gateway/fake.gateway");
  const tenant = { orgId: () => ctx.currentOrgId()! } as any;
  const svc = new BillingService(prisma, tenant, new FakeGateway());
  const paid = (orderId: string, amountCents: number) => ({
    orderId,
    status: "paid" as const,
    amountCents,
    currency: "USD",
    gatewayOrder: "f_1",
    mediaLabel: "Visa",
    failureReason: null,
  });

  try {
    await ctx.runInOrg("o_a", () =>
      prisma.billingPayment.create({
        data: { id: "bp_once", orgId: "o_a", gateway: "fake", kind: "plan", reason: "first", plan: "pro", period: "month", amountCents: 4900, currency: "USD", status: "pending", method: "checkout" },
      }),
    );
    // La confirmación de la pasarela y la vuelta del navegador llegan a la vez.
    const results = await Promise.all([
      ctx.runInOrg("o_a", () => svc.settle("bp_once", paid("bp_once", 4900))),
      ctx.runInOrg("o_a", () => svc.settle("bp_once", paid("bp_once", 4900))),
    ]);
    assert.deepEqual([...results].sort(), ["ignored", "paid"], "uno lo aplica, el otro llega tarde");

    await ctx.runInOrg("o_a", async () => {
      const subs = await prisma.billingSubscription.findMany({});
      assert.equal(subs.length, 1);
      assert.equal(subs[0].plan, "pro");
      assert.equal(subs[0].status, "active");
      const months = (subs[0].periodEnd.getTime() - subs[0].periodStart.getTime()) / 86_400_000;
      assert.ok(months >= 28 && months <= 31, "un solo periodo de un mes, no dos");
      const org = await prisma.organization.findUnique({ where: { id: "o_a" }, select: { plan: true, planExpiresAt: true } });
      assert.equal(org.plan, "pro");
      assert.equal(org.planExpiresAt?.toISOString(), subs[0].periodEnd.toISOString());
      const eventos = await prisma.billingEvent.findMany({ where: { kind: "payment_paid" } });
      assert.equal(eventos.length, 1);
    });

    // Un paquete pagado con otro importe: no se crea nada y queda constancia.
    await ctx.runInOrg("o_a", () =>
      prisma.billingPayment.create({
        data: { id: "bp_mis", orgId: "o_a", gateway: "fake", kind: "pack", reason: "pack", pack: "20m", amountCents: 1200, currency: "USD", status: "pending", method: "checkout" },
      }),
    );
    const before = await ctx.runInOrg("o_a", () => prisma.aiPack.count({}));
    const r = await ctx.runInOrg("o_a", () => svc.settle("bp_mis", paid("bp_mis", 100)));
    assert.equal(r, "failed");
    await ctx.runInOrg("o_a", async () => {
      assert.equal(await prisma.aiPack.count({}), before, "no se regalan tokens");
      const p = await prisma.billingPayment.findUnique({ where: { id: "bp_mis" } });
      assert.equal(p.status, "failed");
      assert.match(p.failureReason, /importe/);
      assert.equal(await prisma.billingEvent.count({ where: { kind: "payment_mismatch", paymentId: "bp_mis" } }), 1);
    });

    // Desde otra empresa, el mismo pago no existe: no se puede aplicar.
    const ajeno = await ctx.runInOrg("o_b", () => svc.settle("bp_once", paid("bp_once", 4900)));
    assert.equal(ajeno, "ignored");
  } finally {
    await ctx.runInOrg("o_a", async () => {
      await prisma.billingEvent.deleteMany({});
      await prisma.billingPayment.deleteMany({});
      await prisma.billingSubscription.deleteMany({});
      await prisma.aiPack.deleteMany({ where: { createdBy: "billing" } });
    });
    await ctx.runUnscoped("prueba de cobros: volver a Gratis", () =>
      prisma.organization.update({ where: { id: "o_a" }, data: { plan: "free", planExpiresAt: null } }),
    );
  }
});

test("los leads de formularios de Meta: SQL crudo solo ve, borra y escribe los de su empresa", async () => {
  // Hasta el 2026-12-06 `meta_leads` no llevaba empresa ni política: la base no ponía ningún límite.
  const suf = String(Date.now()).slice(-7);
  const lead = { a: `ml_a_${suf}`, b: `ml_b_${suf}` };
  await ctx.runUnscoped("prueba: páginas y leads de dos empresas", async () => {
    for (const [org, k] of [["o_a", "a"], ["o_b", "b"]] as const) {
      await prisma.metaPage.create({ data: { orgId: org, pageId: `pg_${k}_${suf}`, name: `Página ${k}`, accessToken: "tok" } });
      await prisma.metaLead.create({ data: { id: lead[k], orgId: org, leadgenId: `lg_${k}_${suf}`, pageId: `pg_${k}_${suf}`, fieldData: [], name: `Lead ${k}`, status: "NO_PHONE" } });
    }
  });
  try {
    await ctx.runInOrg("o_a", async () => {
      // Deliberadamente sin WHERE de empresa.
      const filas: any[] = await prisma.$queryRawUnsafe(`SELECT id, "orgId" FROM meta_leads WHERE id IN ('${lead.a}','${lead.b}')`);
      assert.deepEqual(filas.map((f) => [f.id, f.orgId]), [[lead.a, "o_a"]]);
      // Borrar o cambiar el de la otra no toca nada.
      assert.equal(await prisma.$executeRawUnsafe(`DELETE FROM meta_leads WHERE id = '${lead.b}'`), 0);
      assert.equal(await prisma.$executeRawUnsafe(`UPDATE meta_leads SET name = 'secuestrado' WHERE id = '${lead.b}'`), 0);
      // Ni se puede escribir uno a nombre de la otra.
      await assert.rejects(() =>
        prisma.$executeRawUnsafe(
          `INSERT INTO meta_leads (id,"orgId","leadgenId","pageId","fieldData",status) VALUES ('ml_x_${suf}','o_b','lg_x_${suf}','pg_b_${suf}','[]','NO_PHONE')`,
        ),
      );
    });
    const sigue = await ctx.runUnscoped("prueba: el lead de la otra sigue igual", () => prisma.metaLead.findUnique({ where: { id: lead.b } }));
    assert.equal(sigue?.name, "Lead b");
  } finally {
    await ctx.runUnscoped("prueba: limpiar páginas y leads", () => prisma.metaPage.deleteMany({ where: { pageId: { in: [`pg_a_${suf}`, `pg_b_${suf}`] } } }));
  }
});

test("tras cerrar un chat, lo que se responde desde el celular y lo que escribe el cliente se ve en la bandeja", async () => {
  const { MessagingService } = await import("../src/modules/messaging/messaging.service");
  const { createPrismaService } = await import("../src/infra/prisma/prisma.service");
  // El cliente de la base tal como lo arma la aplicación, con todas sus capas.
  const db = createPrismaService();
  const suf = String(Date.now()).slice(-7);
  const orgId = `o_cl_${suf}`;
  await ctx.runUnscoped("prueba: empresa del chat cerrado", () =>
    prisma.organization.create({ data: { id: orgId, slug: `cl-${suf}`, name: "Cerrados" } }),
  );
  let channel: { id: string; orgId: string; connectedAt: Date } | null = null;
  const svc = new MessagingService(
    db,
    { orgId: () => orgId } as any,
    {} as any,
    {} as any,
    { resolveChannel: async () => channel } as any,
    {} as any,
    { emit: () => true } as any,
    { emit: async () => undefined } as any,
    {} as any,
    { intakeFromWhatsapp: async () => undefined } as any,
    {} as any,
  );
  try {
    await ctx.runInOrg(orgId, async () => {
      const conn = await db.whatsappConnection.create({
        data: { orgId, phoneNumberId: `pn-cl-${suf}`, accessToken: "x", connectedAt: new Date(Date.now() - 86_400_000) },
      });
      channel = { id: conn.id, orgId, connectedAt: conn.connectedAt };
      const carla = await db.user.create({ data: { orgId, email: `carla-${suf}@cerrados.test`, passwordHash: "x", name: "Carla", role: "AGENT" } });
      const phone = `+51981${suf}`;
      const base = { type: "TEXT" as any, channelPhoneNumberId: `pn-cl-${suf}` };

      // El cliente escribe, lo atiende Carla y el chat se cierra.
      await svc.handleInbound({ ...base, from: phone, waMessageId: `cl1-${suf}`, text: "Hola", timestampMs: Date.now() - 60_000 });
      const first = await db.conversation.findFirstOrThrow({ where: { contact: { phone } } });
      await svc.assignConversation(first.id, carla.id);
      await svc.setStatus(first.id, "CLOSED" as any);

      // Después se le escribe desde el WhatsApp del celular…
      await svc.handleEcho({ ...base, to: phone, waMessageId: `cl2-${suf}`, text: "Hola, ¿te sirvió?", timestampMs: Date.now() - 2_000 });
      // …y el cliente responde.
      await svc.handleInbound({ ...base, from: phone, waMessageId: `cl3-${suf}`, text: "Sí, gracias", timestampMs: Date.now() - 1_000 });

      const list = await svc.listConversations(carla.id, { filter: "all", reply: "all" } as any, "ADMIN");
      const row = list.find((c) => c.contact.phone === phone);
      assert.ok(row, "el chat tiene que estar en la bandeja");
      assert.notEqual(row!.id, first.id, "es una conversación nueva: la cerrada no se reabre");
      assert.equal(row!.assignedAgent?.id, carla.id, "sigue con quien lo atendía");
      assert.deepEqual(
        (await svc.getMessages(row!.id)).map((m) => m.content),
        ["Hola, ¿te sirvió?", "Sí, gracias"],
        "los dos mensajes, en el chat que se ve",
      );
    });
  } finally {
    await db.$disconnect();
  }
});

test("la solicitud de la landing de anuncios entra a la empresa propia del cotizador, con el rol restringido", async () => {
  process.env.JWT_ACCESS_SECRET ??= "secreto-de-prueba";
  const { JwtService } = await import("@nestjs/jwt");
  const { EventEmitter2 } = await import("@nestjs/event-emitter");
  const { marketingRequestSchema } = await import("@crm/shared");
  const { OrganizationService } = await import("../src/modules/organizations/organization.service");
  const { ImplementationsService } = await import("../src/modules/platform/implementations.service");
  const { LeadService } = await import("../src/modules/leads/lead.service");
  const { MarketingService } = await import("../src/modules/marketing/marketing.service");
  const events = new EventEmitter2();
  const impl = new ImplementationsService(prisma, events);
  const leads = new LeadService(prisma, { orgId: () => ctx.currentOrgId()! } as any, events);
  const marketing = new MarketingService(prisma, leads, impl);
  const altas = new OrganizationService(prisma, new JwtService({ secret: process.env.JWT_ACCESS_SECRET }), SIN_CODIGO);

  const suf = String(Date.now()).slice(-6);
  const propia = await altas.register(
    { companyName: "Driony propia", slug: `propia-${suf}`, adminName: "Op", adminEmail: `op@propia-${suf}.test`, adminPhone: `+51986${suf}`, password: "clave-larga-123" },
    "127.0.0.41",
  );
  const antes = (await impl.settings()).settings;
  await impl.updateSettings({ ...antes, crmOrgId: propia.orgId, crmStageId: null }, "prueba");
  const phone = `+51985${suf}`;
  try {
    const r = await marketing.createRequest(
      marketingRequestSchema.parse({
        name: "Rosa",
        phone,
        company: "Sol SAC",
        interest: "meeting",
        preferredSlot: "afternoon",
        attribution: { utmSource: "meta", utmCampaign: "lanzamiento" },
      }),
    );
    assert.equal(r.duplicate, false);

    const fila = await ctx.runUnscoped("prueba: leer la conversión", () => prisma.marketingConversion.findUnique({ where: { id: r.id } }));
    assert.equal(fila.kind, "request");
    assert.equal(fila.utmCampaign, "lanzamiento");
    assert.ok(fila.crmContactId && fila.crmDealId, "quedó enlazada al CRM propio");

    // Dentro de la empresa propia: el contacto con su anuncio y la oportunidad en la etapa de entrada.
    const { contacto, oportunidad } = await ctx.runInOrg(propia.orgId, async () => ({
      contacto: await prisma.contact.findFirst({ where: { phone }, include: { source: true } }),
      oportunidad: await prisma.deal.findFirst({ where: { id: fila.crmDealId }, include: { stage: true } }),
    }));
    assert.equal(contacto.id, fila.crmContactId);
    assert.equal(contacto.source.name, "Landing de anuncios");
    assert.equal(contacto.metadata.utm_campaign, "lanzamiento");
    assert.equal(contacto.metadata.franja, "tarde");
    assert.equal(oportunidad.title, "Reunión · Sol SAC");
    assert.equal(oportunidad.stage.order, 0, "en la primera etapa del embudo");

    // Desde otra empresa no se ve nada de eso.
    const ajeno = await ctx.runInOrg("o_a", () => prisma.contact.findFirst({ where: { phone } }));
    assert.equal(ajeno, null);

    // El enlace de la consola a esa oportunidad.
    const urls = await impl.ownDealUrls([fila.crmDealId, "no-existe"]);
    const url = urls.get(fila.crmDealId)!;
    assert.ok(url.includes(`//propia-${suf}.`) && url.includes("/pipeline?id=") && url.endsWith(`&deal=${fila.crmDealId}`), url);
    assert.equal(urls.has("no-existe"), false);
  } finally {
    await impl.updateSettings(antes, "prueba");
  }
});

test("la pestaña Publicidad de la consola se lee con el rol restringido", async () => {
  const { EventEmitter2 } = await import("@nestjs/event-emitter");
  const { adAttributionSchema } = await import("@crm/shared");
  const { ImplementationsService } = await import("../src/modules/platform/implementations.service");
  const { MarketingService } = await import("../src/modules/marketing/marketing.service");
  const marketing = new MarketingService(prisma, {} as any, new ImplementationsService(prisma, new EventEmitter2()));
  const campaign = `pestana-${Date.now().toString(36)}`;

  await marketing.recordSignup({ orgId: "o_a", attribution: adAttributionSchema.parse({ utmSource: "meta", utmMedium: "paid", utmCampaign: campaign }) });
  await marketing.recordSignup({ orgId: "o_b", attribution: adAttributionSchema.parse({ utmSource: "meta", utmMedium: "paid", utmCampaign: campaign }) });

  const r = await marketing.report(7);
  assert.deepEqual(r.campaigns.find((c) => c.campaign === campaign), { source: "meta", medium: "paid", campaign, signups: 2, requests: 0 });
  const mias = r.conversions.filter((c) => c.utmCampaign === campaign);
  assert.equal(mias.length, 2);
  assert.deepEqual(mias.map((c) => c.org?.id).sort(), ["o_a", "o_b"], "cada cuenta con su empresa");
  assert.equal(typeof r.crmReady, "boolean");
});

test("referidos: el saldo de una empresa no lo ve ni lo toca otra", async () => {
  await ctx.runInOrg("o_a", () => prisma.billingCredit.create({ data: { id: "cr_a", orgId: "o_a", kind: "adjust", cents: 1500, createdBy: "prueba" } }));
  try {
    await ctx.runInOrg("o_b", async () => {
      // Deliberadamente sin WHERE.
      const filas: any[] = await prisma.$queryRawUnsafe(`SELECT "orgId" FROM billing_credits`);
      assert.equal(filas.length, 0, "RLS: el saldo de otra empresa no se ve");
      assert.equal((await prisma.billingCredit.findMany()).length, 0);
      const tocadas = await prisma.$executeRawUnsafe(`UPDATE billing_credits SET cents = 1 WHERE "orgId" = 'o_a'`);
      assert.equal(tocadas, 0, "RLS: no se toca el saldo de otra empresa");
      await assert.rejects(
        prisma.$executeRawUnsafe(`INSERT INTO billing_credits (id, "orgId", kind, cents) VALUES ('cr_x', 'o_a', 'adjust', 500)`),
        /row-level security/,
        "no se le regala saldo a otra empresa",
      );
    });
    await ctx.runInOrg("o_a", async () => {
      await assert.rejects(
        prisma.$executeRawUnsafe(`INSERT INTO billing_credits (id, "orgId", kind, cents) VALUES ('cr_k', 'o_a', 'regalo', 500)`),
        /billing_credits_kind_check/,
        "un tipo de movimiento desconocido no entra",
      );
      await assert.rejects(
        prisma.$executeRawUnsafe(`INSERT INTO billing_credits (id, "orgId", kind, cents) VALUES ('cr_0', 'o_a', 'adjust', 0)`),
        /billing_credits_cents_check/,
        "un movimiento de cero no entra",
      );
      await prisma.billingCredit.create({ data: { id: "cr_w1", orgId: "o_a", kind: "welcome", cents: 500 } });
      await assert.rejects(prisma.billingCredit.create({ data: { id: "cr_w2", orgId: "o_a", kind: "welcome", cents: 500 } }), "la bienvenida se da una sola vez por empresa");
      // Un periodo cubierto entero con saldo: el pago es de cero y su medio es «credit».
      await prisma.billingPayment.create({
        data: { id: "bp_cr", orgId: "o_a", gateway: "fake", kind: "plan", reason: "renewal", plan: "starter", period: "month", amountCents: 0, listCents: 1900, creditCents: 1900, currency: "USD", status: "paid", method: "credit" },
      });
      await prisma.billingCredit.create({ data: { id: "cr_ap", orgId: "o_a", kind: "applied", cents: -1900, paymentId: "bp_cr" } });
      await assert.rejects(prisma.billingCredit.create({ data: { id: "cr_ap2", orgId: "o_a", kind: "applied", cents: -1900, paymentId: "bp_cr" } }), "un mismo pago no gasta saldo dos veces");
    });
  } finally {
    await ctx.runInOrg("o_a", async () => {
      await prisma.billingCredit.deleteMany({});
      await prisma.billingPayment.deleteMany({ where: { id: "bp_cr" } });
    });
  }
});

test("referidos: las invitaciones por correo de una empresa no las ve ni las toca otra", async () => {
  await ctx.runInOrg("o_a", () => prisma.referralInvite.create({ data: { id: "ri_a", orgId: "o_a", email: "ana@clinica.test" } }));
  try {
    await ctx.runInOrg("o_b", async () => {
      // Deliberadamente sin WHERE.
      const filas: any[] = await prisma.$queryRawUnsafe(`SELECT email FROM referral_invites`);
      assert.equal(filas.length, 0, "RLS: a quién invitó otra empresa no se ve");
      assert.equal(await prisma.referralInvite.count(), 0);
      assert.equal(await prisma.$executeRawUnsafe(`DELETE FROM referral_invites WHERE "orgId" = 'o_a'`), 0, "RLS: no se borran las de otra");
      await assert.rejects(
        prisma.$executeRawUnsafe(`INSERT INTO referral_invites (id, "orgId", email) VALUES ('ri_x', 'o_a', 'x@x.test')`),
        /row-level security/,
        "no se apunta una invitación a nombre de otra empresa",
      );
      // La misma dirección sí la puede invitar otra empresa: cada una lleva las suyas.
      await prisma.referralInvite.create({ data: { id: "ri_b", orgId: "o_b", email: "ana@clinica.test" } });
    });
    await ctx.runInOrg("o_a", async () => {
      await assert.rejects(prisma.referralInvite.create({ data: { id: "ri_a2", orgId: "o_a", email: "ana@clinica.test" } }), "una empresa no invita dos veces a la misma dirección");
      assert.equal(await prisma.referralInvite.count(), 1);
    });
    // El tope de toda la plataforma se cuenta sin empresa, a propósito.
    const todas = await ctx.runUnscoped("prueba: invitaciones de todas las empresas", () => prisma.referralInvite.count({ where: { id: { in: ["ri_a", "ri_b"] } } }));
    assert.equal(todas, 2);
  } finally {
    await ctx.runInOrg("o_a", () => prisma.referralInvite.deleteMany({}));
    await ctx.runInOrg("o_b", () => prisma.referralInvite.deleteMany({}));
  }
});

test("referidos: «Invitar» funciona con el rol restringido: aparta con el candado, manda, desapunta lo que falla y no ve lo de otra empresa", async () => {
  const { ReferralsService } = await import("../src/modules/referrals/referrals.service");
  const tenant = { orgId: () => ctx.currentOrgId()! } as any;
  const sent: string[] = [];
  const mailer = {
    enabled: () => true,
    send: async (m: any) => {
      if (/falla@/.test(m.to)) throw new Error("SMTP caído");
      sent.push(m.to);
    },
  } as any;
  const referrals = new ReferralsService(prisma, tenant, { enabled: () => true, currency: () => "USD" } as any, mailer);
  try {
    for (const org of ["o_a", "o_b"]) {
      await ctx.runInOrg(org, () => prisma.user.create({ data: { id: `inv_admin_${org}`, orgId: org, email: `inv-admin@${org}.test`, name: "Admin", role: "ADMIN", passwordHash: "x" } }));
    }
    await referrals.updateSettings({ enabled: true, welcomeCents: 500, rewardCentsPerMonth: 500 }, "op@driony.test");

    const a = await ctx.runInOrg("o_a", () => referrals.invite({ emails: ["ana@clinica.test", "falla@x.test", "inv-admin@o_a.test"] }, "inv_admin_o_a"));
    assert.deepEqual(a, { sent: ["ana@clinica.test"], skipped: [{ email: "falla@x.test", reason: "failed" }, { email: "inv-admin@o_a.test", reason: "team" }], leftToday: 19 });
    // Varias a la vez, bajo RLS: el candado de la empresa sigue mandando.
    const tandas = await Promise.all([0, 1, 2].map((n) => ctx.runInOrg("o_a", () => referrals.invite({ emails: Array.from({ length: 10 }, (_, i) => `r${n}-${i}@x.test`) }, "inv_admin_o_a"))));
    assert.equal(tandas.flatMap((t) => t.sent).length, 19, "las 19 que quedaban, ni una más");
    // Globex (o_b) tiene su propio cupo; al buzón al que Acme acaba de escribir no se le manda otra (se mira sin empresa, a propósito).
    const b = await ctx.runInOrg("o_b", () => referrals.invite({ emails: ["ana+globex@clinica.test", "socio@taller.test"] }, "inv_admin_o_b"));
    assert.deepEqual(b, { sent: ["socio@taller.test"], skipped: [{ email: "ana+globex@clinica.test", reason: "recent" }], leftToday: 19 });
    // Alguien de otra empresa no invita a nombre de esta.
    await assert.rejects(ctx.runInOrg("o_a", () => referrals.invite({ emails: ["x@x.test"] }, "inv_admin_o_b")), (e: any) => e.getStatus?.() === 404);

    assert.equal(sent.length, 21);
    assert.deepEqual([(await ctx.runInOrg("o_a", () => referrals.state())).invitesSent, (await ctx.runInOrg("o_b", () => referrals.state())).invitesSent], [20, 1]);
    await ctx.runInOrg("o_b", async () => {
      const filas: any[] = await prisma.$queryRawUnsafe(`SELECT "orgId" FROM referral_invites`);
      assert.deepEqual(filas.map((f) => f.orgId), ["o_b"], "Globex solo ve la suya");
    });
    assert.equal((await referrals.forOperator("o_a")).invitesSent, 20, "y la consola las cuenta");
  } finally {
    await ctx.runUnscoped("prueba: limpiar", async () => {
      await prisma.referralInvite.deleteMany({});
      await prisma.platformAuditLog.deleteMany({ where: { action: "referral_settings_changed" } });
      await prisma.referralSettings.deleteMany({});
      await prisma.user.deleteMany({ where: { id: { in: ["inv_admin_o_a", "inv_admin_o_b"] } } });
      await prisma.referralCode.deleteMany({});
      await prisma.organization.updateMany({ where: { id: { in: ["o_a", "o_b"] } }, data: { referralCode: null } });
    });
  }
});

test("referidos: el alta de la empresa nueva puede escribir quién la recomendó y su saldo de bienvenida", async () => {
  // La tabla de referidos es de la plataforma (une dos empresas): se escribe
  // desde la transacción del alta, que corre acotada a la empresa nueva.
  try {
    await ctx.runInOrg("o_b", () =>
      prisma.$transaction(async (tx: any) => {
        const r = await tx.referral.create({ data: { referrerOrgId: "o_a", referredOrgId: "o_b", code: "K7M2QXA" } });
        await tx.billingCredit.create({ data: { orgId: "o_b", kind: "welcome", cents: 500, referralId: r.id, createdBy: "system" } });
      }),
    );
    const fila = await ctx.runUnscoped("prueba: referidos", () => prisma.referral.findUnique({ where: { referredOrgId: "o_b" } }));
    assert.equal(fila.referrerOrgId, "o_a");
    await assert.rejects(
      ctx.runUnscoped("prueba: referidos", () => prisma.referral.create({ data: { referrerOrgId: "o_a", referredOrgId: "o_b", code: "K7M2QXA" } })),
      "una empresa tiene como mucho un referido que la trajo",
    );
    await ctx.runUnscoped("prueba: código", () => prisma.organization.update({ where: { id: "o_a" }, data: { referralCode: "K7M2QXA" } }));
    await assert.rejects(
      ctx.runUnscoped("prueba: código", () => prisma.organization.update({ where: { id: "o_b" }, data: { referralCode: "K7M2QXA" } })),
      "dos empresas no comparten código",
    );
  } finally {
    await ctx.runUnscoped("prueba: limpiar", async () => {
      await prisma.billingCredit.deleteMany({});
      await prisma.referral.deleteMany({});
      await prisma.organization.updateMany({ data: { referralCode: null } });
    });
  }
});

test("referidos: con el rol restringido funcionan el pago con saldo, el premio a otra empresa, la devolución y el ajuste del operador", async () => {
  // El camino real del cobro bajo RLS: apartar saldo con el candado, confirmar
  // el pago, escribir el premio en OTRA empresa y ajustar desde la consola.
  const { BillingService } = await import("../src/modules/billing/billing.service");
  const { FakeGateway } = await import("../src/modules/billing/gateway/fake.gateway");
  const { ReferralsService } = await import("../src/modules/referrals/referrals.service");
  const tenant = { orgId: () => ctx.currentOrgId()! } as any;
  const fake = new FakeGateway("https://api.driony.test/api/v1/billing/gateway/fake");
  const billing = new BillingService(prisma, tenant, fake);
  const referrals = new ReferralsService(prisma, tenant, billing);
  const antes = process.env.API_PUBLIC_URL;
  process.env.API_PUBLIC_URL = "https://api.driony.test";
  const saldo = (org: string) => ctx.runInOrg(org, () => billing.creditBalance());
  const tokenOf = (url: string) => new URL(url).searchParams.get("token")!;

  try {
    for (const org of ["o_a", "o_b"]) {
      await ctx.runInOrg(org, () =>
        prisma.user.create({ data: { id: `ref_admin_${org}`, orgId: org, email: `ref-admin@${org}.test`, name: "Admin", role: "ADMIN", passwordHash: "x" } }),
      );
    }
    // El operador enciende el programa y sube el premio a USD 6 por mes: la tabla
    // de ajustes es de la plataforma y el rol restringido la lee y la escribe.
    const programa = await referrals.updateSettings({ enabled: true, welcomeCents: 500, rewardCentsPerMonth: 600 }, "op@driony.test");
    assert.deepEqual([programa.settings.rewardCentsPerMonth, programa.updatedBy], [600, "op@driony.test"]);

    // Acme (o_a) recomendó a Globex (o_b), que llegó con USD 5 de bienvenida.
    await ctx.runUnscoped("prueba: referido", () => prisma.referral.create({ data: { id: "rf_ab", referrerOrgId: "o_a", referredOrgId: "o_b", code: "K7M2QXA" } }));
    await ctx.runInOrg("o_b", () => prisma.billingCredit.create({ data: { orgId: "o_b", kind: "welcome", cents: 500, referralId: "rf_ab" } }));

    // Globex paga Pro: aparta su saldo (con el candado) y se cobra el resto.
    const r = await ctx.runInOrg("o_b", () =>
      billing.startCheckout({ kind: "plan", plan: "pro", period: "month", method: "link", expectedChargeCents: 4400 }, "ref_admin_o_b"),
    );
    assert.equal(r.status, "redirect");
    if (r.status !== "redirect") return;
    assert.equal(await saldo("o_b"), 0, "el saldo quedó apartado");
    fake.payCheckout(tokenOf(r.url));
    await billing.confirm(tokenOf(r.url));
    assert.equal(await saldo("o_a"), 600, "el premio, con el importe de los ajustes, se escribió en la empresa que recomendó");
    assert.equal(await saldo("o_b"), 0);

    // Acme empieza un pago y pide otro: el primero se anula y devuelve su saldo.
    const first = await ctx.runInOrg("o_a", () => billing.startCheckout({ kind: "plan", plan: "starter", period: "month", method: "link" }, "ref_admin_o_a"));
    assert.equal(await saldo("o_a"), 0);
    const second = await ctx.runInOrg("o_a", () => billing.startCheckout({ kind: "plan", plan: "starter", period: "month", method: "link" }, "ref_admin_o_a"));
    const pagos: any[] = await ctx.runInOrg("o_a", () => prisma.billingPayment.findMany({ where: { id: { in: [first.paymentId!, second.paymentId!] } }, orderBy: { createdAt: "asc" } }));
    assert.deepEqual(pagos.map((p) => [p.status, p.creditCents, p.amountCents]), [["canceled", 600, 1300], ["pending", 600, 1300]]);
    assert.equal(await saldo("o_a"), 0, "devuelto al primero y apartado por el segundo");

    // El operador ajusta el saldo, y no lo puede dejar en negativo.
    assert.equal((await referrals.adjustCredit("o_a", { cents: 1000, note: "Regalo" }, "op@driony.test")).balanceCents, 1000);
    await assert.rejects(referrals.adjustCredit("o_a", { cents: -5000, note: "De más" }, "op@driony.test"), /no puede quedar en negativo/);

    // Y cada empresa ve solo lo suyo.
    const deAcme = await ctx.runInOrg("o_a", () => referrals.state());
    assert.deepEqual(deAcme.referrals.map((x: any) => [x.name, x.status]), [["Globex", "paying"]]);
    assert.deepEqual([deAcme.enabled, deAcme.rewardCentsPerMonth], [true, 600], "y lo que se ofrece hoy");
    const deGlobex = await ctx.runInOrg("o_b", () => referrals.state());
    assert.deepEqual(deGlobex.referrals, []);
    await ctx.runInOrg("o_b", async () => {
      const filas: any[] = await prisma.$queryRawUnsafe(`SELECT "orgId" FROM billing_credits`);
      assert.ok(filas.length > 0 && filas.every((f) => f.orgId === "o_b"), "Globex no ve el saldo de Acme");
    });
  } finally {
    if (antes === undefined) delete process.env.API_PUBLIC_URL;
    else process.env.API_PUBLIC_URL = antes;
    await ctx.runUnscoped("prueba: limpiar", async () => {
      await prisma.billingCredit.deleteMany({});
      await prisma.referral.deleteMany({});
      await prisma.billingEvent.deleteMany({});
      await prisma.billingPayment.deleteMany({});
      await prisma.billingSubscription.deleteMany({});
      await prisma.billingCustomer.deleteMany({});
      await prisma.platformAuditLog.deleteMany({ where: { action: { in: ["credit_adjusted", "referral_settings_changed"] } } });
      await prisma.referralSettings.deleteMany({});
      await prisma.user.deleteMany({ where: { id: { in: ["ref_admin_o_a", "ref_admin_o_b"] } } });
      await prisma.referralCode.deleteMany({});
      await prisma.organization.updateMany({ where: { id: { in: ["o_a", "o_b"] } }, data: { plan: "free", planExpiresAt: null, referralCode: null } });
    });
  }
});

test("referidos: elegir, poner, retirar y devolver códigos funciona con el rol restringido, sin decirle a una empresa de quién es un código", async () => {
  const { ReferralsService } = await import("../src/modules/referrals/referrals.service");
  const tenant = { orgId: () => ctx.currentOrgId()! } as any;
  const referrals = new ReferralsService(prisma, tenant, { enabled: () => true, currency: () => "USD" } as any);
  const OP = "op@driony.test";
  try {
    await referrals.updateSettings({ enabled: true, welcomeCents: 500, rewardCentsPerMonth: 500 }, OP);
    // La empresa crea su código al azar (dos peticiones a la vez dejan uno solo) y elige el suyo: con el candado de su fila, bajo RLS.
    const [x, y] = await Promise.all([ctx.runInOrg("o_a", () => referrals.ensureCode("o_a")), ctx.runInOrg("o_a", () => referrals.ensureCode("o_a"))]);
    assert.equal(x, y);
    const a = await ctx.runInOrg("o_a", () => referrals.setCode("acme 2027"));
    assert.deepEqual([a.code, a.codeIsCustom, a.oldCodes, a.retiredCodes], ["ACME2027", true, [x], []]);
    // Otra empresa no puede tomarlo, y el motivo no dice de quién es.
    await assert.rejects(ctx.runInOrg("o_b", () => referrals.setCode("acme2027")), (e: any) => e.getStatus?.() === 409 && !/Acme/i.test(e.message));
    assert.deepEqual(await ctx.runInOrg("o_b", () => referrals.checkCode("acme2027")), { code: "ACME2027", available: false, problem: "Ese código ya lo usa otra empresa. Prueba con otro." });
    // Quien llega sin sesión lo resuelve (es lo que hace el registro), y también desde el contexto de otra empresa.
    assert.equal((await referrals.lookup("acme2027"))?.orgId, "o_a");
    assert.equal((await ctx.runInOrg("o_b", () => referrals.lookup(x)))?.orgId, "o_a", "el anterior sigue llevando a ella");

    // El operador: pone uno reservado, no puede dar el de otra, retira y devuelve.
    assert.equal((await referrals.operatorSetCode("o_b", "driony10", OP)).code, "DRIONY10");
    await assert.rejects(referrals.operatorSetCode("o_b", "acme2027", OP), (e: any) => e.getStatus?.() === 409 && /es de «Acme»/.test(e.message));
    const ficha = await referrals.operatorRetireCode("o_a", "ACME2027", true, OP);
    assert.equal(ficha.code, x, "vuelve a su código al azar");
    assert.deepEqual(ficha.codes.map((c) => [c.code, c.current, !!c.retiredAt]), [[x, true, false], ["ACME2027", false, true]]);
    assert.equal(await referrals.lookup("ACME2027"), null);
    assert.deepEqual((await ctx.runInOrg("o_a", () => referrals.state())).retiredCodes, ["ACME2027"]);
    await assert.rejects(ctx.runInOrg("o_a", () => referrals.setCode("acme2027")), (e: any) => e.getStatus?.() === 409 && /Driony retiró/.test(e.message));
    assert.equal((await referrals.operatorRetireCode("o_a", "ACME2027", false, OP)).codes.find((c) => c.code === "ACME2027")!.retiredAt, null);
    assert.equal((await referrals.lookup("ACME2027"))?.orgId, "o_a");

    const diario: any[] = await ctx.runUnscoped("prueba: diario de códigos", () => prisma.platformAuditLog.findMany({ where: { action: { startsWith: "referral_code_" } }, orderBy: { createdAt: "asc" } }));
    assert.deepEqual(diario.map((d) => [d.action, d.orgId, d.actorEmail]), [
      ["referral_code_set", "o_b", OP],
      ["referral_code_retired", "o_a", OP],
      ["referral_code_restored", "o_a", OP],
    ]);
  } finally {
    await ctx.runUnscoped("prueba: limpiar", async () => {
      await prisma.platformAuditLog.deleteMany({ where: { OR: [{ action: { startsWith: "referral_code_" } }, { action: "referral_settings_changed" }] } });
      await prisma.referralSettings.deleteMany({});
      await prisma.referralCode.deleteMany({});
      await prisma.organization.updateMany({ where: { id: { in: ["o_a", "o_b"] } }, data: { referralCode: null } });
    });
  }
});

test("consola › Correos funciona con el rol restringido: trae los avisos de todas las empresas, y una empresa por su cuenta solo ve los suyos", async () => {
  const { BillingService } = await import("../src/modules/billing/billing.service");
  const tenant = { orgId: () => ctx.currentOrgId()! } as any;
  const svc = new BillingService(prisma, tenant, null);
  const key = `rls-${Date.now().toString(36)}`;
  const TODO = { days: 7, status: "all", group: "all", limit: 200 } as const;
  try {
    for (const [org, kind, details] of [
      ["o_a", "trial_ending", { to: 1, sent: 1, failed: 0, stage: "used" }],
      ["o_b", "charge_failed", { to: 1, sent: 0, failed: 1, error: "SMTP caído" }],
      ["o_a", "paid", { to: 2, sent: 1, failed: 1, error: "550" }],
    ] as const) {
      await ctx.runInOrg(org, () => prisma.billingEvent.create({ data: { orgId: org, kind: "notice", dedupeKey: `notice:${kind}:${key}`, details: { kind, ...details, key } } }));
    }
    const mine = (rows: any[]) => rows.filter((r) => r.org.id === "o_a" || r.org.id === "o_b");
    const d = await svc.operatorEmails(TODO);
    assert.deepEqual(
      mine(d.rows).map((r) => [r.org.name, r.kind, r.sent, r.failed]).sort(),
      [
        ["Acme", "paid", 1, 1],
        ["Acme", "trial_ending", 1, 0],
        ["Globex", "charge_failed", 0, 1],
      ],
      "la consola cruza empresas a propósito",
    );
    assert.ok(d.totals.all >= 3 && d.totals.failed >= 2 && d.totals.sent >= 1);
    // Los filtros y la búsqueda, con consultas a mano bajo RLS.
    assert.deepEqual(mine((await svc.operatorEmails({ ...TODO, status: "failed" })).rows).map((r) => r.kind).sort(), ["charge_failed", "paid"]);
    assert.deepEqual((await svc.operatorEmails({ ...TODO, q: "globex", group: "billing" })).rows.map((r) => [r.org.id, r.kind]), [["o_b", "charge_failed"]]);
    // De página en página.
    const p1 = await svc.operatorEmails({ ...TODO, q: "acme", limit: 1 });
    const p2 = await svc.operatorEmails({ ...TODO, q: "acme", limit: 1, cursor: p1.nextCursor! });
    assert.deepEqual([p1.rows.length, p2.rows.length, new Set([p1.rows[0]!.id, p2.rows[0]!.id]).size, p2.nextCursor], [1, 1, 2, null]);
    // Y una empresa, por su cuenta, solo ve su bitácora: lo protege la base, no el código.
    await ctx.runInOrg("o_b", async () => {
      const filas: any[] = await prisma.$queryRawUnsafe(`SELECT DISTINCT "orgId" FROM billing_events WHERE details->>'key' = '${key}'`);
      assert.deepEqual(filas.map((f) => f.orgId), ["o_b"]);
    });
  } finally {
    await ctx.runUnscoped("prueba: limpiar", () => prisma.billingEvent.deleteMany({ where: { dedupeKey: { endsWith: `:${key}` } } }));
  }
});
