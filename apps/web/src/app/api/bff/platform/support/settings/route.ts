import { apiForward, relay } from "@/lib/api";

export async function PUT(req: Request) {
  const body = await req.text();
  return relay(await apiForward("/platform/support/settings", { method: "PUT", body }));
}
