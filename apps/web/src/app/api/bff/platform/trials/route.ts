import { apiForward, relay } from "@/lib/api";

/** La pestaña «Pruebas» de la consola: las pruebas en curso y recientes, con sus correos. */
export async function GET() {
  return relay(await apiForward("/platform/trials"));
}
