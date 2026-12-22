import { apiForward, relay } from "@/lib/api";

export async function GET(req: Request) {
  // Búsqueda, página y tamaño de página.
  const qs = new URL(req.url).searchParams.toString();
  return relay(await apiForward(`/contacts/directory${qs ? `?${qs}` : ""}`));
}
