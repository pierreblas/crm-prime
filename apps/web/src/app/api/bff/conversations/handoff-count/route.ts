import { apiForward, relay } from "@/lib/api";

// Cuántos chats esperan a una persona: el aviso de la bandeja.
export async function GET() {
  return relay(await apiForward("/conversations/handoff-count"));
}
