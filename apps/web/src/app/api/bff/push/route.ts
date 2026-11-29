import { apiForward, relay } from "@/lib/api";

// Avisos al celular: qué quiere recibir quien llama y en qué celulares.
export async function GET() {
  return relay(await apiForward("/push"));
}
