import { apiForward, relay } from "@/lib/api";

/** ¿Aceptó cada cuenta las condiciones de la API de mensajes de marketing? (?fresh=1 lo pregunta a Meta ahora). */
export async function GET(req: Request) {
  const qs = new URL(req.url).search;
  return relay(await apiForward(`/whatsapp/connection/marketing-api${qs}`));
}
