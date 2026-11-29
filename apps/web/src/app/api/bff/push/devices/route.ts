import { apiForward, relay } from "@/lib/api";

// La app del celular se apunta a los avisos (cada vez que arranca con sesión).
export async function POST(req: Request) {
  const body = await req.text();
  return relay(await apiForward("/push/devices", { method: "POST", body }));
}
