import type { Prisma } from "@prisma/client";

/**
 * El saldo de referidos de una empresa: la suma de sus movimientos
 * (`billing_credits`). No es dinero: solo se resta de sus pagos de plan.
 *
 * Las dos funciones valen igual con el cliente normal que dentro de una
 * transacción.
 */
type Db = Prisma.TransactionClient;

/** El saldo de la empresa, en centavos. */
export async function creditBalance(db: Pick<Db, "billingCredit">, orgId: string): Promise<number> {
  const r = await db.billingCredit.aggregate({ where: { orgId }, _sum: { cents: true } });
  return r._sum.cents ?? 0;
}

/**
 * Candado del saldo de una empresa hasta que termine la transacción. Leer el
 * saldo y apartarlo son dos pasos: sin el candado, dos pagos empezados a la vez
 * leerían el mismo saldo y lo gastarían los dos.
 */
export async function lockCredit(tx: Pick<Db, "$executeRaw">, orgId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`credit:${orgId}`}))`;
}
