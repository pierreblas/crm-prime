import { apiForward, relay } from "@/lib/api";

/** Mientras se escribe: si ese código de referido se puede elegir. */
export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get("code") ?? "";
  return relay(await apiForward(`/referrals/code-check?code=${encodeURIComponent(code.slice(0, 64))}`));
}
