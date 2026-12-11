import { apiForward, relay } from "@/lib/api";

/** El bloque «Recomienda Driony» de Ajustes › Plan: enlace, saldo y referidos de la empresa. */
export async function GET() {
  return relay(await apiForward("/referrals"));
}
