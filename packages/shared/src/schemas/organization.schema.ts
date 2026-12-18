import { z } from "zod";
import { isValidPhone, normalizePhone } from "../phone.js";
import { setupDraftSchema } from "./business-setup.schema.js";
import { adAttributionSchema, metaBrowserSchema } from "./ad-attribution.schema.js";

/**
 * Subdominios que no se pueden registrar como empresa.
 *
 * No es una lista de nombres feos: cada uno rompe algo concreto si se lo queda
 * un cliente. Si alguien registra la empresa "api", `api.driony.com` deja de
 * ser tu API. Si registra "mail", pierdes el correo del dominio.
 *
 * Es más fácil añadir uno mañana que quitárselo a un cliente que ya lo usa, así
 * que la lista peca de larga a propósito.
 */
export const RESERVED_SUBDOMAINS: ReadonlySet<string> = new Set([
  // Infraestructura propia
  "www", "api", "app", "admin", "administrator", "root", "system",
  "dashboard", "panel", "console", "portal",
  // Nombres de la propia categoría: si un cliente registra "crm", se queda
  // con crm.tudominio.com, que es justo donde sueles tener el producto.
  "crm", "inbox", "chat", "bot", "bots", "agent", "agents", "ai",
  // Correo y DNS: quitárselos al dominio principal es difícil de revertir
  "mail", "email", "smtp", "imap", "pop", "pop3", "mx", "ns", "ns1", "ns2",
  "dns", "autodiscover", "autoconfig",
  // Contenido y soporte
  "blog", "docs", "doc", "help", "support", "status", "kb",
  "shop", "store", "pay", "billing", "checkout",
  // Entornos y despliegue
  "dev", "test", "testing", "stage", "staging", "prod", "production",
  "demo", "sandbox", "preview", "beta", "alpha", "local", "localhost",
  // Estáticos y red
  "cdn", "static", "assets", "media", "img", "images", "files", "download",
  "ftp", "vpn", "proxy", "gateway", "git", "ci", "registry",
  // Marca y legales
  // La propia marca (y la anterior): que nadie se haga pasar por oficial.
  "driony", "trimmo", "about", "legal", "privacy", "terms", "security", "abuse",
  "postmaster", "webmaster", "hostmaster", "noc", "soc",
  // Genéricos que confunden
  "account", "accounts", "auth", "login", "signup", "register", "oauth",
  "static1", "www2", "new", "old", "null", "undefined",
]);

/**
 * Subdominios reservados que añade el despliegue, además de la lista fija.
 *
 * Cada instalación tiene los suyos: los que ya está usando para otra cosa. Van
 * por entorno y no en el código porque son de quien despliega, no del
 * proyecto. `RESERVED_SUBDOMAINS_EXTRA="crm,soporte,blog"`.
 */
export function extraReserved(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * Slug de la organización: es una etiqueta DNS, no un nombre bonito.
 *
 * Las reglas salen del DNS, no del gusto:
 * - minúsculas, dígitos y guiones; nada más (RFC 1035)
 * - no puede empezar ni acabar en guión
 * - máximo 63 caracteres, que es el límite de una etiqueta DNS
 * - mínimo 3, para no agotar los cortos ni chocar con reservados
 */
export const orgSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "El subdominio necesita al menos 3 caracteres")
  .max(63, "El subdominio no puede pasar de 63 caracteres")
  .regex(
    /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/,
    "Solo minúsculas, números y guiones; no puede empezar ni acabar en guión",
  )
  .refine((s) => !s.includes("--"), {
    message: "No puede llevar dos guiones seguidos",
  })
  .refine((s) => !RESERVED_SUBDOMAINS.has(s), {
    message: "Ese subdominio está reservado, elige otro",
  });

// ── Confirmar el correo en el alta ───────────────────────────
/** Cifras del código que llega por correo al darse de alta. */
export const SIGNUP_CODE_LENGTH = 6;
/** Lo que vale el código: quien lo pidió tiene la pantalla del alta abierta. */
export const SIGNUP_CODE_MINUTES = 15;
/** Espera entre un código y el siguiente al mismo correo. */
export const SIGNUP_CODE_RESEND_SECONDS = 60;

/** El código tal como lo escribe la gente: se le quitan espacios y guiones al pegarlo. */
export const signupCodeSchema = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, ""))
  .pipe(z.string().regex(new RegExp(`^\\d{${SIGNUP_CODE_LENGTH}}$`), `El código tiene ${SIGNUP_CODE_LENGTH} cifras`));

/** «Mándame el código»: a qué correo y en qué idioma escribirlo. */
export const signupCodeRequestSchema = z.object({
  email: z.string().trim().email().max(200),
  locale: z.enum(["es", "en"]).optional(),
});
export type SignupCodeRequest = z.infer<typeof signupCodeRequestSchema>;

/** Código enviado: cuánto vale y cuándo se puede pedir otro. */
export interface SignupCodeSent {
  email: string;
  expiresInMinutes: number;
  resendInSeconds: number;
}

/**
 * Qué pide el alta en este servidor. Sin correo del sistema (MAIL_SMTP_HOST)
 * no hay cómo mandar el código, y el alta sigue sin ese paso.
 */
export interface SignupOptions {
  emailCode: boolean;
}

/** Lo que se le dice a quien no escribe bien su WhatsApp en el alta. */
export const SIGNUP_PHONE_HINT = "Escribe tu número de WhatsApp completo, por ejemplo +51 987 654 321";
/** Cifras mínimas del WhatsApp del alta, contando el código de país. */
const SIGNUP_PHONE_MIN_DIGITS = 10;

/**
 * El WhatsApp de quien da de alta la empresa, para escribirle y ayudarle a
 * empezar. Se guarda en formato internacional (`+51987654321`), se escriba
 * como se escriba. Obligatorio: a quien se registra y no llega a conectar su
 * número, el correo es lo único que queda, y casi nadie lo contesta.
 */
export const signupPhoneSchema = z
  .string({ required_error: SIGNUP_PHONE_HINT })
  .transform(normalizePhone)
  // Además de tener forma de teléfono, que esté entero: con el código de país, ningún
  // celular de los países que atendemos baja de 11 cifras; con menos de 10 está a medias.
  .refine((v) => isValidPhone(v) && v.length - 1 >= SIGNUP_PHONE_MIN_DIGITS, SIGNUP_PHONE_HINT);

/** Alta de una empresa nueva: crea la organización y su primer administrador. */
export const registerOrgSchema = z.object({
  companyName: z.string().trim().min(2).max(120),
  slug: orgSlugSchema,
  adminName: z.string().trim().min(1).max(120),
  adminEmail: z.string().email(),
  adminPhone: signupPhoneSchema,
  password: z.string().min(8).max(200),
  /**
   * El código que llegó a `adminEmail`. Opcional en el esquema porque sin correo
   * del sistema no hay código; con correo, el servidor no crea nada sin él.
   */
  emailCode: signupCodeSchema.optional(),
  /** Lo armado en el simulador de la landing, si vino de ahí: rellena el asistente de bienvenida. */
  setup: setupDraftSchema.optional(),
  /** De qué anuncio llegó, leído de la cookie de la web: lo guarda la pestaña «Publicidad». */
  attribution: adAttributionSchema.optional(),
  /**
   * El código del enlace con el que llegó, leído de la cookie de la web. Si
   * vale o no lo decide la API: aquí solo se acota el tamaño.
   */
  referralCode: z.string().max(64).optional(),
  /** Su navegador, para la API de conversiones de Meta (no se guarda). */
  browser: metaBrowserSchema.optional(),
});
export type RegisterOrgInput = z.infer<typeof registerOrgSchema>;

/**
 * El alta se rellena en dos pantallas. Cada una valida solo sus campos, con las
 * mismas reglas que el servidor: son recortes del esquema completo, no copias.
 */
export const signupCompanyStepSchema = registerOrgSchema.pick({
  companyName: true,
  slug: true,
});
export const signupAccountStepSchema = registerOrgSchema.pick({
  adminName: true,
  adminEmail: true,
  adminPhone: true,
  password: true,
});

/** Respuesta del alta: dónde tiene que ir el usuario ahora, y cómo entrar. */
export interface RegisterOrgResult {
  orgId: string;
  slug: string;
  /** URL completa del panel de la empresa recién creada. */
  url: string;
  /**
   * Pase de un solo uso y dos minutos de vida para entrar en el subdominio
   * nuevo sin volver a teclear la contraseña. La sesión es una cookie de
   * `acme.driony.com`, y desde `driony.com` no se puede crear: hay que cruzar
   * el dominio, y esto es lo que cruza con él.
   */
  handoffToken: string;
}

/**
 * Sugiere un subdominio a partir del nombre de la empresa.
 *
 * Quita tildes, cambia lo que no sea válido por guiones y recorta. Es solo una
 * sugerencia para la interfaz: la validación de verdad la hace `orgSlugSchema`.
 */
export function suggestSlug(companyName: string): string {
  return companyName
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 63)
    .replace(/-+$/, "");
}
