import { requireAccessToken } from "@/lib/api";

const API_URL = process.env.API_URL ?? "http://localhost:3001";

// Hablarle al Copiloto: el audio del micrófono se reenvía tal cual (parsear el
// multipart aquí rompería el boundary) y vuelve el texto. `?aloud=1` avisa de
// que la respuesta se dirá en voz alta, para que la voz se vaya conectando.
export async function POST(req: Request) {
  const token = await requireAccessToken();
  if (token instanceof Response) return token;

  const aloud = new URL(req.url).searchParams.get("aloud") === "1";
  const res = await fetch(`${API_URL}/api/v1/ai/admin-copilot/transcribe${aloud ? "?aloud=1" : ""}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(req.headers.get("content-type") ? { "Content-Type": req.headers.get("content-type")! } : {}),
    },
    body: await req.arrayBuffer(),
  });
  return new Response(await res.text(), {
    status: res.status,
    headers: { "content-type": "application/json" },
  });
}
