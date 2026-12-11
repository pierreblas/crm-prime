import { apiForward, relay } from "@/lib/api";

/** Consola: «Ajustar saldo» de una empresa (centavos con signo y una nota). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return relay(await apiForward(`/platform/orgs/${encodeURIComponent(id)}/credit`, { method: "POST", body: await req.text() }));
}
