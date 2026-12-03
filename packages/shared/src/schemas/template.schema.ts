import { z } from "zod";

// Plantillas de WhatsApp (message templates de Meta).
// Estructura y límites según la documentación de componentes de Meta:
// HEADER (texto, imagen, video, documento o ubicación) + BODY + FOOTER + BUTTONS.

export const templateStatuses = [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "PAUSED",
  "DISABLED",
  "IN_APPEAL",
  "PENDING_DELETION",
] as const;
export type TemplateStatusValue = (typeof templateStatuses)[number];

export const templateCategories = [
  "MARKETING",
  "UTILITY",
  "AUTHENTICATION",
] as const;
export type TemplateCategory = (typeof templateCategories)[number];

export const headerFormats = [
  "TEXT",
  "IMAGE",
  "VIDEO",
  "DOCUMENT",
  "LOCATION",
] as const;
export type HeaderFormat = (typeof headerFormats)[number];

/** Formatos de encabezado que llevan un archivo. */
export const mediaHeaderFormats = ["IMAGE", "VIDEO", "DOCUMENT"] as const;
export type MediaHeaderFormat = (typeof mediaHeaderFormats)[number];

// Variable de la plantilla: posicional ({{1}}, {{2}}…) o, en las creadas en
// Meta con variables con nombre, `name` ({{nombre}}); `index` es su orden.
export const templateVariableSchema = z.object({
  index: z.number().int().min(1),
  label: z.string(),
  name: z.string().optional(),
});
export type TemplateVariable = z.infer<typeof templateVariableSchema>;

// ── Encabezado ───────────────────────────────────────────────
export const templateHeaderSchema = z.discriminatedUnion("format", [
  z.object({
    format: z.literal("TEXT"),
    // Máximo 60 caracteres y como mucho UNA variable.
    text: z.string().min(1).max(60),
    example: z.string().max(60).optional(),
  }),
  z.object({
    format: z.literal("IMAGE"),
    // Ejemplo que Meta exige al crear la plantilla (referencia de storage).
    example: z.string().optional(),
  }),
  z.object({ format: z.literal("VIDEO"), example: z.string().optional() }),
  z.object({ format: z.literal("DOCUMENT"), example: z.string().optional() }),
  z.object({ format: z.literal("LOCATION") }),
]);
export type TemplateHeader = z.infer<typeof templateHeaderSchema>;

export type MediaHeader = Extract<TemplateHeader, { format: "IMAGE" | "VIDEO" | "DOCUMENT" }>;
/** Encabezado con archivo: sin él, Meta rechaza el envío (#132012). */
export function isMediaHeader(header: TemplateHeader | null | undefined): header is MediaHeader {
  return header?.format === "IMAGE" || header?.format === "VIDEO" || header?.format === "DOCUMENT";
}

/** El archivo que sale si en el envío no se elige otro (el de la plantilla). */
export const setHeaderMediaSchema = z.object({ mediaUrl: z.string().min(1).max(300) });
export type SetHeaderMediaInput = z.infer<typeof setHeaderMediaSchema>;

// ── Formulario de WhatsApp (WhatsApp Flows) ─────────────────
// Un formulario de una pantalla que se abre dentro de WhatsApp desde un botón
// de la plantilla. Driony lo arma, lo publica en Meta y engancha el botón.
// Límites de los componentes de Flow JSON (TextInput 20, DatePicker 40,
// RadioButtonsGroup/CheckboxGroup 30 y de 1 a 20 opciones de 30, Footer 35).

export const waFormFieldTypes = [
  "text",
  "textarea",
  "email",
  "phone",
  "number",
  "date",
  "choice",
  "choices",
] as const;
export type WaFormFieldType = (typeof waFormFieldTypes)[number];

/** Largo máximo de la pregunta según el tipo de campo (lo fija Meta). */
export const WA_FORM_LABEL_MAX: Record<WaFormFieldType, number> = {
  text: 20,
  textarea: 20,
  email: 20,
  phone: 20,
  number: 20,
  date: 40,
  choice: 30,
  choices: 30,
};
export const WA_FORM_OPTION_MAX = 30;
export const WA_FORM_MAX_OPTIONS = 20;
export const WA_FORM_MAX_FIELDS = 20;

export const waFormFieldSchema = z.object({
  /** Nombre interno del campo en el formulario de Meta: minúsculas, números y _. */
  id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  type: z.enum(waFormFieldTypes),
  label: z.string().trim().min(1).max(40),
  required: z.boolean().default(true),
  /** Solo en «choice» (una opción) y «choices» (varias). */
  options: z.array(z.string().trim().min(1).max(WA_FORM_OPTION_MAX)).max(WA_FORM_MAX_OPTIONS).optional(),
});
export type WaFormField = z.infer<typeof waFormFieldSchema>;

export const waFormSchema = z.object({
  /** Título de la pantalla, arriba del formulario. */
  title: z.string().trim().min(1).max(30),
  /** Texto opcional antes de las preguntas. */
  intro: z.string().trim().max(300).nullable().default(null),
  fields: z.array(waFormFieldSchema).min(1).max(WA_FORM_MAX_FIELDS),
  /** Texto del botón de enviar del formulario. */
  submitLabel: z.string().trim().min(1).max(35),
});
export type WaForm = z.infer<typeof waFormSchema>;

/** Lo que Meta no aceptaría de un formulario, dicho en palabras; null si está bien. */
export function validateWaForm(form: WaForm): string | null {
  if (!form.title.trim()) return "Ponle un título al formulario";
  if (!form.fields.length) return "El formulario necesita al menos una pregunta";
  if (form.fields.length > WA_FORM_MAX_FIELDS) return `Máximo ${WA_FORM_MAX_FIELDS} preguntas por formulario`;
  if (!form.submitLabel.trim()) return "Falta el texto del botón de enviar";
  if (form.submitLabel.trim().length > 35) return "El botón de enviar admite hasta 35 caracteres";
  const ids = new Set<string>();
  for (const [i, f] of form.fields.entries()) {
    const n = i + 1;
    if (!f.label.trim()) return `Escribe la pregunta ${n}`;
    const max = WA_FORM_LABEL_MAX[f.type];
    if (f.label.trim().length > max) return `La pregunta ${n} admite hasta ${max} caracteres en este tipo de campo`;
    if (ids.has(f.id)) return `La pregunta ${n} repite el nombre interno de otra`;
    ids.add(f.id);
    if (f.type === "choice" || f.type === "choices") {
      const options = (f.options ?? []).map((o) => o.trim()).filter(Boolean);
      if (options.length < 2) return `La pregunta ${n} necesita al menos 2 opciones`;
      if (options.length > WA_FORM_MAX_OPTIONS) return `La pregunta ${n} admite hasta ${WA_FORM_MAX_OPTIONS} opciones`;
      if (options.some((o) => o.length > WA_FORM_OPTION_MAX)) return `Las opciones de la pregunta ${n} admiten hasta ${WA_FORM_OPTION_MAX} caracteres`;
      if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return `La pregunta ${n} repite una opción`;
    }
  }
  return null;
}

/** Nombre interno de un campo a partir de su pregunta: «¿Qué día?» → «que_dia». */
export function waFormFieldId(label: string, taken: string[] = []): string {
  const base =
    label
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/^(\d)/, "c_$1")
      .slice(0, 30) || "campo";
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}_${i}`;
  return id;
}

/**
 * El `flow_token` que Driony pone al enviar una plantilla con formulario: con
 * él, la respuesta que llega se escribe con las preguntas tal como se armaron.
 */
export function templateFlowToken(templateId: string): string {
  return `drt:${templateId}`;
}
export function templateIdFromFlowToken(token: unknown): string | null {
  return typeof token === "string" && token.startsWith("drt:") && token.length > 4 ? token.slice(4) : null;
}

// ── Botones ──────────────────────────────────────────────────
export const templateButtonSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("QUICK_REPLY"),
    text: z.string().min(1).max(25),
  }),
  z.object({
    type: z.literal("URL"),
    text: z.string().min(1).max(25),
    // Puede terminar en {{1}}: sufijo dinámico que se completa al enviar.
    url: z.string().url().max(2000),
    example: z.string().max(2000).optional(),
  }),
  z.object({
    type: z.literal("PHONE_NUMBER"),
    text: z.string().min(1).max(25),
    phoneNumber: z.string().min(5).max(20),
  }),
  z.object({
    type: z.literal("COPY_CODE"),
    example: z.string().min(1).max(20),
  }),
  z.object({
    type: z.literal("FLOW"),
    text: z.string().min(1).max(25),
    /** El formulario publicado en Meta: lo pone Driony al crear la plantilla, o viene de Meta. */
    flowId: z.string().max(40).nullable().default(null),
    /** El formulario armado en Driony; null si se hizo en el editor de Meta. */
    form: waFormSchema.nullable().default(null),
  }),
]);
export type TemplateButton = z.infer<typeof templateButtonSchema>;

/** Límites de Meta: 10 botones, 2 de URL, 1 de teléfono, 1 de copiar código y 1 de formulario. */
export function validateButtons(buttons: TemplateButton[]): string | null {
  if (buttons.length > 10) return "Máximo 10 botones";
  const count = (type: TemplateButton["type"]) =>
    buttons.filter((b) => b.type === type).length;
  if (count("URL") > 2) return "Máximo 2 botones de URL";
  if (count("PHONE_NUMBER") > 1) return "Máximo 1 botón de teléfono";
  if (count("COPY_CODE") > 1) return "Máximo 1 botón de copiar código";
  if (count("FLOW") > 1) return "Máximo 1 botón de formulario";
  for (const b of buttons) {
    if (b.type !== "FLOW") continue;
    if (!b.form && !b.flowId) return "Arma el formulario del botón «Abrir formulario»";
    if (b.form) {
      const problem = validateWaForm(b.form);
      if (problem) return problem;
    }
  }
  return null;
}

// ── Carrusel (media card carousel) ───────────────────────────
// Texto arriba y de 2 a 10 tarjetas que se deslizan. Cada tarjeta: imagen o
// video, texto opcional de 160 y hasta 2 botones (respuesta, web o llamar).
// Meta: solo Marketing, y todas las tarjetas con los mismos componentes.

export const CAROUSEL_MIN_CARDS = 2;
export const CAROUSEL_MAX_CARDS = 10;
export const CAROUSEL_CARD_TEXT_MAX = 160;
export const carouselButtonTypes = ["QUICK_REPLY", "URL", "PHONE_NUMBER"] as const;

export const templateCardSchema = z.object({
  header: z.object({
    format: z.enum(["IMAGE", "VIDEO"]),
    /** El archivo de la tarjeta (referencia de storage): sale en cada envío. */
    example: z.string().optional(),
  }),
  body: z.string().max(CAROUSEL_CARD_TEXT_MAX).nullable().default(null),
  buttons: z.array(templateButtonSchema).max(2).default([]),
});
export type TemplateCard = z.infer<typeof templateCardSchema>;

/** Lo que tienen que compartir todas las tarjetas, en una cadena comparable. */
function cardShape(card: TemplateCard): string {
  // Lo que deben compartir: «con texto» es la caja, aunque aún esté vacía.
  return [card.header.format, card.body !== null ? "texto" : "", card.buttons.map((b) => b.type).join(",")].join("|");
}

/** Reglas de Meta para el carrusel; null si está bien o si no es un carrusel. */
export function validateCarousel(t: {
  category: TemplateCategory;
  header: TemplateHeader | null;
  footer: string | null;
  buttons: TemplateButton[];
  cards: TemplateCard[] | null;
}): string | null {
  const cards = t.cards;
  if (!cards) return null;
  if (t.category !== "MARKETING") return "El carrusel solo existe en plantillas de Marketing";
  if (cards.length < CAROUSEL_MIN_CARDS) return `Un carrusel lleva al menos ${CAROUSEL_MIN_CARDS} tarjetas`;
  if (cards.length > CAROUSEL_MAX_CARDS) return `Un carrusel lleva como mucho ${CAROUSEL_MAX_CARDS} tarjetas`;
  if (t.header || t.footer?.trim() || t.buttons.length) {
    return "Un carrusel lleva solo el texto de arriba y las tarjetas: sin encabezado, pie ni botones fuera de ellas";
  }
  const shape = cardShape(cards[0]!);
  for (const [i, card] of cards.entries()) {
    const n = i + 1;
    if (cardShape(card) !== shape) {
      return "Todas las tarjetas deben llevar lo mismo: el mismo tipo de archivo, texto en todas o en ninguna y los mismos botones en el mismo orden";
    }
    if (card.body !== null && !card.body.trim()) return `Escribe el texto de la tarjeta ${n}`;
    if (card.body && card.body.length > CAROUSEL_CARD_TEXT_MAX) return `El texto de la tarjeta ${n} admite hasta ${CAROUSEL_CARD_TEXT_MAX} caracteres`;
    if (card.body?.includes("{{")) return `El texto de la tarjeta ${n} no admite variables`;
    if (card.buttons.length > 2) return `La tarjeta ${n} admite hasta 2 botones`;
    for (const b of card.buttons) {
      if (!(carouselButtonTypes as readonly string[]).includes(b.type)) {
        return "Los botones de las tarjetas pueden ser de respuesta, de ir a una web o de llamar";
      }
      if ("text" in b && !b.text.trim()) return `Escribe lo que dicen los botones de la tarjeta ${n}`;
      if (b.type === "URL" && b.url.includes("{{")) return `El enlace de la tarjeta ${n} no admite variables`;
      if (b.type === "URL" && !/^https?:\/\/[^\s/]+\.[^\s]+$/.test(b.url.trim())) return `Revisa el enlace de la tarjeta ${n} (empieza por https://)`;
      if (b.type === "PHONE_NUMBER" && !/^\+?\d{6,15}$/.test(b.phoneNumber.replace(/[\s-]/g, ""))) {
        return `Revisa el teléfono de la tarjeta ${n} (con código de país, ej. 51987654321)`;
      }
    }
  }
  return null;
}

/**
 * Todo lo que Meta rechazaría de una plantilla antes de mandarla a revisión,
 * en palabras; null si se puede crear.
 */
export function templateProblem(
  t: {
    category: TemplateCategory;
    header: TemplateHeader | null;
    footer: string | null;
    buttons: TemplateButton[];
    cards: TemplateCard[] | null;
  },
  /** Al editar una que ya existe (importada, o creada antes de esta regla), no se le cambia la categoría. */
  opts: { allowAuthentication?: boolean } = {},
): string | null {
  if (t.category === "AUTHENTICATION" && !opts.allowAuthentication) {
    return "Las plantillas de autenticación llevan un texto fijo que pone Meta: créalas en el panel de Meta y luego impórtalas";
  }
  const buttons = validateButtons(t.buttons);
  if (buttons) return buttons;
  if (t.buttons.some((b) => b.type === "FLOW") && t.category !== "MARKETING") {
    return "El botón de formulario solo existe en plantillas de Marketing";
  }
  return validateCarousel(t);
}

// ── Plantilla ────────────────────────────────────────────────
export const templateDtoSchema = z.object({
  id: z.string(),
  waTemplateId: z.string().nullable(),
  name: z.string(),
  language: z.string(),
  category: z.enum(templateCategories),
  status: z.enum(templateStatuses),
  header: templateHeaderSchema.nullable(),
  body: z.string(),
  footer: z.string().nullable(),
  buttons: z.array(templateButtonSchema),
  /** Tarjetas del carrusel; null si es una plantilla normal. */
  cards: z.array(templateCardSchema).nullable(),
  variables: z.array(templateVariableSchema),
  /** Motivo del rechazo que informa Meta. */
  rejectedReason: z.string().nullable(),
  /** true si vino de Meta con partes que Driony no sabe editar ni enviar. */
  readOnly: z.boolean(),
  syncedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type TemplateDto = z.infer<typeof templateDtoSchema>;

/** Se puede elegir en un envío: aprobada por Meta y sin partes que Driony no sepa enviar. */
export function isSendableTemplate(t: Pick<TemplateDto, "status" | "readOnly">): boolean {
  return t.status === "APPROVED" && !t.readOnly;
}

const templateBaseSchema = z.object({
  // Nombre estilo Meta: minúsculas, números y guiones bajos.
  name: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[a-z0-9_]+$/, "Solo minúsculas, números y guiones bajos"),
  language: z.string().min(2).default("es"),
  category: z.enum(templateCategories).default("MARKETING"),
  header: templateHeaderSchema.nullable().default(null),
  body: z.string().min(1).max(1024),
  footer: z.string().max(60).nullable().default(null),
  buttons: z.array(templateButtonSchema).default([]),
  cards: z.array(templateCardSchema).nullable().default(null),
  variables: z.array(templateVariableSchema).default([]),
});

export const createTemplateSchema = templateBaseSchema
  .extend({
    /** Si es true, se crea también en Meta y queda a la espera de aprobación. */
    submitToMeta: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    const problem = templateProblem(v);
    if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem, path: ["buttons"] });
  });
export type CreateTemplateInput = z.infer<typeof createTemplateSchema>;

// Meta no deja cambiar el nombre ni el idioma de una plantilla existente.
export const updateTemplateSchema = templateBaseSchema
  .omit({ name: true, language: true })
  .partial()
  .refine((v) => !v.buttons || validateButtons(v.buttons) === null, {
    message: "Combinación de botones no permitida por Meta",
    path: ["buttons"],
  });
export type UpdateTemplateInput = z.infer<typeof updateTemplateSchema>;

// ── Sincronización con Meta ──────────────────────────────────
export const syncTemplatesResultSchema = z.object({
  imported: z.number(),
  updated: z.number(),
  total: z.number(),
});
export type SyncTemplatesResult = z.infer<typeof syncTemplatesResultSchema>;

// ── Valores al enviar ────────────────────────────────────────
// Cómo se llena cada hueco de la plantilla en un envío concreto.
export const variableSources = [
  "static",
  "contact_name",
  "contact_phone",
] as const;
export type VariableSource = (typeof variableSources)[number];

export const variableValueSchema = z.object({
  index: z.number().int().min(1),
  source: z.enum(variableSources),
  value: z.string().optional(), // si source = static
});
export type VariableValue = z.infer<typeof variableValueSchema>;

/** Relleno de la plantilla: encabezado, cuerpo y botones dinámicos. */
export const templateFillSchema = z.object({
  /** Variables del cuerpo ({{1}}, {{2}}…). */
  body: z.array(variableValueSchema).default([]),
  /** Variable del encabezado de texto (una sola). */
  headerText: variableValueSchema.optional(),
  /** Archivo del encabezado: referencia interna "storage://…" o URL pública. */
  headerMediaUrl: z.string().optional(),
  /** Ubicación del encabezado LOCATION. */
  headerLocation: z
    .object({
      latitude: z.string(),
      longitude: z.string(),
      name: z.string().optional(),
      address: z.string().optional(),
    })
    .optional(),
  /** Sufijo dinámico del botón de URL, por índice de botón. */
  urlButtons: z
    .array(z.object({ index: z.number().int().min(0), value: z.string() }))
    .default([]),
});
export type TemplateFill = z.infer<typeof templateFillSchema>;
