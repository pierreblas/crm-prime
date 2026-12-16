import { apiForward, relay } from "@/lib/api";

/** Manda a Meta un borrador de plantilla para que lo revise. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return relay(await apiForward(`/templates/${encodeURIComponent(id)}/submit`, { method: "POST" }));
}
