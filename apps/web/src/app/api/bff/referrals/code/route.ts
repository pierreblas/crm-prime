import { apiForward, relay } from "@/lib/api";

/** Elegir el código de referido de la empresa («PIERRE»). El anterior sigue valiendo. */
export async function PUT(req: Request) {
  return relay(await apiForward("/referrals/code", { method: "PUT", body: await req.text() }));
}
