import { apiForward, relay } from "@/lib/api";

/** Lo que hizo una clave por el servidor MCP (Ajustes › Claves de API › Actividad). */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return relay(await apiForward(`/api-keys/${id}/activity`));
}
