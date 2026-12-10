import { BadRequestException } from "@nestjs/common";
import {
  conversationMessagesQuerySchema,
  createPublicContactSchema,
  createPublicDealSchema,
  listContactsQuerySchema,
  listConversationsQuerySchema,
  listDealsQuerySchema,
  listProductsQuerySchema,
  movePublicDealSchema,
  phoneField,
  statsQuerySchema,
  updatePublicContactSchema,
  type ApiScope,
} from "@crm/shared";
import { z } from "zod";
import type { PublicApiService } from "../public-api/public-api.service";
import type { PublicProductsService } from "../public-api/public-products.service";

/**
 * Las herramientas que Driony ofrece por MCP a un asistente de IA (Claude,
 * ChatGPT, Cursor…). Son la API pública con otra puerta: cada una llama al
 * mismo servicio que su endpoint de `/api/public/v1` y exige el mismo ámbito,
 * así que una clave que solo lee no puede escribir tampoco por aquí.
 *
 * El modelo ve `input` (JSON Schema) y la descripción; los argumentos se
 * validan además con los esquemas de la API pública, que normalizan (el
 * teléfono a E.164) y ponen los valores por defecto.
 *
 * **Ninguna herramienta le escribe a un cliente**, y no debe añadirse una sin
 * pensarlo: lo que el asistente lee aquí (mensajes, nombres, campos) lo
 * escriben los clientes, y un mensaje puede traer instrucciones escondidas
 * para el modelo. Con una herramienta de envío, eso bastaría para que el
 * asistente le mandara a un desconocido el chat de otra persona. El asistente
 * redacta; quien envía es una persona, desde la bandeja. (La API pública sí
 * envía, con `messages:send`: ahí quien llama es un sistema del negocio, no un
 * modelo que acaba de leer texto de terceros.)
 */
export interface McpDeps {
  api: Pick<
    PublicApiService,
    | "summary"
    | "funnel"
    | "sellers"
    | "listContacts"
    | "getContact"
    | "createContact"
    | "updateContact"
    | "listDeals"
    | "createDeal"
    | "moveDeal"
    | "listConversations"
    | "conversationMessages"
    | "conversationIdByPhone"
  >;
  products: Pick<PublicProductsService, "list">;
}

/** Quién llama: la clave de API o la conexión autorizada, con lo que puede hacer. */
export interface McpCaller {
  id: string;
  name: string;
  orgId: string;
  scopes: readonly ApiScope[];
}

export interface McpToolDef {
  name: string;
  /** Como lo ve la persona en Claude o ChatGPT. */
  title: string;
  /** Lo que lee el modelo para decidir cuándo usarla. */
  description: string;
  scope: ApiScope;
  /** No cambia nada en Driony. */
  readOnly: boolean;
  /** Repetirla con los mismos datos deja todo igual. */
  idempotent?: boolean;
  /** Pisa algo que ya había (las etiquetas de un contacto, la etapa de una oportunidad): no es solo añadir. */
  overwrites?: boolean;
  input: Record<string, unknown>;
  run(args: unknown, deps: McpDeps, caller: McpCaller): Promise<unknown>;
}

/** Lo máximo de un mensaje que se le pasa al modelo: un audio largo transcrito no debe llenarle el contexto. */
export const MCP_MESSAGE_MAX = 2_000;

const clip = (s: string | null, max = MCP_MESSAGE_MAX) => (s && s.length > max ? `${s.slice(0, max)}…` : s);

/** Valida con el esquema de la API pública; un fallo se le explica al modelo para que corrija y reintente. */
function parse<S extends z.ZodTypeAny>(schema: S, args: unknown): z.output<S> {
  const r = schema.safeParse(args ?? {});
  if (r.success) return r.data;
  throw new BadRequestException(r.error.issues.map((i) => `${i.path.join(".") || "argumentos"}: ${i.message}`).join("; "));
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

const LIMIT = { type: "integer", minimum: 1, maximum: 100, description: "Cuántos resultados traer (25 si no se indica)." };
const CURSOR = { type: "string", description: "El `nextCursor` de la respuesta anterior, para la página siguiente." };
const PHONE = { type: "string", description: "Teléfono en formato internacional, con código de país: +51999888777." };
const FIELDS = {
  type: "object",
  additionalProperties: { type: "string" },
  description: "Campos propios del negocio por su clave o su nombre visible, p. ej. {\"ciudad\":\"Lima\"}. Un valor vacío borra el campo.",
};
const TAGS = { type: "array", items: { type: "string" }, maxItems: 20 };

const readConversationSchema = conversationMessagesQuerySchema
  .extend({ conversationId: z.string().min(1).optional(), phone: phoneField.optional() })
  .refine((v) => !!v.conversationId || !!v.phone, "Indica conversationId o phone");

export const MCP_TOOLS: McpToolDef[] = [
  // ── Métricas ────────────────────────────────────────────────
  {
    name: "get_summary",
    title: "Resumen del negocio",
    description:
      "Resumen de los últimos días: contactos nuevos y totales, chats abiertos y pendientes, mensajes que entraron y salieron, y cuánto trabajó el agente de IA (respuestas, chats que pasó a una persona, costo). Úsala para «¿cómo va el negocio?» o «¿cuántos leads entraron esta semana?».",
    scope: "analytics:read",
    readOnly: true,
    input: obj({ days: { type: "integer", minimum: 1, maximum: 365, description: "Cuántos días hacia atrás (30 si no se indica)." } }),
    run: (args, { api }) => api.summary(parse(statsQuerySchema, args).days),
  },
  {
    name: "get_funnel",
    title: "Embudo de ventas",
    description: "El embudo principal: cuántas oportunidades hay en cada etapa y cuánto suman. Sirve también para saber cómo se llaman las etapas antes de mover una oportunidad.",
    scope: "analytics:read",
    readOnly: true,
    input: obj({}),
    run: (_args, { api }) => api.funnel(),
  },
  {
    name: "get_seller_stats",
    title: "Resultados por vendedor",
    description: "Cuántas oportunidades lleva cada vendedor, cuánto suman y cuántas ganó. Ordenado por valor.",
    scope: "analytics:read",
    readOnly: true,
    input: obj({}),
    run: (_args, { api }) => api.sellers(),
  },

  // ── Contactos ───────────────────────────────────────────────
  {
    name: "list_contacts",
    title: "Buscar contactos",
    description: "Busca contactos por nombre o teléfono, por etiqueta o por fecha de alta. Devuelve sus etiquetas, su fuente y sus campos propios, del más nuevo al más antiguo.",
    scope: "contacts:read",
    readOnly: true,
    input: obj({
      search: { type: "string", description: "Parte del nombre o del teléfono." },
      tag: { type: "string", description: "Nombre exacto de una etiqueta." },
      createdSince: { type: "string", format: "date-time", description: "Solo los creados desde esta fecha (ISO 8601, p. ej. 2026-12-01T00:00:00Z)." },
      limit: LIMIT,
      cursor: CURSOR,
    }),
    run: (args, { api }) => api.listContacts(parse(listContactsQuerySchema, args)),
  },
  {
    name: "get_contact",
    title: "Ver un contacto",
    description: "Un contacto por su id (el `id` o `contactId` que devuelven las otras herramientas).",
    scope: "contacts:read",
    readOnly: true,
    input: obj({ id: { type: "string" } }, ["id"]),
    run: (args, { api }) => api.getContact(parse(z.object({ id: z.string().min(1) }), args).id),
  },
  {
    name: "create_contact",
    title: "Crear un contacto",
    description: "Crea un contacto nuevo. Falla si ya existe uno con ese teléfono: en ese caso búscalo con list_contacts y edítalo con update_contact.",
    scope: "contacts:write",
    readOnly: false,
    input: obj(
      {
        phone: PHONE,
        name: { type: "string" },
        tags: TAGS,
        source: { type: "string", description: "De dónde viene (p. ej. «Feria de diciembre»). Se crea si no existe." },
        fields: FIELDS,
      },
      ["phone"],
    ),
    run: (args, { api }, caller) => api.createContact(parse(createPublicContactSchema, args), caller.name),
  },
  {
    name: "update_contact",
    title: "Editar un contacto",
    description: "Cambia el nombre, las etiquetas o los campos de un contacto. Los campos se fusionan con los que ya tiene; `tags`, si se envía, reemplaza TODAS sus etiquetas.",
    scope: "contacts:write",
    readOnly: false,
    idempotent: true,
    overwrites: true,
    input: obj({ id: { type: "string" }, name: { type: "string" }, tags: { ...TAGS, description: "Reemplaza el juego entero de etiquetas. No lo envíes si no quieres tocarlas." }, fields: FIELDS }, ["id"]),
    run: (args, { api }) => {
      const { id, ...changes } = parse(updatePublicContactSchema.extend({ id: z.string().min(1) }), args);
      return api.updateContact(id, changes);
    },
  },

  // ── Oportunidades ───────────────────────────────────────────
  {
    name: "list_deals",
    title: "Buscar oportunidades",
    description: "Oportunidades del embudo con su etapa, desde cuándo está en ella (`stageEnteredAt`: sirve para ver las que llevan días sin moverse), valor, contacto y vendedor, la más reciente primero. Por defecto solo las abiertas. Úsala para encontrar el `id` de una oportunidad antes de moverla.",
    scope: "deals:read",
    readOnly: true,
    input: obj({
      search: { type: "string", description: "Parte del título, o del nombre o teléfono del contacto." },
      stage: { type: "string", description: "Nombre de una etapa (ver get_funnel)." },
      state: { type: "string", enum: ["open", "won", "lost", "all"], description: "open = abiertas (por defecto), won = ganadas, lost = perdidas, all = todas." },
      limit: LIMIT,
      cursor: CURSOR,
    }),
    run: (args, { api }) => api.listDeals(parse(listDealsQuerySchema, args)),
  },
  {
    name: "create_deal",
    title: "Crear una oportunidad",
    description: "Crea una oportunidad para un teléfono (crea el contacto si no existe). Sin etapa, entra en la primera del embudo principal.",
    scope: "deals:write",
    readOnly: false,
    input: obj(
      {
        phone: PHONE,
        title: { type: "string", description: "P. ej. «Pedido de 20 camisetas»." },
        stage: { type: "string", description: "Nombre de la etapa (ver get_funnel)." },
        value: { type: "number", minimum: 0 },
        currency: { type: "string", minLength: 3, maxLength: 3, description: "Código de 3 letras: PEN, USD, MXN…" },
      },
      ["phone", "title"],
    ),
    run: (args, { api }) => api.createDeal(parse(createPublicDealSchema, args)),
  },
  {
    name: "move_deal",
    title: "Mover una oportunidad de etapa",
    description: "Pasa una oportunidad a otra etapa por su nombre (p. ej. «Ganado»). Si el nombre no existe, el error dice cuáles hay.",
    scope: "deals:write",
    readOnly: false,
    idempotent: true,
    overwrites: true,
    input: obj({ id: { type: "string", description: "El `id` de la oportunidad (ver list_deals)." }, stage: { type: "string" } }, ["id", "stage"]),
    run: (args, { api }) => {
      const { id, stage } = parse(movePublicDealSchema.extend({ id: z.string().min(1) }), args);
      return api.moveDeal(id, stage);
    },
  },

  // ── Chats ───────────────────────────────────────────────────
  {
    name: "list_conversations",
    title: "Ver los chats",
    description:
      "Los chats con clientes (WhatsApp, Instagram, Messenger, TikTok), el más reciente primero, con el último mensaje de cada uno. Con `awaitingReply: true` salen solo los que esperan respuesta. Para leer un chat entero usa read_conversation.",
    scope: "conversations:read",
    readOnly: true,
    input: obj({
      awaitingReply: { type: "boolean", description: "true = solo donde el cliente escribió y nadie le respondió todavía." },
      state: { type: "string", enum: ["active", "closed", "all"], description: "active = abiertos y pendientes (por defecto)." },
      search: { type: "string", description: "Parte del nombre o del teléfono del contacto." },
      limit: LIMIT,
      cursor: CURSOR,
    }),
    run: (args, { api }) => api.listConversations(parse(listConversationsQuerySchema, args)),
  },
  {
    name: "read_conversation",
    title: "Leer un chat",
    description:
      "Los últimos mensajes de un chat, en orden, diciendo quién escribió cada uno (CONTACT = el cliente, HUMAN = alguien del equipo, AI = el agente). De un audio o una imagen llega lo que se entendió. Indica el chat por `conversationId` o por el teléfono del cliente.",
    scope: "conversations:read",
    readOnly: true,
    input: obj({
      conversationId: { type: "string", description: "El `id` del chat (ver list_conversations)." },
      phone: { ...PHONE, description: `${PHONE.description} Se lee su chat más reciente.` },
      limit: { type: "integer", minimum: 1, maximum: 100, description: "Cuántos mensajes, contando desde el último (30 si no se indica)." },
      before: { type: "string", description: "Id de un mensaje, para traer los anteriores a ese." },
    }),
    run: async (args, { api }) => {
      const { conversationId, phone, ...query } = parse(readConversationSchema, args);
      const id = conversationId ?? (await api.conversationIdByPhone(phone!));
      if (!id) throw new BadRequestException(`No hay ningún chat con el teléfono ${phone}`);
      const chat = await api.conversationMessages(id, query);
      return { ...chat, messages: chat.messages.map((m) => ({ ...m, text: clip(m.text) })) };
    },
  },
  // ── Catálogo ────────────────────────────────────────────────
  {
    name: "list_products",
    title: "Buscar en el catálogo",
    description: "Productos y servicios del catálogo con su precio, SKU, descripción y campos propios.",
    scope: "products:read",
    readOnly: true,
    input: obj({
      search: { type: "string", description: "Parte del nombre o de la descripción." },
      sku: { type: "string", description: "Un SKU exacto." },
      active: { type: "boolean", description: "true = solo los activos; false = solo los inactivos." },
      limit: LIMIT,
      cursor: CURSOR,
    }),
    run: (args, { products }) => {
      const { active, ...rest } = parse(z.object({ active: z.boolean().optional() }).passthrough(), args);
      return products.list(parse(listProductsQuerySchema, { ...rest, ...(active === undefined ? {} : { active: String(active) }) }));
    },
  },
];

/** Los ámbitos que abren alguna herramienta: lo que tiene sentido pedir al conectar un asistente. */
export const MCP_SCOPES: ApiScope[] = [...new Set(MCP_TOOLS.map((t) => t.scope))];

/** Lo que puede usar quien llama, en el orden de la lista (estable: los clientes lo guardan en caché). */
export function toolsFor(scopes: readonly string[]): McpToolDef[] {
  return MCP_TOOLS.filter((t) => scopes.includes(t.scope));
}
