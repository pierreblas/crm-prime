import { apiForward, relay } from "@/lib/api";

// Cuánto se iría al eliminarlos: se enseña antes de confirmar.
export async function POST(req: Request) {
  return relay(await apiForward("/contacts/delete/preview", { method: "POST", body: await req.text() }));
}
