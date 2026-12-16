import { apiForward, relay } from "@/lib/api";

/** El chat de soporte de quien tiene la sesión: ver (por partes) y escribir. */
export async function GET(req: Request) {
  const before = new URL(req.url).searchParams.get("before");
  const q = before ? `?before=${encodeURIComponent(before)}` : "";
  return relay(await apiForward(`/support/messages${q}`));
}

export async function POST(req: Request) {
  const body = await req.text();
  return relay(await apiForward("/support/messages", { method: "POST", body }));
}
