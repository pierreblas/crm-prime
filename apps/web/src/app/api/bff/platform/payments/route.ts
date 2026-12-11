import { apiForward, relay } from "@/lib/api";

/** La pestaña «Pagos» de la consola: los de todas las empresas en un periodo. */
export async function GET(req: Request) {
  const asked = new URL(req.url).searchParams;
  const params = new URLSearchParams();
  for (const key of ["from", "to"]) {
    const value = asked.get(key);
    if (value) params.set(key, value);
  }
  const qs = params.toString();
  return relay(await apiForward(`/platform/payments${qs ? `?${qs}` : ""}`));
}
