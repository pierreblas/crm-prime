import { apiForward, relay } from "@/lib/api";

// Exportar contactos: un tramo de la lista (búsqueda y desde dónde seguir).
export async function GET(req: Request) {
  const qs = new URL(req.url).searchParams.toString();
  return relay(await apiForward(`/contacts/export${qs ? `?${qs}` : ""}`));
}
