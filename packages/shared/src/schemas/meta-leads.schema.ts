import { z } from "zod";
import { phoneField, type CustomFieldType } from "./contact.schema.js";

// Formularios de Meta (Lead Ads): páginas conectadas y leads recibidos.
// El token de cada página NUNCA sale de la API: el navegador solo ve ids y
// nombres.

/**
 * Permisos que se piden al conectar con Facebook: ver las páginas, administrar
 * sus webhooks, descargar los leads y (pages_manage_ads) leer los formularios y
 * sus preguntas antes de que llegue ningún lead.
 */
export const META_LEADS_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_metadata",
  "pages_manage_ads",
  "leads_retrieval",
  "ads_management",
].join(",");

/**
 * Lo que se pide al conectar desde las pestañas de Messenger e Instagram. Solo
 * lo que la mensajería usa, porque Meta revisa permiso por permiso y rechaza
 * lo que no ve usarse:
 *
 *  - pages_show_list, pages_read_engagement, pages_manage_metadata: ver las
 *    páginas y suscribirlas a los avisos (webhooks).
 *  - leads_retrieval: al conectar una página también se la suscribe a los
 *    formularios (ya está aprobado en la app).
 *  - pages_messaging: Messenger. instagram_basic + instagram_manage_messages:
 *    los mensajes directos de la cuenta de Instagram de la página.
 *  - business_management: Meta lo exige como dependencia de los anteriores en
 *    las apps que sirven a otras empresas; sin él no aparecen las páginas que
 *    alguien administra a través de un portafolio comercial.
 *
 * Los de anuncios (pages_manage_ads, ads_management) se quedan fuera: son de
 * los formularios (leer sus preguntas y el nombre del anuncio) y se piden en
 * su pestaña. Hasta que Meta apruebe estos en la revisión de la app, solo los
 * puede conceder quien tiene un rol en ella.
 */
export const META_MESSAGING_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_metadata",
  "leads_retrieval",
  "business_management",
  "pages_messaging",
  "instagram_basic",
  "instagram_manage_messages",
].join(",");

/** Los dos canales de mensajería que cuelgan de una página de Facebook. */
export const metaMessagingChannels = ["messenger", "instagram"] as const;
export type MetaMessagingChannel = (typeof metaMessagingChannels)[number];

/** Fuente automática de los leads de formularios cuando la página no elige otra. */
export const META_FORM_SOURCE_NAME = "Formulario de Facebook";

/**
 * A dónde va la respuesta de una pregunta del formulario:
 *  - "std:name" | "std:phone" | "std:email": nombre, teléfono o correo del contacto
 *    (varias preguntas al nombre se juntan: «Nombres» + «Apellidos»);
 *  - "field:<clave>": ese campo personalizado del contacto;
 *  - "deal:<clave>": ese campo del lead (la oportunidad);
 *  - "skip": no se guarda.
 */
export const metaFieldTargetSchema = z
  .string()
  .regex(/^(std:(name|phone|email)|skip|(field|deal):[a-z][a-z0-9_]{0,39})$/, "Destino de campo no válido");

/**
 * Regla de un formulario de la página:
 *  - enabled: si sus leads entran (apagado, se ignoran);
 *  - stage: "page" = la etapa de la página; "none" = sin oportunidad; o el id
 *    de una etapa concreta (de cualquier embudo);
 *  - source: "page" = la fuente de la página; "auto" = «Formulario de
 *    Facebook»; o el id de una fuente;
 *  - tagIds: etiquetas que se suman a las de la página;
 *  - fieldMap: a dónde va cada pregunta, por su clave en Meta. Las que no
 *    están se reparten solas por su nombre (mapMetaLeadFields).
 */
export const metaFormRuleSchema = z.object({
  formId: z.string().min(1).max(64),
  formName: z.string().max(200).default(""),
  enabled: z.boolean().default(true),
  stage: z.string().min(1).max(64).default("page"),
  source: z.string().min(1).max(64).default("page"),
  tagIds: z.array(z.string().max(64)).max(50).default([]),
  fieldMap: z.record(z.string().max(200), metaFieldTargetSchema).default({}),
});
export type MetaFormRule = z.infer<typeof metaFormRuleSchema>;

/** La regla de un formulario sin tocar: entra (salvo que la página diga que los nuevos esperan), y todo como la página. */
export function defaultMetaFormRule(formId: string, formName: string, enabled = true): MetaFormRule {
  return metaFormRuleSchema.parse({ formId, formName, enabled });
}

/** Lee las reglas guardadas (JSON libre) sin fiarse del formato: lo irreconocible se salta. */
export function parseMetaFormRules(raw: unknown): MetaFormRule[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    const p = metaFormRuleSchema.safeParse(r);
    return p.success ? [p.data] : [];
  });
}

export const metaPageDtoSchema = z.object({
  id: z.string(),
  pageId: z.string(),
  name: z.string(),
  isActive: z.boolean(),
  /** Cuándo se suscribió a los avisos de leads. Null = sin suscribir. */
  subscribedAt: z.string().nullable(),
  /** Fuente de sus leads. Null = la automática «Formulario de Facebook». */
  sourceId: z.string().nullable(),
  tagIds: z.array(z.string()),
  createDeal: z.boolean(),
  /** Etapa donde entra la oportunidad de sus leads. Null = primera del embudo predeterminado. */
  dealStageId: z.string().nullable(),
  /** Qué hacer con cada formulario (los que no están aquí siguen a la página). */
  formRules: z.array(metaFormRuleSchema),
  /** Un formulario que no está en las reglas: entra solo (true) o espera a que lo actives (false). */
  newFormsEnter: z.boolean().default(true),
  welcomeTemplateId: z.string().nullable(),
  // ── Mensajería (Messenger e Instagram) ─────────────────────
  /** Los mensajes de Messenger de esta página entran en la bandeja. */
  messengerEnabled: z.boolean().default(false),
  /** Los mensajes directos de su Instagram entran en la bandeja. */
  instagramEnabled: z.boolean().default(false),
  /** Cuenta profesional de Instagram vinculada a la página (se lee de Meta al activarla). */
  instagramId: z.string().nullable().default(null),
  instagramUsername: z.string().nullable().default(null),
  /** Cuándo empezó a recibir mensajes. Null = solo leads. */
  messagingSubscribedAt: z.string().nullable().default(null),
  /** Último problema al enviar o recibir (token caducado, permiso…). */
  messagingError: z.string().nullable().default(null),
  /** Agente de IA que atiende cada canal; null = el predeterminado. */
  messengerBot: z.object({ id: z.string(), name: z.string() }).nullable().default(null),
  instagramBot: z.object({ id: z.string(), name: z.string() }).nullable().default(null),
  /** Embudo al que entran sus conversaciones; null = el predeterminado. */
  messengerPipelineId: z.string().nullable().default(null),
  instagramPipelineId: z.string().nullable().default(null),
  /** Fuente de sus contactos; null = la automática de cada canal. */
  messengerSourceId: z.string().nullable().default(null),
  instagramSourceId: z.string().nullable().default(null),
  leadCount: z.number(),
  pendingCount: z.number(),
  createdAt: z.string(),
});
export type MetaPageDto = z.infer<typeof metaPageDtoSchema>;

/** Un formulario de la página, con su regla y cuántos leads trajo. */
export const metaLeadFormSchema = metaFormRuleSchema.extend({
  /** Estado en Meta (ACTIVE, ARCHIVED…), si Meta deja listarlos. */
  status: z.string().nullable(),
  leadCount: z.number(),
  lastLeadAt: z.string().nullable(),
});
export type MetaLeadFormDto = z.infer<typeof metaLeadFormSchema>;

export const metaLeadFormsResultSchema = z.object({
  forms: z.array(metaLeadFormSchema),
  /**
   * false = Meta no dejó listar los formularios de la página (falta un
   * permiso): solo salen los que ya trajeron algún lead.
   */
  fromMeta: z.boolean(),
});
export type MetaLeadFormsResult = z.infer<typeof metaLeadFormsResultSchema>;

/** Una pregunta del formulario, para elegir a dónde va su respuesta. */
export const metaFormQuestionSchema = z.object({
  /** Nombre de la respuesta en los leads de Meta (la clave de `fieldMap`). */
  key: z.string(),
  label: z.string(),
  /** La última respuesta recibida, de ejemplo. */
  sample: z.string().nullable(),
  /** Tipo de la pregunta en Meta (FULL_NAME, PHONE, EMAIL, CUSTOM, DOB…), si Meta deja leerlo. */
  type: z.string().nullable().default(null),
  /** Opciones de una pregunta de opción múltiple. */
  options: z.array(z.string()).default([]),
});
export type MetaFormQuestion = z.infer<typeof metaFormQuestionSchema>;

export const metaFormQuestionsResultSchema = z.object({
  questions: z.array(metaFormQuestionSchema),
  /** false = Meta no dejó leer el formulario: salen las preguntas de los leads recibidos. */
  fromMeta: z.boolean(),
  /** Las respuestas del último lead recibido, para ver cómo quedaría el contacto. */
  sampleLead: z.array(z.object({ name: z.string(), value: z.string() })).nullable().default(null),
});
export type MetaFormQuestionsResult = z.infer<typeof metaFormQuestionsResultSchema>;

/** Qué tipo de campo del contacto le va a una pregunta de Meta: lista si tiene opciones, fecha si es una fecha, texto si no. */
export function metaQuestionFieldType(q: { type?: string | null; options?: string[] }): CustomFieldType {
  if (q.options?.length) return "select";
  const t = (q.type ?? "").toUpperCase();
  if (t === "DOB" || t === "DATE" || t === "DATE_TIME") return "date";
  return "text";
}

const META_QUESTION_TYPES: Record<string, string> = {
  FULL_NAME: "Nombre completo",
  FIRST_NAME: "Nombre",
  LAST_NAME: "Apellido",
  EMAIL: "Email",
  WORK_EMAIL: "Email del trabajo",
  PHONE: "Teléfono",
  WORK_PHONE_NUMBER: "Teléfono del trabajo",
  CUSTOM: "Texto libre",
  DOB: "Fecha de nacimiento",
  DATE_TIME: "Fecha y hora",
  CITY: "Ciudad",
  STATE: "Estado o región",
  PROVINCE: "Provincia",
  COUNTRY: "País",
  ZIP: "Código postal",
  POST_CODE: "Código postal",
  STREET_ADDRESS: "Dirección",
  GENDER: "Género",
  JOB_TITLE: "Cargo",
  COMPANY_NAME: "Empresa",
  STORE_LOOKUP: "Tienda",
  MARITIAL_STATUS: "Estado civil",
  RELATIONSHIP_STATUS: "Estado civil",
  MILITARY_STATUS: "Situación militar",
  ID_CPF: "CPF",
  ID_AR_DNI: "DNI",
  ID_CL_RUT: "RUT",
  ID_CO_CC: "Cédula",
  ID_EC_CI: "Cédula",
  ID_PE_DNI: "DNI",
  ID_MX_RFC: "RFC",
};

/** Cómo llamar al tipo de una pregunta de Meta en pantalla («Opción múltiple», «Teléfono»…); null si no se sabe. */
export function metaQuestionTypeLabel(q: { type?: string | null; options?: string[] }): string | null {
  if (q.options?.length) return "Opción múltiple";
  if (!q.type) return null;
  return META_QUESTION_TYPES[q.type.toUpperCase()] ?? q.type.replace(/_/g, " ").toLowerCase();
}

/** Página que devuelve Facebook al iniciar sesión, antes de conectarla. */
export const availableMetaPageSchema = z.object({
  pageId: z.string(),
  name: z.string(),
  connected: z.boolean(),
});
export type AvailableMetaPage = z.infer<typeof availableMetaPageSchema>;

export const metaPagesAvailableResultSchema = z.object({
  /** Identificador temporal de la sesión de conexión (caduca en minutos). */
  sessionId: z.string(),
  pages: z.array(availableMetaPageSchema),
});
export type MetaPagesAvailableResult = z.infer<
  typeof metaPagesAvailableResultSchema
>;

export const metaPagesAvailableSchema = z
  .object({
    /** Token de usuario que devuelve el login de Facebook (SDK de JavaScript, respuesta por defecto). */
    accessToken: z.string().min(1).optional(),
    /** Código del login (response_type "code"); se mantiene por compatibilidad. */
    code: z.string().min(1).optional(),
  })
  .refine((v) => !!v.accessToken || !!v.code, { message: "Falta el token o el código de Facebook" });
export type MetaPagesAvailableInput = z.infer<typeof metaPagesAvailableSchema>;

/** Paso intermedio del login: los formularios de las páginas elegidas, para marcar cuáles entran. */
export const metaSessionFormsSchema = z.object({
  sessionId: z.string().min(1),
  pageIds: z.array(z.string()).min(1).max(50),
});
export type MetaSessionFormsInput = z.infer<typeof metaSessionFormsSchema>;

export const metaSessionPageFormsSchema = z.object({
  pageId: z.string(),
  name: z.string(),
  /** Ya estaba conectada: sus formularios salen con lo que tienen configurado. */
  connected: z.boolean(),
  /** false = Meta no dejó listar sus formularios: entrarán todos y se apagan después. */
  fromMeta: z.boolean(),
  newFormsEnter: z.boolean(),
  forms: z.array(
    z.object({
      formId: z.string(),
      formName: z.string(),
      status: z.string().nullable(),
      enabled: z.boolean(),
      leadCount: z.number(),
    }),
  ),
});
export type MetaSessionPageForms = z.infer<typeof metaSessionPageFormsSchema>;
export const metaSessionFormsResultSchema = z.object({ pages: z.array(metaSessionPageFormsSchema) });
export type MetaSessionFormsResult = z.infer<typeof metaSessionFormsResultSchema>;

export const connectMetaPagesSchema = z.object({
  sessionId: z.string().min(1),
  pageIds: z.array(z.string()).min(1),
  /** Desde la pestaña de Messenger o Instagram: encender ese canal en las páginas conectadas. */
  enable: z.enum(metaMessagingChannels).optional(),
  /**
   * Qué formularios de cada página entran: los demás de su lista quedan
   * apagados. Sin esto (o para una página que no está aquí), entran todos.
   */
  forms: z
    .array(z.object({ pageId: z.string().min(1), formIds: z.array(z.string().max(64)).max(300) }))
    .max(50)
    .optional(),
  /** Para esas páginas: si un formulario creado después entra solo o espera a que lo actives. */
  newFormsEnter: z.boolean().optional(),
});
export type ConnectMetaPagesInput = z.infer<typeof connectMetaPagesSchema>;

/** Resultado de importar los leads anteriores de un formulario. */
export const importMetaFormLeadsResultSchema = z.object({
  /** Cuántos guarda Meta todavía (los últimos 90 días). */
  found: z.number(),
  /** Cuántos se pusieron en cola porque no estaban en Driony. */
  queued: z.number(),
  /** Cuántos ya estaban. */
  skipped: z.number(),
});
export type ImportMetaFormLeadsResult = z.infer<typeof importMetaFormLeadsResultSchema>;

export const updateMetaPageSchema = z.object({
  sourceId: z.string().nullable().optional(),
  tagIds: z.array(z.string()).optional(),
  createDeal: z.boolean().optional(),
  dealStageId: z.string().nullable().optional(),
  /** La lista entera de reglas por formulario (reemplaza la anterior). */
  formRules: z.array(metaFormRuleSchema).max(300).optional(),
  newFormsEnter: z.boolean().optional(),
  welcomeTemplateId: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
  // Mensajería: encender o apagar cada canal, y quién lo atiende.
  messengerEnabled: z.boolean().optional(),
  instagramEnabled: z.boolean().optional(),
  messengerBotId: z.string().nullable().optional(),
  instagramBotId: z.string().nullable().optional(),
  messengerPipelineId: z.string().nullable().optional(),
  instagramPipelineId: z.string().nullable().optional(),
  messengerSourceId: z.string().nullable().optional(),
  instagramSourceId: z.string().nullable().optional(),
});
export type UpdateMetaPageInput = z.infer<typeof updateMetaPageSchema>;

// ── Leads recibidos ──────────────────────────────────────────
export const metaLeadStatuses = ["PROCESSED", "NO_PHONE", "ERROR"] as const;
export type MetaLeadStatusValue = (typeof metaLeadStatuses)[number];

export const metaLeadFieldSchema = z.object({
  name: z.string(),
  value: z.string(),
});
export type MetaLeadField = z.infer<typeof metaLeadFieldSchema>;

export const metaLeadDtoSchema = z.object({
  id: z.string(),
  leadgenId: z.string(),
  pageId: z.string(),
  pageName: z.string(),
  formId: z.string().nullable().default(null),
  formName: z.string().nullable(),
  /** Anuncio y campaña del lead, si Meta los da con el token de la página. */
  adName: z.string().nullable().default(null),
  campaignName: z.string().nullable().default(null),
  name: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  status: z.enum(metaLeadStatuses),
  error: z.string().nullable(),
  contactId: z.string().nullable(),
  /** Todas las respuestas del formulario, para poder revisarlas. */
  fields: z.array(metaLeadFieldSchema),
  createdAt: z.string(),
});
export type MetaLeadDto = z.infer<typeof metaLeadDtoSchema>;

/** Convierte en contacto un lead que llegó sin teléfono. */
export const convertMetaLeadSchema = z.object({
  phone: phoneField,
});
export type ConvertMetaLeadInput = z.infer<typeof convertMetaLeadSchema>;

// ── Mapeo de los campos del formulario ───────────────────────
// Nombres estándar de Meta; lo que no encaje se guarda como campo suelto.
const PHONE_KEYS = ["phone_number", "work_phone_number", "telefono", "teléfono", "celular"];
const EMAIL_KEYS = ["email", "work_email", "correo", "correo_electronico"];
const FULL_NAME_KEYS = ["full_name", "nombre_completo", "nombre"];
const FIRST_NAME_KEYS = ["first_name", "nombres"];
const LAST_NAME_KEYS = ["last_name", "apellidos", "apellido"];

const normalize = (s: string) =>
  s.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** A dónde iría solo una pregunta por su nombre: nombre, teléfono, correo o (null) un campo. */
export function metaFieldAutoTarget(name: string): "std:name" | "std:phone" | "std:email" | null {
  const key = normalize(name);
  if (PHONE_KEYS.includes(key)) return "std:phone";
  if (EMAIL_KEYS.includes(key)) return "std:email";
  if ([...FULL_NAME_KEYS, ...FIRST_NAME_KEYS, ...LAST_NAME_KEYS].includes(key)) return "std:name";
  return null;
}

/**
 * Traduce las respuestas del formulario (`field_data` de Meta) a los datos que
 * usa el CRM. Primero lo elegido en `fieldMap` (por formulario, en Ajustes);
 * el resto, por el nombre de la pregunta. Lo que no es teléfono, nombre ni
 * correo se conserva aparte para guardarlo como información extra del contacto.
 */
export function mapMetaLeadFields(
  fields: MetaLeadField[],
  fieldMap: Record<string, string> = {},
): {
  name: string | null;
  phone: string | null;
  email: string | null;
  /** Lo asignado a un campo del contacto y, además, las preguntas sin asignar. */
  extra: Record<string, string>;
  /** Lo asignado a un campo del lead. */
  lead: Record<string, string>;
  /** Nombres de las preguntas sin asignar (están en `extra`): por defecto son del lead. */
  unmapped: string[];
} {
  let phone: string | null = null;
  let email: string | null = null;
  let fullName: string | null = null;
  let firstName: string | null = null;
  let lastName: string | null = null;
  const nameParts: string[] = [];
  const extra: Record<string, string> = {};
  const lead: Record<string, string> = {};
  const unmapped: string[] = [];

  for (const field of fields) {
    const to = fieldMap[field.name];
    const value = field.value.trim();
    if (!to || !value) continue;
    if (to === "std:phone") phone ??= value;
    else if (to === "std:email") email ??= value;
    else if (to === "std:name") nameParts.push(value);
    else if (to.startsWith("field:")) extra[to.slice("field:".length)] = value;
    else if (to.startsWith("deal:")) lead[to.slice("deal:".length)] = value;
  }

  for (const field of fields) {
    if (fieldMap[field.name]) continue;
    const key = normalize(field.name);
    const value = field.value.trim();
    if (!value) continue;

    if (!phone && PHONE_KEYS.includes(key)) phone = value;
    else if (!email && EMAIL_KEYS.includes(key)) email = value;
    else if (!fullName && FULL_NAME_KEYS.includes(key)) fullName = value;
    else if (!firstName && FIRST_NAME_KEYS.includes(key)) firstName = value;
    else if (!lastName && LAST_NAME_KEYS.includes(key)) lastName = value;
    else {
      extra[field.name] = value;
      unmapped.push(field.name);
    }
  }

  const name =
    nameParts.join(" ") ||
    (fullName ?? [firstName, lastName].filter(Boolean).join(" ").trim());

  return { name: name || null, phone, email, extra, lead, unmapped };
}
