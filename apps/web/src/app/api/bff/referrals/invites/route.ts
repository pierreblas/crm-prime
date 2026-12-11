import { apiForward, relay } from "@/lib/api";

/** «Invitar»: manda el enlace de la empresa por correo a las direcciones que escribió un administrador. */
export async function POST(req: Request) {
  return relay(await apiForward("/referrals/invites", { method: "POST", body: await req.text() }));
}
