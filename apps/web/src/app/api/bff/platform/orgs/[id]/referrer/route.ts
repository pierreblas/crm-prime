import { apiForward, relay } from "@/lib/api";

/** Consola: poner o quitar (referrerOrgId: null) a quien recomendó a una empresa. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return relay(await apiForward(`/platform/orgs/${encodeURIComponent(id)}/referrer`, { method: "POST", body: await req.text() }));
}
