import type { Prisma } from "@prisma/client";
import { parseReferralSettings, type ReferralSettings } from "@crm/shared";

/** La única fila de `referral_settings`. */
export const REFERRAL_SETTINGS_ID = "default";

/**
 * Los ajustes del programa de referidos tal como están guardados: si está
 * encendido y los dos importes. Sin fila, o con una que ya no valida, valen los
 * de fábrica (apagado). La tabla es de la plataforma, sin RLS ni filtro por
 * empresa: se lee igual dentro de una empresa que fuera, y dentro de una
 * transacción.
 */
export async function readReferralSettings(
  db: Pick<Prisma.TransactionClient, "referralSettings">,
): Promise<{ settings: ReferralSettings; updatedBy: string | null; updatedAt: Date | null }> {
  const row = await db.referralSettings.findUnique({ where: { id: REFERRAL_SETTINGS_ID } });
  return { settings: parseReferralSettings(row?.settings), updatedBy: row?.updatedBy ?? null, updatedAt: row?.updatedAt ?? null };
}
