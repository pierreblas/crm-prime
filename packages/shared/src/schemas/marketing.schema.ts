import { z } from "zod";
import { adAttributionSchema, metaBrowserSchema } from "./ad-attribution.schema.js";
import { businessTypeSchema } from "./business-setup.schema.js";
import { signupPhoneSchema } from "./organization.schema.js";

/**
 * Qué pide quien deja sus datos: en la landing de anuncios (/empieza), que se lo
 * implementen o una reunión; en /diagnostico, la sesión de diagnóstico sin costo.
 */
export const marketingInterests = ["implementation", "meeting", "diagnosis"] as const;
export type MarketingInterest = (typeof marketingInterests)[number];
/** Cuándo prefiere que le escriban. */
export const marketingSlots = ["morning", "afternoon"] as const;
export type MarketingSlot = (typeof marketingSlots)[number];

/** Hoy en Lima, AAAA-MM-DD: el día de la solicitud no puede ser anterior. */
export function limaToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(now);
}

/** Texto opcional: en blanco es como no haberlo escrito. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

/** El formulario de /empieza (implementación o reunión) y el de /diagnostico. */
export const marketingRequestSchema = z.object({
  name: z.string().trim().min(2, "Escribe tu nombre").max(120),
  phone: signupPhoneSchema,
  company: z.string().trim().min(2, "Escribe el nombre de tu empresa").max(120),
  email: z
    .union([z.literal(""), z.string().trim().email("Revisa el correo").max(200)])
    .optional()
    .transform((v) => (v ? v : undefined)),
  businessType: businessTypeSchema.optional(),
  interest: z.enum(marketingInterests, { required_error: "Elige qué necesitas" }),
  preferredDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Elige un día")
    .refine((d) => d >= limaToday(), "Elige un día desde hoy")
    .optional(),
  preferredSlot: z.enum(marketingSlots).optional(),
  message: optionalText(500),
  attribution: adAttributionSchema.optional(),
  /** El código del enlace de referido con el que llegó, de la cookie de la web. */
  referralCode: z.string().max(64).optional(),
  /** Su navegador, para la API de conversiones de Meta (no se guarda). */
  browser: metaBrowserSchema.optional(),
});
export type MarketingRequestInput = z.infer<typeof marketingRequestSchema>;

/** Una cuenta creada o una solicitud, con su anuncio, tal como la ve la consola. */
export interface MarketingConversionDto {
  id: string;
  kind: "signup" | "request";
  createdAt: string;
  /** La empresa creada (solo en las cuentas). */
  org: { id: string; name: string; slug: string } | null;
  name: string | null;
  phone: string | null;
  email: string | null;
  company: string | null;
  businessType: string | null;
  interest: MarketingInterest | null;
  preferredDate: string | null;
  preferredSlot: MarketingSlot | null;
  message: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  fbclid: string | null;
  landingPath: string | null;
  referrer: string | null;
  firstSeenAt: string | null;
  /** La oportunidad en el CRM propio, si sigue existiendo. */
  crmUrl: string | null;
  /** La empresa que lo recomendó, si llegó con un enlace de referido. */
  referredBy: { id: string; name: string } | null;
  /** El aviso a Meta desde el servidor: enviado, falló, sin datos del navegador, o null si no se intentó. */
  meta: MarketingMetaStatus | null;
  /** Por qué no llegó a Meta. */
  metaError: string | null;
}

/** Cómo terminó el aviso a la API de conversiones de Meta de una cuenta o solicitud. */
export const marketingMetaStatuses = ["sent", "failed", "skipped"] as const;
export type MarketingMetaStatus = (typeof marketingMetaStatuses)[number];

/** La API de conversiones de Meta en el periodo de la pestaña. */
export interface MarketingMetaSummary {
  /** Están el número del píxel y la clave en el servidor. */
  configured: boolean;
  /** Con código de prueba: los avisos van a «Probar eventos» de Meta y no cuentan. */
  testMode: boolean;
  sent: number;
  /** Fallidos y sin datos del navegador. */
  failed: number;
  /** El motivo del último que no llegó. */
  lastError: string | null;
}

export const MARKETING_DAYS = [7, 30, 90] as const;
export type MarketingDays = (typeof MARKETING_DAYS)[number];

/** La pestaña «Publicidad»: por campaña y la lista. */
export interface MarketingReport {
  days: MarketingDays;
  /** Hay empresa propia elegida: las solicitudes entran al CRM. */
  crmReady: boolean;
  campaigns: { source: string; medium: string | null; campaign: string | null; signups: number; requests: number }[];
  conversions: MarketingConversionDto[];
  meta: MarketingMetaSummary;
}
