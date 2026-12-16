import { apiForward, relay } from "@/lib/api";

export async function GET(req: Request) {
  const days = new URL(req.url).searchParams.get("days");
  const q = days ? `?days=${encodeURIComponent(days)}` : "";
  return relay(await apiForward(`/platform/opinions/summary${q}`));
}
