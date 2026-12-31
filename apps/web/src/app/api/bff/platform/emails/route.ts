import { apiForward, relay } from "@/lib/api";

/** La pestaña «Correos» de la consola: los avisos por correo del periodo, con sus filtros y su página. */
export async function GET(req: Request) {
  return relay(await apiForward(`/platform/emails${new URL(req.url).search}`));
}
