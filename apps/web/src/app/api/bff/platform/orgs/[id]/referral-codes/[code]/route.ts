import { apiForward, relay } from "@/lib/api";

/** Consola: retirar un código de referido de una empresa (deja de valer) o devolvérselo. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string; code: string }> }) {
  const { id, code } = await params;
  return relay(await apiForward(`/platform/orgs/${encodeURIComponent(id)}/referral-codes/${encodeURIComponent(code)}`, { method: "PUT", body: await req.text() }));
}
