import { apiForward, relay } from "@/lib/api";

/** Consola: cancelar la renovación de una empresa que paga en línea. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return relay(await apiForward(`/platform/orgs/${encodeURIComponent(id)}/billing/cancel`, { method: "POST", body: "{}" }));
}
