import { apiForward, relay } from "@/lib/api";

/** Las conversaciones anteriores del mismo cliente (`?full=1` trae también sus mensajes). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const full = new URL(req.url).searchParams.get("full") === "1";
  return relay(await apiForward(`/conversations/${id}/earlier${full ? "?full=1" : ""}`));
}
