import { apiForward, relay } from "@/lib/api";

/** Registro del flujo: sus últimos arranques y cómo terminaron. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return relay(await apiForward(`/flows/${id}/runs`));
}
