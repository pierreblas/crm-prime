import { apiForward, relay } from "@/lib/api";

/** El borrador de respuesta que dejó un asistente de IA en este chat (servidor MCP). */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return relay(await apiForward(`/conversations/${id}/draft`));
}

/** Usado o descartado: deja de mostrarse. */
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return relay(await apiForward(`/conversations/${id}/draft`, { method: "DELETE" }));
}
