import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { attemptLimiter } from "@/lib/attempt-limit";
import { clientIp } from "@/lib/meta-browser";
import { applyReferralCode } from "@/lib/referral-apply";
import { REF_COOKIE, REF_COOKIE_DAYS } from "@/lib/referral-touch";

const API_URL = process.env.API_URL ?? "http://localhost:3001";

export const dynamic = "force-dynamic";

/** Diez códigos por dirección cada diez minutos: de sobra para quien se equivoca al escribir, poco para quien adivina. */
const limiter = attemptLimiter(10, 10 * 60_000);

/**
 * Aplicar un código de invitación escrito a mano (el que alguien oyó en un
 * video): si es de una empresa, queda guardado igual que si hubiera llegado
 * con su enlace, en la misma cookie y por los mismos días. Así el alta lo lee
 * de la cookie, como siempre, y nunca de lo que mande el formulario.
 *
 * Responde quién recomienda y cuánto se descuenta, o por qué no vale.
 */
export async function POST(req: Request): Promise<NextResponse> {
  const h = await headers();
  const body = (await req.json().catch(() => null)) as { code?: unknown } | null;
  const r = await applyReferralCode(body?.code, {
    allow: () => limiter.allow(clientIp(h) ?? "?"),
    lookup: async (code) => {
      const res = await fetch(`${API_URL}/api/v1/referrals/code/${encodeURIComponent(code)}`, { cache: "no-store" });
      return { status: res.status, data: await res.json().catch(() => null) };
    },
  });
  const out = NextResponse.json(r.body, { status: r.status });
  if (r.cookie) {
    const https = (h.get("x-forwarded-proto") ?? "http") === "https";
    out.cookies.set(REF_COOKIE, r.cookie, { maxAge: REF_COOKIE_DAYS * 86_400, path: "/", sameSite: "lax", httpOnly: true, secure: https });
  }
  return out;
}
