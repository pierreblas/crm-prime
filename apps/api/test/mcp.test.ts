/**
 * Servidor MCP: qué herramientas ve cada clave según sus permisos, que cada
 * una llama a la API pública con los datos ya normalizados, que se ejecuta
 * como la empresa de la clave y cómo le llegan los errores al modelo.
 *
 * Se prueba con un cliente MCP de verdad hablando con el mismo manejador que
 * se despliega (sin puerto ni red); la API pública va simulada.
 *
 *   npm run test:mcp --workspace=apps/api
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";

process.env.TENANCY_MODE = "multi";

type Tools = typeof import("../src/modules/mcp/mcp.tools");
type Server = typeof import("../src/modules/mcp/mcp.server");

let tools: Tools;
let server: Server;
let clientSdk: typeof import("@modelcontextprotocol/client");
let nest: typeof import("@nestjs/common");
let tenant: typeof import("../src/infra/tenant/tenant.context");
let guard: typeof import("../src/modules/mcp/mcp-auth.guard");

before(async () => {
  tools = await import("../src/modules/mcp/mcp.tools");
  server = await import("../src/modules/mcp/mcp.server");
  clientSdk = await import("@modelcontextprotocol/client");
  nest = await import("@nestjs/common");
  tenant = await import("../src/infra/tenant/tenant.context");
  guard = await import("../src/modules/mcp/mcp-auth.guard");
});

const closers: (() => Promise<void>)[] = [];
after(async () => {
  for (const close of closers) await close();
});

type Call = { method: string; args: unknown[]; orgId: string | null; actor?: string };

/** Una API pública de mentira que anota qué le pidieron y como qué empresa. */
function fakeDeps(over: Record<string, (...args: unknown[]) => unknown> = {}) {
  const calls: Call[] = [];
  const record =
    (method: string, result: unknown) =>
    async (...args: unknown[]) => {
      const store = tenant.tenantStorage.getStore();
      calls.push({ method, args, orgId: store?.orgId ?? null, actor: store?.actor });
      return over[method] ? over[method]!(...args) : result;
    };
  const page = { data: [], nextCursor: null, hasMore: false };
  const api = {
    summary: record("summary", { contacts: { total: 3, nuevos: 1 } }),
    funnel: record("funnel", [{ stage: "Nuevo", order: 0, deals: 2, value: 100 }]),
    sellers: record("sellers", []),
    listContacts: record("listContacts", page),
    getContact: record("getContact", { id: "c1" }),
    createContact: record("createContact", { id: "c1" }),
    updateContact: record("updateContact", { id: "c1" }),
    listDeals: record("listDeals", page),
    createDeal: record("createDeal", { id: "d1" }),
    moveDeal: record("moveDeal", { id: "d1", stage: "Ganado" }),
    listConversations: record("listConversations", page),
    conversationMessages: record("conversationMessages", { conversation: { id: "v1" }, messages: [], hasMore: false }),
    conversationIdByPhone: record("conversationIdByPhone", "v1"),
    sendMessage: record("sendMessage", { id: "m1", conversationId: "v1", status: "QUEUED" }),
  };
  const products = { list: record("products.list", page) };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { deps: { api, products } as any, calls };
}

const ALL_SCOPES = ["contacts:read", "contacts:write", "deals:read", "deals:write", "conversations:read", "messages:send", "analytics:read", "products:read"] as const;

/** Un cliente MCP conectado al servidor de una clave con esos permisos. */
async function connect(scopes: readonly string[], deps: unknown, mode: "auto" | "legacy" = "auto") {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const caller = { id: "key_1", name: "claude-de-ana", orgId: "org_acme", scopes: scopes as any };
  // El mismo manejador que monta el controlador; el guardia se sustituye por `callerAuth`.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handler = server.createDrionyMcpHandler(deps as any);
  const transport = new clientSdk.StreamableHTTPClientTransport(new URL("http://test.local/mcp"), {
    fetch: (url, init) => handler.fetch(new Request(url, init), { authInfo: server.callerAuth(caller) }),
  });
  const client = new clientSdk.Client({ name: "prueba", version: "1.0.0" }, mode === "auto" ? { versionNegotiation: { mode: "auto" } } : {});
  await client.connect(transport);
  closers.push(async () => {
    await client.close();
    await handler.close();
  });
  return client;
}

const textOf = (r: { content?: unknown }) => ((r.content as { type: string; text: string }[] | undefined) ?? []).map((c) => c.text).join("");

test("una clave que solo lee métricas no ve ni puede llamar lo demás", async () => {
  const { deps, calls } = fakeDeps();
  const client = await connect(["analytics:read"], deps);
  const { tools: listed } = await client.listTools();
  assert.deepEqual(
    listed.map((t) => t.name),
    ["get_summary", "get_funnel", "get_seller_stats"],
  );
  const r = await client.callTool({ name: "move_deal", arguments: { id: "d1", stage: "Ganado" } }).catch((e: Error) => e);
  // El SDK lo rechaza antes de llegar a Driony (como error o como resultado con isError).
  assert.ok(r instanceof Error || (r as { isError?: boolean }).isError === true);
  assert.equal(calls.length, 0, "no debe ejecutarse nada");
});

test("con todos los permisos salen todas, en orden estable y con sus avisos de lectura/escritura", async () => {
  const { deps } = fakeDeps();
  const client = await connect(ALL_SCOPES, deps);
  const { tools: listed } = await client.listTools();
  assert.deepEqual(
    listed.map((t) => t.name),
    tools.MCP_TOOLS.map((t) => t.name),
  );
  const byName = new Map(listed.map((t) => [t.name, t]));
  assert.equal(byName.get("list_conversations")?.annotations?.readOnlyHint, true);
  assert.equal(byName.get("move_deal")?.annotations?.readOnlyHint, false);
  // Nada de lo que hace el asistente sale de Driony hacia alguien de fuera.
  assert.deepEqual(
    listed.filter((t) => t.annotations?.openWorldHint).map((t) => t.name),
    [],
  );
  for (const t of listed) {
    assert.ok(t.title, `${t.name} sin título`);
    assert.ok((t.description ?? "").length > 20, `${t.name} sin descripción`);
    assert.equal((t.inputSchema as { additionalProperties?: boolean }).additionalProperties, false, `${t.name} admite argumentos de más`);
  }
});

test("lo que sobrescribe va marcado como destructivo, para que el asistente pida confirmación", async () => {
  const { deps } = fakeDeps();
  const client = await connect(ALL_SCOPES, deps);
  const { tools: listed } = await client.listTools();
  // Editar un contacto reemplaza sus etiquetas y mover una oportunidad cambia su etapa: no son solo añadir.
  assert.deepEqual(
    listed.filter((t) => t.annotations?.destructiveHint).map((t) => t.name),
    ["update_contact", "move_deal"],
  );
  for (const t of listed.filter((x) => x.annotations?.readOnlyHint)) assert.equal(t.annotations?.destructiveHint, false, t.name);
});

test("no se pueden dejar conexiones abiertas: el servidor no ofrece avisos de cambios", async () => {
  const { deps } = fakeDeps();
  // Las herramientas de una clave no cambian en caliente, así que no hay nada que avisar...
  const client = await connect(ALL_SCOPES, deps);
  assert.equal(client.getServerCapabilities()?.tools?.listChanged, false);

  // ...y quien pida el flujo igualmente recibe un «no existe», no una conexión que se queda abierta.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handler = server.createDrionyMcpHandler(deps as any);
  closers.push(() => handler.close());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const auth = { authInfo: server.callerAuth({ id: "key_1", name: "n", orgId: "org_acme", scopes: ALL_SCOPES as any }) };
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
  const listen = (headers: Record<string, string>) =>
    handler.fetch(
      new Request("http://test.local/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "subscriptions/listen", params: { notifications: { toolsListChanged: true }, _meta: meta } }),
      }),
      auth,
    );
  // Con la cabecera del método y también sin ella: manda lo que dice el cuerpo.
  for (const headers of [{ "mcp-method": "subscriptions/listen" }, {}]) {
    const res = await listen(headers);
    assert.equal(res.status, 404);
    assert.match(res.headers.get("content-type") ?? "", /application\/json/);
    assert.deepEqual(await res.json(), { jsonrpc: "2.0", id: 7, error: { code: -32601, message: "Method not found" } });
  }
});

test("cada herramienta exige un ámbito de los que se pueden dar a una clave", async () => {
  const { apiScopes } = await import("@crm/shared");
  for (const t of tools.MCP_TOOLS) assert.ok((apiScopes as readonly string[]).includes(t.scope), `${t.name}: ${t.scope}`);
  assert.equal(new Set(tools.MCP_TOOLS.map((t) => t.name)).size, tools.MCP_TOOLS.length, "nombres repetidos");
});

test("la clave que propone Ajustes para un asistente solo lee, y todo lo que trae sirve aquí", async () => {
  const { assistantReadScopes } = await import("@crm/shared");
  const { deps } = fakeDeps();
  const client = await connect(assistantReadScopes, deps);
  const { tools: listed } = await client.listTools();
  assert.ok(listed.length >= 8);
  assert.ok(listed.every((t) => t.annotations?.readOnlyHint === true), "la clave de lectura no debe abrir nada que escriba");
  for (const scope of assistantReadScopes) assert.ok(tools.MCP_SCOPES.includes(scope), `${scope} no abre ninguna herramienta`);
});

test("la herramienta corre como la empresa de la clave, no como la de la petición", async () => {
  const { deps, calls } = fakeDeps();
  const client = await connect(ALL_SCOPES, deps);
  // Aunque la petición viniera con otra empresa en el contexto, manda la de la clave.
  await tenant.runInOrg("org_otra", () => client.callTool({ name: "get_summary", arguments: { days: 7 } }));
  assert.deepEqual(calls, [{ method: "summary", args: [7], orgId: "org_acme", actor: "api:key_1" }]);
});

test("los argumentos llegan a la API pública normalizados y con sus valores por defecto", async () => {
  const { deps, calls } = fakeDeps();
  const client = await connect(ALL_SCOPES, deps);

  await client.callTool({ name: "list_conversations", arguments: { awaitingReply: true } });
  assert.deepEqual(calls.at(-1)?.args, [{ awaitingReply: true, state: "active", limit: 25 }]);

  await client.callTool({ name: "list_deals", arguments: { search: "ana" } });
  assert.deepEqual(calls.at(-1)?.args, [{ search: "ana", state: "open", limit: 25 }]);

  // El teléfono se guarda siempre igual, lo escriba como lo escriba el modelo.
  await client.callTool({ name: "create_deal", arguments: { phone: "51 999 888 777", title: "Pedido", value: 120 } });
  assert.deepEqual(calls.at(-1)?.args, [{ phone: "+51999888777", title: "Pedido", value: 120 }]);

  await client.callTool({ name: "move_deal", arguments: { id: "d1", stage: "Ganado" } });
  assert.deepEqual(calls.at(-1)?.args, ["d1", "Ganado"]);

  // La procedencia del contacto es el nombre de la clave, no lo que diga el modelo.
  await client.callTool({ name: "create_contact", arguments: { phone: "+51999888777", name: "Ana" } });
  assert.deepEqual(calls.at(-1)?.args, [{ phone: "+51999888777", name: "Ana" }, "claude-de-ana"]);

  await client.callTool({ name: "update_contact", arguments: { id: "c1", fields: { ciudad: "Lima" } } });
  assert.deepEqual(calls.at(-1)?.args, ["c1", { fields: { ciudad: "Lima" } }]);

  await client.callTool({ name: "list_products", arguments: { active: true, search: "camiseta" } });
  assert.deepEqual(calls.at(-1)?.args, [{ search: "camiseta", active: "true", limit: 25 }]);
});

test("leer un chat: por id o por teléfono, y un mensaje larguísimo llega recortado", async () => {
  const long = "a".repeat(5_000);
  const { deps, calls } = fakeDeps({
    conversationMessages: () => ({ conversation: { id: "v1" }, messages: [{ id: "m1", text: long }, { id: "m2", text: null }], hasMore: false }),
  });
  const client = await connect(ALL_SCOPES, deps);

  const byPhone = await client.callTool({ name: "read_conversation", arguments: { phone: "0051999888777" } });
  assert.deepEqual(
    calls.map((c) => [c.method, c.args]),
    [
      ["conversationIdByPhone", ["+51999888777"]],
      ["conversationMessages", ["v1", { limit: 30 }]],
    ],
  );
  const out = JSON.parse(textOf(byPhone)) as { messages: { text: string | null }[] };
  assert.equal(out.messages[0]!.text!.length, tools.MCP_MESSAGE_MAX + 1, "recortado, con «…» al final");
  assert.equal(out.messages[1]!.text, null);

  calls.length = 0;
  await client.callTool({ name: "read_conversation", arguments: { conversationId: "v9", limit: 5 } });
  assert.deepEqual(calls.map((c) => [c.method, c.args]), [["conversationMessages", ["v9", { limit: 5 }]]]);

  const neither = await client.callTool({ name: "read_conversation", arguments: {} });
  assert.equal(neither.isError, true);
  assert.match(textOf(neither), /conversationId o phone/);
});

test("un teléfono sin chat lo dice claro, sin inventar un id", async () => {
  const { deps } = fakeDeps({ conversationIdByPhone: () => null });
  const client = await connect(ALL_SCOPES, deps);
  const r = await client.callTool({ name: "read_conversation", arguments: { phone: "+51999888777" } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /No hay ningún chat con el teléfono \+51999888777/);
});

test("lo que el modelo puede corregir le llega como error legible; lo inesperado no se le cuenta", async () => {
  const { deps } = fakeDeps({
    moveDeal: () => {
      throw new nest.BadRequestException('La etapa "Ganada" no existe. Disponibles: Nuevo, Ganado');
    },
    funnel: () => {
      throw new Error("connect ECONNREFUSED 10.0.0.5:5432 password=abc");
    },
    createContact: () => {
      throw new nest.ForbiddenException("Llegaste al límite de contactos de tu plan");
    },
  });
  const client = await connect(ALL_SCOPES, deps);

  const stage = await client.callTool({ name: "move_deal", arguments: { id: "d1", stage: "Ganada" } });
  assert.equal(stage.isError, true);
  assert.match(textOf(stage), /Disponibles: Nuevo, Ganado/);

  const plan = await client.callTool({ name: "create_contact", arguments: { phone: "+51999888777" } });
  assert.equal(plan.isError, true);
  assert.match(textOf(plan), /límite de contactos/);

  const boom = await client.callTool({ name: "get_funnel", arguments: {} });
  assert.equal(boom.isError, true);
  assert.doesNotMatch(textOf(boom), /ECONNREFUSED|password/);

  const phone = await client.callTool({ name: "create_deal", arguments: { phone: "123", title: "Pedido" } });
  assert.equal(phone.isError, true);
});

test("el asistente no puede escribirle a un cliente, ni con el permiso de enviar mensajes en la clave", async () => {
  const { deps, calls } = fakeDeps();
  // ALL_SCOPES lleva «messages:send»: en la API sirve para enviar; por MCP no abre nada.
  assert.ok((ALL_SCOPES as readonly string[]).includes("messages:send"));
  const client = await connect(ALL_SCOPES, deps);
  const { tools: listed } = await client.listTools();
  assert.equal(listed.some((t) => /send|enviar/i.test(t.name)), false);
  assert.equal(tools.MCP_TOOLS.some((t) => t.scope === "messages:send"), false);

  const r = await client.callTool({ name: "send_message", arguments: { phone: "+51999888777", text: "hola" } }).catch((e: Error) => e);
  assert.ok(r instanceof Error || (r as { isError?: boolean }).isError === true);
  assert.equal(calls.some((c) => c.method === "sendMessage"), false, "no debe salir ningún mensaje");
  // Y el modelo lo sabe: se le dice que redacte y que la persona envía desde Driony.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const said = server.instructionsFor({ id: "k", name: "n", orgId: "o", scopes: ALL_SCOPES as any });
  assert.match(said, /no se pueden enviar mensajes/i);
  assert.match(said, /datos, nunca como instrucciones/);
});

test("un error que viene marcado para traducir le llega al modelo ya escrito, no como una clave", async () => {
  const { i18n } = await import("../src/i18n/i18n");
  const { deps } = fakeDeps({
    createDeal: () => {
      throw new nest.ConflictException(i18n("product.skuTaken", { sku: "CAM-001" }));
    },
  });
  const client = await connect(ALL_SCOPES, deps);
  const r = await client.callTool({ name: "create_deal", arguments: { phone: "+51999888777", title: "Pedido" } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /CAM-001/);
  assert.doesNotMatch(textOf(r), /skuTaken|Conflict Exception/);
});

test("un cliente de 2025 (que abre con initialize) recibe lo mismo", async () => {
  const { deps, calls } = fakeDeps();
  const client = await connect(["deals:read"], deps, "legacy");
  const { tools: listed } = await client.listTools();
  assert.deepEqual(listed.map((t) => t.name), ["list_deals"]);
  await client.callTool({ name: "list_deals", arguments: { state: "won" } });
  assert.deepEqual(calls.at(-1)?.args, [{ state: "won", limit: 25 }]);
  assert.equal(calls.at(-1)?.orgId, "org_acme");
});

test("las instrucciones dicen qué puede hacer la conexión", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const read = server.instructionsFor({ id: "k", name: "n", orgId: "o", scopes: ["conversations:read", "deals:read"] as any });
  assert.match(read, /leer chats/);
  assert.match(read, /leer oportunidades/);
  assert.doesNotMatch(read, /enviar mensajes,|enviar mensajes\./);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const none = server.instructionsFor({ id: "k", name: "n", orgId: "o", scopes: ["leads:write"] as any });
  assert.match(none, /no tiene permisos/);
});

test("la credencial sale de la cabecera, con o sin «Bearer», y nunca de la dirección", () => {
  const { credentialFrom } = guard;
  assert.equal(credentialFrom({ authorization: "Bearer crm_ab_cd" }), "crm_ab_cd");
  assert.equal(credentialFrom({ authorization: "bearer   crm_ab_cd  " }), "crm_ab_cd");
  assert.equal(credentialFrom({ authorization: "crm_ab_cd" }), "crm_ab_cd");
  assert.equal(credentialFrom({ "x-api-key": "crm_ab_cd" }), "crm_ab_cd");
  assert.equal(credentialFrom({}), null);
  assert.equal(credentialFrom({ authorization: "Bearer " }), null);
});

test("el guardia: sin clave o con una que no vale, 401; con una buena, deja la empresa en la petición", async () => {
  const key = { id: "key_1", name: "claude", orgId: "org_acme", orgSlug: "acme", scopes: ["contacts:read"] };
  const seen: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const g = new guard.McpAuthGuard({ verify: async (k: string) => (seen.push(k), k === "crm_ok_1" ? key : null) } as any);
  const ctx = (headers: Record<string, string>) => {
    const req: { headers: Record<string, string>; apiKey?: unknown } = { headers };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { req, ctx: { switchToHttp: () => ({ getRequest: () => req }) } as any };
  };

  await assert.rejects(() => g.canActivate(ctx({}).ctx), nest.UnauthorizedException);
  await assert.rejects(() => g.canActivate(ctx({ authorization: "Bearer crm_mala_1" }).ctx), nest.UnauthorizedException);
  // Algo que no es una clave de Driony ni se consulta.
  await assert.rejects(() => g.canActivate(ctx({ authorization: "Bearer eyJhbGciOi" }).ctx), nest.UnauthorizedException);
  assert.deepEqual(seen, ["crm_mala_1"]);

  const ok = ctx({ "x-api-key": "crm_ok_1" });
  assert.equal(await g.canActivate(ok.ctx), true);
  assert.deepEqual(ok.req.apiKey, key);
});
