import { apiForward, relay } from "@/lib/api";

/** Consola: poner el código de referido de una empresa (el que tenía sigue valiendo). */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return relay(await apiForward(`/platform/orgs/${encodeURIComponent(id)}/referral-code`, { method: "PUT", body: await req.text() }));
}
