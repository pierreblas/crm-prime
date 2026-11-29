import { z } from "zod";

// Avisos al celular (la app de Driony). Cada persona decide cuáles recibe; los
// dispositivos se apuntan solos cuando se abre la app con la sesión iniciada.

/** Los tres avisos que existen. */
export const pushNoticeKinds = ["newChat", "reply", "handoff"] as const;
export type PushNoticeKind = (typeof pushNoticeKinds)[number];

export const pushPrefsSchema = z.object({
  /** Entra un chat nuevo. */
  newChat: z.boolean(),
  /** Un cliente responde en un chat que ya existía. */
  reply: z.boolean(),
  /** La IA le pasa un chat a una persona. */
  handoff: z.boolean(),
  /**
   * También los chats que la IA está atendiendo sola. Apagado, «chat nuevo» y
   * «un cliente responde» solo suenan cuando hace falta una persona.
   */
  aiChats: z.boolean(),
});
export type PushPrefs = z.infer<typeof pushPrefsSchema>;

export const DEFAULT_PUSH_PREFS: PushPrefs = { newChat: true, reply: true, handoff: true, aiChats: false };

/** Lo guardado, completado con lo que falte: una preferencia nueva nace con su valor por defecto. */
export function effectivePushPrefs(raw: unknown): PushPrefs {
  const parsed = pushPrefsSchema.partial().safeParse(raw ?? {});
  return { ...DEFAULT_PUSH_PREFS, ...(parsed.success ? parsed.data : {}) };
}

export const updatePushPrefsSchema = pushPrefsSchema.partial();
export type UpdatePushPrefsInput = z.infer<typeof updatePushPrefsSchema>;

const pushToken = z.string().trim().min(20).max(4096);

export const registerPushDeviceSchema = z.object({
  token: pushToken,
  platform: z.enum(["ANDROID", "IOS"]),
  /** Idioma del celular («es», «en-US»…): en ese idioma llega el aviso. */
  locale: z.string().trim().max(20).optional(),
  installationId: z.string().trim().max(200).optional(),
});
export type RegisterPushDeviceInput = z.infer<typeof registerPushDeviceSchema>;

export const unregisterPushDeviceSchema = z.object({ token: pushToken });
export type UnregisterPushDeviceInput = z.infer<typeof unregisterPushDeviceSchema>;

export const pushStateSchema = z.object({
  /** El servidor tiene con qué enviar avisos (la cuenta de Firebase está puesta). */
  available: z.boolean(),
  prefs: pushPrefsSchema,
  /** Los celulares de esta persona que reciben avisos. */
  devices: z.array(
    z.object({
      id: z.string(),
      platform: z.enum(["ANDROID", "IOS", "WEB"]),
      lastSeenAt: z.string(),
    }),
  ),
});
export type PushState = z.infer<typeof pushStateSchema>;

export const pushTestResultSchema = z.object({
  /** A cuántos celulares llegó. */
  sent: z.number(),
  /** Por qué no llegó a ninguno, dicho para una persona. */
  problem: z.string().nullable(),
});
export type PushTestResult = z.infer<typeof pushTestResultSchema>;
