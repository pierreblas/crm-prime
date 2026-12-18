import { z } from "zod";

/** La cookie propia con el último anuncio por el que llegó una visita. */
export const AD_COOKIE = "drn_ad";
/** Lo que dura: quien llega de un anuncio y se registra días después sigue contando. */
export const AD_COOKIE_DAYS = 30;
/** Largo máximo de cada UTM. */
export const AD_TEXT_MAX = 200;
/** Largo máximo de fbclid, la página de llegada y la web de la que venía. */
export const AD_URL_MAX = 500;

/** Texto opcional que se recorta en vez de rechazar: lo trae la dirección, no lo escribe nadie. */
const clipped = (max: number) =>
  z
    .string()
    .nullish()
    .transform((v) => {
      const t = v?.trim();
      return t ? t.slice(0, max) : null;
    });

/**
 * De qué anuncio llegó alguien: los cinco UTM, el clic de Meta (`fbclid`), la
 * página por la que entró y la web de la que venía. `eventId` une la conversión
 * con el evento del píxel, para no contarla dos veces cuando llegue la API de
 * conversiones de Meta.
 */
export const adAttributionSchema = z.object({
  utmSource: clipped(AD_TEXT_MAX).default(null),
  utmMedium: clipped(AD_TEXT_MAX).default(null),
  utmCampaign: clipped(AD_TEXT_MAX).default(null),
  utmContent: clipped(AD_TEXT_MAX).default(null),
  utmTerm: clipped(AD_TEXT_MAX).default(null),
  fbclid: clipped(AD_URL_MAX).default(null),
  landingPath: clipped(AD_URL_MAX).default(null),
  referrer: clipped(AD_URL_MAX).default(null),
  /** Cuándo se guardó este anuncio (ISO). */
  firstSeenAt: z.string().datetime().nullish().default(null).catch(null),
  eventId: clipped(64).default(null),
});
export type AdAttribution = z.infer<typeof adAttributionSchema>;

/**
 * Del navegador de quien envía el formulario o crea la cuenta, para la API de
 * conversiones de Meta: con esto Meta reconoce a la persona del anuncio. Lo
 * lee el servidor de la web (cabeceras y las cookies del píxel), no lo escribe
 * nadie; no se guarda en la base, solo viaja en el aviso a Meta.
 */
export const metaBrowserSchema = z.object({
  /** La IP de la persona (la que ve Cloudflare), no la del servidor de la web. */
  ip: clipped(64).default(null),
  userAgent: clipped(AD_URL_MAX).default(null),
  /** Cookie `_fbp` del píxel: el navegador. */
  fbp: clipped(AD_TEXT_MAX).default(null),
  /** Cookie `_fbc` del píxel: el clic del anuncio. */
  fbc: clipped(AD_URL_MAX).default(null),
  /** La página donde estaba. */
  url: clipped(AD_URL_MAX).default(null),
});
export type MetaBrowser = z.infer<typeof metaBrowserSchema>;
