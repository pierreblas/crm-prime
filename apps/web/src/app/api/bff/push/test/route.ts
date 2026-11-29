import { apiForward, relay } from "@/lib/api";

// «Probar aviso»: uno de prueba a los celulares de quien lo pide.
export async function POST() {
  return relay(await apiForward("/push/test", { method: "POST" }));
}
