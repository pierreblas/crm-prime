/**
 * Aislamiento entre empresas.
 *
 * Es el test que justifica toda la fase 2: con dos organizaciones sembradas,
 * ninguna consulta puede alcanzar los datos de la otra. Las comprobaciones que
 * importan son las **negativas** — que algo NO se vea, que un borrado NO
 * alcance —, porque un fallo de aislamiento no rompe nada, solo filtra.
 *
 *   npm run test:tenancy --workspace=apps/api
 *
 * Usa su propia base (TEST_DATABASE_URL) y la deja lista con las migraciones.
 * No toca la base de desarrollo.
 */
import { execSync } from "node:child_process";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";

const DB =
  process.env.TEST_DATABASE_URL ??
  "postgresql://crm:crm@localhost:5433/crm_tenancy_test";

// El modo se lee al importar el módulo de contexto, así que se fija antes.
process.env.TENANCY_MODE = "multi";
process.env.DATABASE_URL = DB;

type Ctx = typeof import("../src/infra/tenant/tenant.context");
type Org = { id: string };

let prisma: any;
let plain: any;
let ctx: Ctx;
let acme: Org;
let globex: Org;
let contactoGlobex: { id: string };
let leadAcme: { id: string };
let leadGlobex: { id: string };

before(async () => {
  execSync(`npx prisma migrate deploy --schema prisma/schema.prisma`, {
    env: { ...process.env, DATABASE_URL: DB },
    stdio: "ignore",
  });

  const { PrismaClient } = await import("@prisma/client");
  const { tenantScopeExtension } = await import("../src/infra/tenant/tenant-scope");
  ctx = await import("../src/infra/tenant/tenant.context");

  plain = new PrismaClient();
  prisma = new PrismaClient().$extends(tenantScopeExtension);

  await plain.$executeRawUnsafe('TRUNCATE "organizations" CASCADE');
  acme = await plain.organization.create({ data: { slug: "acme", name: "Acme" } });
  globex = await plain.organization.create({ data: { slug: "globex", name: "Globex" } });

  await plain.contact.create({
    data: { orgId: acme.id, phone: "+51900000001", name: "Cliente de Acme" },
  });
  await plain.contact.create({
    data: { orgId: globex.id, phone: "+51900000002", name: "Cliente de Globex" },
  });
  // El MISMO teléfono en las dos empresas. Tiene que poder existir: un cliente
  // puede escribirle a dos negocios distintos.
  await plain.contact.create({
    data: { orgId: acme.id, phone: "+51999999999", name: "Compartido/Acme" },
  });
  contactoGlobex = await plain.contact.create({
    data: { orgId: globex.id, phone: "+51999999999", name: "Compartido/Globex" },
  });

  // Cada empresa con su página de Facebook y un lead de formulario pendiente (llegó sin teléfono).
  for (const [org, slug] of [[acme, "acme"], [globex, "globex"]] as const) {
    await plain.metaPage.create({ data: { orgId: org.id, pageId: `pg_${slug}`, name: `Página de ${slug}`, accessToken: `token-de-${slug}` } });
  }
  const lead = (org: Org, slug: string) =>
    plain.metaLead.create({
      data: { orgId: org.id, leadgenId: `lg_${slug}`, pageId: `pg_${slug}`, formId: "f1", fieldData: [], name: `Lead de ${slug}`, email: `lead@${slug}.test`, status: "NO_PHONE" },
    });
  leadAcme = await lead(acme, "acme");
  leadGlobex = await lead(globex, "globex");
});

after(async () => {
  await plain?.$disconnect();
  await prisma?.$disconnect();
});

test("un listado solo devuelve la empresa en contexto", async () => {
  await ctx.runInOrg(acme.id, async () => {
    const filas = await prisma.contact.findMany();
    assert.equal(filas.length, 2);
    assert.ok(filas.every((c: { orgId: string }) => c.orgId === acme.id));
  });
});

test("buscar por un dato de otra empresa no la encuentra", async () => {
  await ctx.runInOrg(acme.id, async () => {
    const ajeno = await prisma.contact.findFirst({
      where: { phone: "+51900000002" },
    });
    assert.equal(ajeno, null);
  });
});

test("adivinar el id de otra empresa devuelve null, no la fila", async () => {
  await ctx.runInOrg(acme.id, async () => {
    const ajeno = await prisma.contact.findUnique({
      where: { id: contactoGlobex.id },
    });
    assert.equal(ajeno, null);
  });
});

test("count no cuenta lo ajeno", async () => {
  await ctx.runInOrg(acme.id, async () => {
    assert.equal(await prisma.contact.count(), 2);
  });
});

test("un borrado masivo no alcanza a la otra empresa", async () => {
  await ctx.runInOrg(acme.id, async () => {
    const r = await prisma.contact.deleteMany({
      where: { phone: "+51999999999" },
    });
    assert.equal(r.count, 1, "debía borrar solo el contacto de Acme");
  });
  await ctx.runInOrg(globex.id, async () => {
    const sigue = await prisma.contact.findUnique({
      where: { id: contactoGlobex.id },
    });
    assert.ok(sigue, "Globex perdió su contacto");
    assert.equal(sigue.name, "Compartido/Globex");
  });
});

test("actualizar por id ajeno falla", async () => {
  await ctx.runInOrg(acme.id, async () => {
    await assert.rejects(() =>
      prisma.contact.update({
        where: { id: contactoGlobex.id },
        data: { name: "secuestrado" },
      }),
    );
  });
});

test("sin organización en contexto, en modo SaaS la consulta rompe", async () => {
  await assert.rejects(
    () => prisma.contact.findMany(),
    /sin organización/i,
    "una consulta sin contexto debería fallar, no devolver todo",
  );
});

test("runUnscoped sigue viendo todo (es la escapatoria, y es explícita)", async () => {
  await ctx.runUnscoped("test", async () => {
    const filas = await prisma.contact.findMany();
    assert.equal(filas.length, 3);
  });
});

// ── Leads de formularios de Meta ────────────────────────────────
// Hasta el 2026-12-06 la tabla no llevaba empresa: el administrador de una
// veía los leads de todas (nombre, teléfono, correo, respuestas) y podía
// reprocesar, convertir o borrar los de otra con solo su id.

/** El servicio de leads sobre la base de verdad; Meta, simulado y contando las llamadas. */
async function leadService(orgId: string) {
  const { MetaLeadService } = await import("../src/modules/meta-leads/meta-lead.service");
  const meta = { calls: [] as string[] };
  const graph = {
    getLead: async (id: string, token: string) => {
      meta.calls.push(`${id} con ${token}`);
      return { formId: "f1", fields: [{ name: "full_name", value: "Recién llegado" }] };
    },
    getFormName: async () => "Formulario",
    getLeadAdInfo: async () => null,
  };
  const svc = new MetaLeadService(prisma, { orgId: () => orgId } as never, graph as never, {} as never, {} as never, { emit: () => true } as never);
  return { svc, meta };
}

test("la bandeja de leads de Meta solo trae los de la empresa", async () => {
  const { svc } = await leadService(acme.id);
  await ctx.runInOrg(acme.id, async () => {
    assert.deepEqual((await svc.listLeads()).map((l) => l.name), ["Lead de acme"]);
    // Ni pidiendo por la página de la otra.
    assert.deepEqual(await svc.listLeads({ pageId: "pg_globex" }), []);
    assert.equal(await prisma.metaLead.count(), 1);
    assert.deepEqual(
      (await prisma.metaLead.groupBy({ by: ["pageId"], _count: { _all: true } })).map((g: { pageId: string }) => g.pageId),
      ["pg_acme"],
    );
  });
});

test("con el id de un lead de otra empresa no se puede reprocesar, convertir ni borrar", async () => {
  const { svc, meta } = await leadService(acme.id);
  await ctx.runInOrg(acme.id, async () => {
    await assert.rejects(() => svc.reprocessLead(leadGlobex.id), /Lead no encontrado/);
    await assert.rejects(() => svc.convertLead(leadGlobex.id, "+51911111111"), /Lead no encontrado/);
    await assert.rejects(() => svc.discardLead(leadGlobex.id), /Lead no encontrado/);
  });
  assert.deepEqual(meta.calls, [], "no se llama a Meta con el token de la página de otra empresa");

  const sigue = await plain.metaLead.findUnique({ where: { id: leadGlobex.id } });
  assert.ok(sigue, "Globex perdió su lead");
  assert.equal(sigue.status, "NO_PHONE");
  assert.equal(sigue.contactId, null);
  assert.equal(await plain.contact.count({ where: { phone: "+51911111111" } }), 0, "no se creó ningún contacto");

  // El suyo sí lo puede descartar.
  await ctx.runInOrg(acme.id, async () => assert.deepEqual(await svc.discardLead(leadAcme.id), { ok: true }));
});

test("un lead que entra queda guardado con la empresa de su página", async () => {
  const { svc } = await leadService(globex.id);
  await ctx.runInOrg(globex.id, () => svc.processNotification({ leadgenId: "lg_nuevo", pageId: "pg_globex", formId: "f1" }));
  const row = await plain.metaLead.findUnique({ where: { leadgenId: "lg_nuevo" } });
  assert.equal(row.orgId, globex.id);
  assert.equal(row.status, "NO_PHONE");
  // Y desde la otra empresa no existe.
  await ctx.runInOrg(acme.id, async () => assert.equal(await prisma.metaLead.findUnique({ where: { leadgenId: "lg_nuevo" } }), null));
});

// ── Lo que cuelga de un chat ────────────────────────────────────
// Las notas (y las acciones de la IA) no llevan empresa: se alcanzan por el id
// del chat. Hasta el 2026-12-06 el guardia dejaba pasar al administrador sin
// mirar de quién era ese chat.

test("con el id de un chat de otra empresa, ni el administrador llega a sus notas", async () => {
  const { PermissionsService } = await import("../src/modules/permissions/permissions.service");
  const { ConversationAccessGuard } = await import("../src/modules/permissions/conversation-access.guard");

  const admin = await plain.user.create({ data: { orgId: acme.id, email: "admin@acme.test", passwordHash: "x", name: "Admin de Acme", role: "ADMIN" } });
  const autora = await plain.user.create({ data: { orgId: globex.id, email: "ana@globex.test", passwordHash: "x", name: "Ana de Globex", role: "ADMIN" } });
  const propio = await plain.conversation.create({ data: { orgId: acme.id, contactId: (await plain.contact.findFirst({ where: { orgId: acme.id } })).id } });
  const ajeno = await plain.conversation.create({ data: { orgId: globex.id, contactId: contactoGlobex.id } });
  await plain.note.create({ data: { conversationId: ajeno.id, authorId: autora.id, body: "El cliente debe 3 cuotas" } });

  const guard = new ConversationAccessGuard(new PermissionsService(prisma));
  const request = (id: string) =>
    ({ switchToHttp: () => ({ getRequest: () => ({ user: { sub: admin.id, org: acme.id, role: "ADMIN" }, params: { id }, route: { path: "/api/v1/conversations/:id/notes" }, body: {} }) }) }) as never;

  // Su chat pasa; el de la otra empresa, para él, no existe.
  assert.equal(await guard.canActivate(request(propio.id)), true);
  await assert.rejects(() => guard.canActivate(request(ajeno.id)), /Conversación no encontrada/);
});
