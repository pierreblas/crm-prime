import { apiForward, relay } from "@/lib/api";

/** Consola › Referidos: guardar los ajustes del programa (encendido y los dos importes). */
export async function PUT(req: Request) {
  return relay(await apiForward("/platform/referrals/settings", { method: "PUT", body: await req.text() }));
}
