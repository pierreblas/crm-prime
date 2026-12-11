import { apiForward, relay } from "@/lib/api";

/** La pestaña «Referidos» de la consola: quién recomendó a quién y el saldo dado. */
export async function GET() {
  return relay(await apiForward("/platform/referrals"));
}
