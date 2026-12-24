"use server";

import { cookies, headers } from "next/headers";
import { marketingRequestSchema } from "@crm/shared";
import { AD_COOKIE, readAdCookie } from "@/lib/ad-touch";
import { metaBrowserFrom } from "@/lib/meta-browser";
import { REF_COOKIE, readRefCookie } from "@/lib/referral-touch";

const API_URL = process.env.API_URL ?? "http://localhost:3001";
const CONTACT = process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "contacto@driony.com";

export type AdRequestResult = { ok: true } | { ok: false; error: string; field?: string };

/**
 * El formulario de la landing de anuncios (implementación o reunión) y el de
 * /diagnostico (la sesión de diagnóstico). El anuncio del que llegó sale de la
 * cookie del middleware, nunca de lo que mande el navegador.
 */
export async function sendAdRequest(data: unknown): Promise<AdRequestResult> {
  const d = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  // El campo trampa: una persona no lo ve ni lo llena. A un robot se le dice que
  // salió bien, para que no insista, y no se envía nada.
  if (typeof d.website === "string" && d.website.trim()) return { ok: true };

  const parsed = marketingRequestSchema.safeParse(d);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { ok: false, error: first?.message ?? "Revisa los datos", field: first?.path[0] as string | undefined };
  }

  const jar = await cookies();
  const ad = readAdCookie(jar.get(AD_COOKIE)?.value);
  // Si llegó con el enlace de un cliente: se anota quién lo recomendó.
  const referralCode = readRefCookie(jar.get(REF_COOKIE)?.value) ?? undefined;
  const eventId = typeof d.eventId === "string" && d.eventId.length <= 64 ? d.eventId : null;
  const attribution = ad || eventId ? { ...(ad ?? {}), eventId } : undefined;

  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/v1/marketing/requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // browser: para la API de conversiones de Meta (la API no lo guarda).
      body: JSON.stringify({ ...parsed.data, attribution, referralCode, browser: metaBrowserFrom(await headers(), jar) }),
      cache: "no-store",
    });
  } catch {
    return { ok: false, error: `No pudimos enviar tu solicitud. Inténtalo de nuevo o escríbenos a ${CONTACT}.` };
  }
  if (res.ok) return { ok: true };
  const body = (await res.json().catch(() => ({}))) as { message?: string | string[] };
  const message = Array.isArray(body.message) ? body.message[0] : body.message;
  if (res.status === 429 || res.status === 400) return { ok: false, error: message ?? "Revisa los datos" };
  return { ok: false, error: `No pudimos enviar tu solicitud. Inténtalo de nuevo o escríbenos a ${CONTACT}.` };
}
