import { apiForward, relay } from "@/lib/api";

// Pide a la API el pase para el conector de WhatsApp (dominio fijo). El cuerpo
// lleva lo que se eligió en el panel (`mode`): qué ventana de Meta se abrirá.
export async function POST(req: Request) {
  const body = (await req.text()) || "{}";
  return relay(await apiForward("/whatsapp/connect/ticket", { method: "POST", body }));
}
