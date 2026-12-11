import { apiForward, relay } from "@/lib/api";

/** Consola: el bloque «Referidos» de la ficha de una empresa (enlace, saldo y movimientos). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return relay(await apiForward(`/platform/orgs/${encodeURIComponent(id)}/referral`));
}
