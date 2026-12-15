import { apiForward, relay } from "@/lib/api";

// Eliminar contactos (uno o varios). La API pide el permiso de eliminar.
export async function POST(req: Request) {
  return relay(await apiForward("/contacts/delete", { method: "POST", body: await req.text() }));
}
