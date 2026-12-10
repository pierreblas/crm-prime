import { apiForward, relay } from "@/lib/api";

/** La pestaña «Publicidad» de la consola: cuentas y solicitudes con su anuncio. */
export async function GET(req: Request) {
  const days = new URL(req.url).searchParams.get("days") ?? "30";
  return relay(await apiForward(`/platform/marketing?days=${encodeURIComponent(days)}`));
}
