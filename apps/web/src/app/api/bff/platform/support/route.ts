import { apiForward, relay } from "@/lib/api";

export async function GET(req: Request) {
  const orgId = new URL(req.url).searchParams.get("orgId");
  const q = orgId ? `?orgId=${encodeURIComponent(orgId)}` : "";
  return relay(await apiForward(`/platform/support${q}`));
}
