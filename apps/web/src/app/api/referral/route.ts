import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { REF_COOKIE, readRefCookie } from "@/lib/referral-touch";

const API_URL = process.env.API_URL ?? "http://localhost:3001";

// Lee una cookie en cada visita: nunca se guarda en caché.
export const dynamic = "force-dynamic";

/** ¿Está encendido el programa de referidos? Si la API no contesta, se da por apagado. */
async function programOpen(): Promise<boolean> {
  try {
    const res = await fetch(`${API_URL}/api/v1/referrals/open`, { cache: "no-store" });
    return res.ok && ((await res.json()) as { open?: unknown }).open === true;
  } catch {
    return false;
  }
}

/**
 * Quién recomendó a esta visita y cuánto se le descuenta, para la franja «Te
 * recomienda…». La cookie es httpOnly, así que la lee el servidor; el navegador
 * solo recibe el nombre de la empresa y la bienvenida que se ofrece hoy. Sin
 * enlace, con uno que no vale o con el programa apagado, `name` es null.
 */
export async function GET(): Promise<NextResponse> {
  const code = readRefCookie((await cookies()).get(REF_COOKIE)?.value);
  // `open`: el programa admite códigos hoy, así que el registro puede ofrecer
  // el campo «¿Tienes un código de invitación?» a quien no trae enlace.
  const open = await programOpen();
  const none = NextResponse.json({ name: null, open });
  if (!code) return none;
  try {
    const res = await fetch(`${API_URL}/api/v1/referrals/code/${encodeURIComponent(code)}`, { cache: "no-store" });
    if (!res.ok) return none;
    const data = (await res.json()) as { name?: unknown; welcomeCents?: unknown; currency?: unknown };
    const ok = typeof data.name === "string" && !!data.name && Number.isInteger(data.welcomeCents) && (data.welcomeCents as number) > 0 && typeof data.currency === "string";
    // El código va también: es el de su propio enlace, y el alta lo enseña («Código PIERRE»).
    return ok ? NextResponse.json({ name: data.name, welcomeCents: data.welcomeCents, currency: data.currency, code, open: true }) : none;
  } catch {
    return none;
  }
}
