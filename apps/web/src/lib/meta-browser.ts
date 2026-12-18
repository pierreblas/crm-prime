import type { MetaBrowser } from "@crm/shared";

/*
 * Lo que necesita la API de conversiones de Meta del navegador de quien envía
 * el formulario de /empieza o crea su cuenta. Lo leen las acciones del
 * servidor de la web (cabeceras y cookies del píxel) y viaja a la API con la
 * solicitud o el alta; la API no lo guarda, solo se lo manda a Meta.
 */

type HeaderBag = { get(name: string): string | null };
type CookieBag = { get(name: string): { value: string } | undefined };

const IP = /^[0-9a-fA-F:.]{3,45}$/;
const FBP = /^fb\.\d\.\d{10,}\.\d+$/;
const FBC = /^fb\.\d\.\d{10,}\..{1,450}$/;

/**
 * La IP de la persona, no la del proxy: driony.com pasa por Cloudflare, que la
 * pone en `cf-connecting-ip`; sin Cloudflare, la primera de `x-forwarded-for`.
 * Si alguien la falsea solo empeora su propia coincidencia en Meta.
 */
export function clientIp(h: HeaderBag): string | null {
  for (const c of [h.get("cf-connecting-ip"), h.get("x-forwarded-for")?.split(",")[0], h.get("x-real-ip")]) {
    const v = c?.trim();
    if (v && IP.test(v)) return v;
  }
  return null;
}

const ok = (v: string | undefined, re: RegExp) => (v && re.test(v) ? v : null);

/** El navegador para Meta, de las cabeceras y las cookies del píxel (`_fbp`, `_fbc`). */
export function metaBrowserFrom(h: HeaderBag, jar: CookieBag): MetaBrowser {
  const referer = h.get("referer");
  return {
    ip: clientIp(h),
    userAgent: h.get("user-agent")?.trim().slice(0, 500) || null,
    fbp: ok(jar.get("_fbp")?.value, FBP),
    fbc: ok(jar.get("_fbc")?.value, FBC),
    // La acción del servidor se envía desde la página: su dirección es la del formulario.
    url: referer && /^https?:\/\//i.test(referer) ? referer.slice(0, 500) : null,
  };
}
