import { apiForward, relay } from "@/lib/api";

/** Los anuncios de Meta que trajeron chats, para elegirlos en la condición «El anuncio por el que llegó». */
export async function GET() {
  return relay(await apiForward("/flows/ads"));
}
