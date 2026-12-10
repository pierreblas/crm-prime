import type { AdAttribution } from "@crm/shared";

/*
 * De qué anuncio llega cada visita a la web pública. Lo usa el middleware, que
 * corre antes de cada página: por eso no importa @crm/shared en ejecución (solo
 * tipos) y repite sus constantes. Una prueba comprueba que siguen siendo iguales.
 */

/** Igual que AD_COOKIE de @crm/shared. */
export const AD_COOKIE = "drn_ad";
/** Igual que AD_COOKIE_DAYS de @crm/shared. */
export const AD_COOKIE_DAYS = 30;
const AD_TEXT_MAX = 200;
const AD_URL_MAX = 500;

const UTM: [param: string, key: keyof AdAttribution][] = [
  ["utm_source", "utmSource"],
  ["utm_medium", "utmMedium"],
  ["utm_campaign", "utmCampaign"],
  ["utm_content", "utmContent"],
  ["utm_term", "utmTerm"],
];
const TEXT_KEYS: (keyof AdAttribution)[] = [...UTM.map(([, k]) => k), "fbclid", "landingPath", "referrer", "firstSeenAt", "eventId"];

const clip = (v: string | null | undefined, max: number): string | null => {
  const t = v?.trim();
  return t ? t.slice(0, max) : null;
};
const hostOf = (h: string) => (h.split(":")[0] ?? "").toLowerCase();

/** Solo el dominio raíz (o www.) es la web pública; sin dominio base, una sola empresa, toda la web lo es. */
export function capturesOn(host: string, baseDomain: string): boolean {
  const base = hostOf(baseDomain);
  if (!base) return true;
  const h = hostOf(host);
  return h === base || h === `www.${base}`;
}

/** La web de la que venía, si no es la propia (ni una empresa de ella). */
function externalReferrer(referer: string | null, ownHost: string): string | null {
  if (!referer) return null;
  let host: string;
  try {
    host = new URL(referer).hostname.toLowerCase();
  } catch {
    return null;
  }
  const own = hostOf(ownHost);
  if (own && (host === own || host.endsWith(`.${own}`))) return null;
  return clip(referer, AD_URL_MAX);
}

/**
 * Lo que hay que guardar en la cookie tras esta visita, o null si no se toca.
 * Gana el último anuncio (dirección con utm_* o fbclid). Sin anuncio, solo se
 * guarda la web externa de la que venía, y solo si aún no había nada.
 */
export function nextAdTouch(url: URL, referer: string | null, current: AdAttribution | null, now: Date, ownHost: string): AdAttribution | null {
  const q = url.searchParams;
  const utms = Object.fromEntries(UTM.map(([param, key]) => [key, clip(q.get(param), AD_TEXT_MAX)])) as Pick<AdAttribution, "utmSource" | "utmMedium" | "utmCampaign" | "utmContent" | "utmTerm">;
  const fbclid = clip(q.get("fbclid"), AD_URL_MAX);
  const fromAd = fbclid !== null || Object.values(utms).some((v) => v !== null);
  const referrer = externalReferrer(referer, ownHost);
  if (!fromAd && (current || !referrer)) return null;
  return {
    ...utms,
    fbclid,
    landingPath: clip(url.pathname, AD_URL_MAX),
    referrer,
    firstSeenAt: now.toISOString(),
    eventId: null,
  };
}

export function writeAdCookie(a: AdAttribution): string {
  return encodeURIComponent(JSON.stringify(a));
}

/** La cookie leída; rota, vacía o con algo que no es texto, no hay anuncio. */
export function readAdCookie(raw: string | undefined): AdAttribution | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(decodeURIComponent(raw));
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const out = {} as Record<keyof AdAttribution, string | null>;
  for (const key of TEXT_KEYS) {
    const v = (data as Record<string, unknown>)[key];
    if (v !== null && v !== undefined && typeof v !== "string") return null;
    out[key] = clip(v as string | null | undefined, key === "eventId" ? 64 : key.startsWith("utm") ? AD_TEXT_MAX : AD_URL_MAX);
  }
  return out as AdAttribution;
}
