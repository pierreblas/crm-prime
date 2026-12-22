import { z } from "zod";
import { isValidPhone, normalizePhone } from "../phone.js";

// Por qué vía entró el contacto al CRM (distinto de la fuente comercial).
export const contactOrigins = [
  "ad",
  "whatsapp",
  "webhook",
  "manual",
  "import",
  "call", // llamada telefónica entrante
  "messenger", // escribió a la página de Facebook
  "instagram", // escribió por Instagram
  "tiktok", // escribió por TikTok
] as const;
export type ContactOrigin = (typeof contactOrigins)[number];

export const contactOriginLabels: Record<ContactOrigin, string> = {
  ad: "Anuncio",
  whatsapp: "WhatsApp",
  webhook: "Webhook / API",
  manual: "Alta manual",
  import: "Importado",
  call: "Llamada",
  messenger: "Messenger",
  instagram: "Instagram",
  tiktok: "TikTok",
};

// Teléfono normalizado a E.164 en la propia validación: da igual que llegue
// con espacios, con 00 o sin "+", siempre se guarda igual.
export const phoneField = z
  .string()
  .min(6)
  .max(24)
  .transform(normalizePhone)
  .refine(isValidPhone, "Teléfono inválido: usa formato internacional (+34600111222)");

// Contacto enriquecido para la sección de Contactos (directorio).
export const contactListItemSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  // El número o, si escribe con usuario de WhatsApp sin compartirlo, su identificador (ver phoneLabel).
  phone: z.string(),
  /** Su usuario de WhatsApp («tienda.ana»), si tiene. */
  waUsername: z.string().nullable().default(null),
  optIn: z.boolean(),
  lastMessageAt: z.string().nullable(),
  createdAt: z.string(),
  tags: z.array(z.object({ name: z.string(), color: z.string().nullable() })),
  source: z
    .object({ id: z.string(), name: z.string(), color: z.string().nullable() })
    .nullable(),
  // Procedencia técnica: qué API/pantalla creó el contacto.
  origin: z.enum(contactOrigins).catch("manual"),
  originDetail: z.string().nullable(),
  // Atribución de marketing, separada de los campos de negocio: los utm_*
  // capturados y el anuncio que abrió la conversación, si vino de uno.
  attribution: z.object({
    utms: z.record(z.string()),
    /** Los de la última vez que llegó por una campaña, si fue otra; vacío si solo vino una vez. */
    lastUtms: z.record(z.string()).default({}),
    ad: z
      .object({
        sourceId: z.string().nullable(),
        headline: z.string().nullable(),
        body: z.string().nullable(),
        sourceUrl: z.string().nullable(),
        ctwaClid: z.string().nullable(),
      })
      .nullable(),
  }),
  // Valores de campos personalizados (key → valor).
  fields: z.record(z.string()).default({}),
  // País deducido del prefijo del teléfono, y la moneda con la que se le
  // cotiza: la fijada a mano (currencyOverride) o la de su país.
  country: z.object({ code: z.string(), name: z.string() }).nullable().default(null),
  currency: z.string().nullable().default(null),
  currencyOverride: z.string().nullable().default(null),
});
export type ContactListItem = z.infer<typeof contactListItemSchema>;

/** Contactos por página en la sección Contactos (el primero es el de siempre). */
export const CONTACT_PAGE_SIZES = [50, 100, 200] as const;

/** Una página del directorio de contactos. */
export interface ContactDirectoryPage {
  items: ContactListItem[];
  /** Cuántos coinciden con la búsqueda, contando todas las páginas. */
  total: number;
  /** La que se devolvió: si se pidió una que ya no existe, la última. */
  page: number;
  pageSize: number;
}

// Editar datos básicos de un contacto (+ campos personalizados).
export const updateContactSchema = z.object({
  name: z.string().max(160).nullable().optional(),
  optIn: z.boolean().optional(),
  fields: z.record(z.string()).optional(), // se fusionan en metadata
  // Moneda fija para este contacto; null vuelve a la de su país.
  currency: z
    .string()
    .length(3)
    .transform((v) => v.toUpperCase())
    .nullable()
    .optional(),
});
export type UpdateContactInput = z.infer<typeof updateContactSchema>;

// Etiquetas de un contacto, como conjunto completo: lo que no venga se quita
// y lo que no exista se crea. Así la bandeja manda el estado final y no una
// lista de altas y bajas.
export const setContactTagsSchema = z.object({
  tags: z.array(z.string().trim().min(1).max(60)).max(30),
});
export type SetContactTagsInput = z.infer<typeof setContactTagsSchema>;
export const contactTagsDtoSchema = z.array(
  z.object({ id: z.string(), name: z.string(), color: z.string().nullable() }),
);
export type ContactTagsDto = z.infer<typeof contactTagsDtoSchema>;

// ── Campos personalizados (definiciones) ─────────────────────
export const customFieldTypes = ["text", "number", "date", "select"] as const;
export type CustomFieldType = (typeof customFieldTypes)[number];

/** Dónde vive un campo: en la persona («contact») o en su lead, la oportunidad («deal»). */
export const fieldEntities = ["contact", "deal"] as const;
export type FieldEntity = (typeof fieldEntities)[number];

export const customFieldDtoSchema = z.object({
  id: z.string(),
  key: z.string(),
  label: z.string(),
  type: z.enum(customFieldTypes),
  options: z.array(z.string()),
  order: z.number(),
  entity: z.enum(fieldEntities).default("contact"),
});
export type CustomFieldDto = z.infer<typeof customFieldDtoSchema>;

export const createCustomFieldSchema = z.object({
  label: z.string().min(1).max(80),
  /** Clave para la API y la importación. Si no se indica, sale del nombre. No cambia después. */
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "La clave solo puede llevar minúsculas, números y _ (y empezar por letra)").optional(),
  type: z.enum(customFieldTypes).default("text"),
  options: z.array(z.string()).default([]),
  /** Del contacto (la persona) o del lead (ese interés). No cambia después. */
  entity: z.enum(fieldEntities).default("contact"),
});
export type CreateCustomFieldInput = z.infer<typeof createCustomFieldSchema>;

export const updateCustomFieldSchema = z.object({
  label: z.string().min(1).max(80).optional(),
  options: z.array(z.string()).optional(),
  order: z.number().int().optional(),
});
export type UpdateCustomFieldInput = z.infer<typeof updateCustomFieldSchema>;

// Crear un contacto manualmente.
export const createContactSchema = z.object({
  name: z.string().max(160).nullable().default(null),
  phone: phoneField,
  sourceId: z.string().nullable().default(null),
});
export type CreateContactInput = z.infer<typeof createContactSchema>;

// ── Eliminar contactos ──────────────────────────────────────
// Se borran con todo lo suyo (chats, oportunidades, citas, correos): así está
// la base. Antes de confirmar se enseña cuánto es, con la misma consulta.
export const CONTACT_DELETE_MAX = 500;
export const deleteContactsSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(CONTACT_DELETE_MAX),
});
export type DeleteContactsInput = z.infer<typeof deleteContactsSchema>;

export const contactDeleteImpactSchema = z.object({
  contacts: z.number(),
  conversations: z.number(),
  messages: z.number(),
  deals: z.number(),
  bookings: z.number(),
  emails: z.number(),
});
export type ContactDeleteImpact = z.infer<typeof contactDeleteImpactSchema>;
export const deleteContactsResultSchema = z.object({ deleted: z.number() });
export type DeleteContactsResult = z.infer<typeof deleteContactsResultSchema>;

/**
 * El aviso antes de eliminar: «Se eliminarán 3 contactos junto con 5 chats
 * (420 mensajes) y 2 oportunidades. …». Lo que no hay no se nombra.
 */
export function describeContactDeletion(i: ContactDeleteImpact): string {
  const n = (v: number) => v.toLocaleString("es");
  const one = i.contacts === 1;
  const parts: string[] = [];
  if (i.conversations) {
    const chats = `${n(i.conversations)} chat${i.conversations === 1 ? "" : "s"}`;
    parts.push(i.messages ? `${chats} (${n(i.messages)} mensaje${i.messages === 1 ? "" : "s"})` : chats);
  }
  if (i.deals) parts.push(`${n(i.deals)} oportunidad${i.deals === 1 ? "" : "es"}`);
  if (i.bookings) parts.push(`${n(i.bookings)} cita${i.bookings === 1 ? "" : "s"}`);
  if (i.emails) parts.push(`${n(i.emails)} correo${i.emails === 1 ? "" : "s"}`);
  const what = one ? "Se eliminará el contacto" : `Se eliminarán ${n(i.contacts)} contactos`;
  const extra = parts.length
    ? ` junto con ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} y ${parts[parts.length - 1]}` : parts[0]}.`
    : one
      ? ". No tiene chats ni oportunidades."
      : ". No tienen chats ni oportunidades.";
  const back = one ? "Si vuelve a escribir, llegará como contacto nuevo." : "Si alguno vuelve a escribir, llegará como contacto nuevo.";
  return `${what}${extra} No se puede deshacer. ${back}`;
}
