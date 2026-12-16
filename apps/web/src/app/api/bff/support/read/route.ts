import { apiForward, relay } from "@/lib/api";

export async function POST() {
  return relay(await apiForward("/support/read", { method: "POST", body: "{}" }));
}
