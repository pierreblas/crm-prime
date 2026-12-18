import { createHash } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import type { AdAttribution, MarketingMetaStatus, MetaBrowser } from "@crm/shared";
import { env } from "../../common/utils/env";

/*
 * La API de conversiones de Meta para la web de Driony: el mismo aviso que da el
 * píxel desde el navegador (Lead en /empieza, CompleteRegistration en el alta),
 * pero desde el servidor. Llega aunque la persona tenga un bloqueador o Safari
 * borre las cookies, y lleva su correo, WhatsApp y nombre cifrados (SHA-256)
 * para que Meta la reconozca. Va con el mismo id de evento que el píxel: Meta
 * se queda con uno y no lo cuenta dos veces.
 *
 * Solo para la publicidad de la propia Driony (la tabla marketing_conversions).
 * Lo que las empresas clientes mandan a Meta desde su embudo es otra cosa: el
 * módulo conversions.
 */

export type CapiEventName = "Lead" | "CompleteRegistration";

/** Quién convirtió. Nada de esto sale sin cifrar. */
export interface CapiPerson {
  email?: string | null;
  phone?: string | null;
  /** El nombre tal como lo escribió: se parte en nombre y apellido. */
  name?: string | null;
  /** Un id propio y estable (la empresa creada). */
  externalId?: string | null;
}

export interface CapiEvent {
  name: CapiEventName;
  /** El mismo que usó el píxel en el navegador. */
  eventId: string;
  at: Date;
  /** La página, si el navegador no la mandó ("/empieza", "/signup"). */
  fallbackPath: string;
  person: CapiPerson;
  browser: MetaBrowser | null | undefined;
  attribution: AdAttribution | null | undefined;
  custom?: Record<string, string | number>;
}

export type CapiResult = { status: Extract<MarketingMetaStatus, "sent"> } | { status: Exclude<MarketingMetaStatus, "sent">; error: string };

interface CapiConfig {
  pixelId: string;
  token: string;
  testCode: string | null;
}

const sha256 = (v: string) => createHash("sha256").update(v, "utf8").digest("hex");

/** Correo en minúsculas y sin espacios, como lo pide Meta antes de cifrar. */
export function normEmail(v: string | null | undefined): string | null {
  const t = v?.trim().toLowerCase();
  return t && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t) ? t : null;
}

/** Solo cifras, con el código de país y sin «+» ni «00». */
export function normPhone(v: string | null | undefined): string | null {
  const d = v?.replace(/\D/g, "").replace(/^00/, "");
  return d && d.length >= 8 ? d : null;
}

/** Una palabra del nombre: minúsculas, sin signos; las tildes se quedan (UTF-8). */
function normWord(v: string | undefined): string | null {
  const t = v
    ?.toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "")
    .trim();
  return t || null;
}

/**
 * Nombre y apellido. Con dos palabras, la segunda es el apellido; con más no se
 * sabe («María José Pérez», «Rosa Quispe Mamani») y va solo el nombre: un
 * apellido equivocado estorba más de lo que ayuda.
 */
export function splitName(full: string | null | undefined): { fn: string | null; ln: string | null } {
  const words = full?.trim().split(/\s+/).filter(Boolean) ?? [];
  return { fn: normWord(words[0]), ln: words.length === 2 ? normWord(words[1]) : null };
}

/**
 * El clic del anuncio en el formato de Meta: la cookie `_fbc` del píxel o, si
 * no está (bloqueador, Safari), armado con el fbclid que guardó nuestra cookie
 * y la hora en que llegó.
 */
export function fbcOf(browser: MetaBrowser | null | undefined, attribution: AdAttribution | null | undefined, at: Date): string | null {
  if (browser?.fbc) return browser.fbc;
  if (!attribution?.fbclid) return null;
  const seen = attribution.firstSeenAt ? Date.parse(attribution.firstSeenAt) : NaN;
  return `fb.1.${Number.isFinite(seen) ? seen : at.getTime()}.${attribution.fbclid}`;
}

/** La web pública (https://driony.com), para la página del evento si el navegador no la mandó. */
function siteUrl(): string | null {
  const web = env("WEB_PUBLIC_URL");
  if (web) return web.replace(/\/+$/, "");
  const base = env("SAAS_BASE_DOMAIN");
  return base ? `https://${base.replace(/^https?:\/\//, "").replace(/\/+$/, "")}` : null;
}

/** El evento tal como lo recibe Meta. Sin agente de navegador no se arma: Meta lo rechazaría. */
export function capiPayload(ev: CapiEvent, testCode: string | null = null): Record<string, unknown> | null {
  const ua = ev.browser?.userAgent;
  if (!ua) return null;
  const { fn, ln } = splitName(ev.person.name);
  const email = normEmail(ev.person.email);
  const phone = normPhone(ev.person.phone);
  const url = ev.browser?.url && /^https?:\/\//i.test(ev.browser.url) ? ev.browser.url : siteUrl() ? `${siteUrl()}${ev.fallbackPath}` : null;
  const fbc = fbcOf(ev.browser, ev.attribution, ev.at);

  const userData: Record<string, unknown> = { client_user_agent: ua };
  if (email) userData.em = [sha256(email)];
  if (phone) userData.ph = [sha256(phone)];
  if (fn) userData.fn = [sha256(fn)];
  if (ln) userData.ln = [sha256(ln)];
  if (ev.person.externalId) userData.external_id = [sha256(ev.person.externalId)];
  if (ev.browser?.ip) userData.client_ip_address = ev.browser.ip;
  if (ev.browser?.fbp) userData.fbp = ev.browser.fbp;
  if (fbc) userData.fbc = fbc;

  const event: Record<string, unknown> = {
    event_name: ev.name,
    event_time: Math.floor(ev.at.getTime() / 1000),
    event_id: ev.eventId,
    action_source: "website",
    user_data: userData,
  };
  if (url) event.event_source_url = url;
  if (ev.custom && Object.keys(ev.custom).length) event.custom_data = ev.custom;
  return { data: [event], ...(testCode ? { test_event_code: testCode } : {}) };
}

/** El motivo de Meta, en palabras de quien lo tiene que arreglar. */
function reasonOf(status: number, body: { error?: { message?: string; error_user_msg?: string; code?: number; error_subcode?: number } }): string {
  const e = body.error;
  if (e?.code === 190) return "Meta no acepta la clave (META_CAPI_TOKEN): no vale o caducó. Genera otra en el Administrador de eventos.";
  if (e?.code === 100 && e.error_subcode === 33) return "El píxel no existe o la clave no tiene permiso sobre él: revisa NEXT_PUBLIC_META_PIXEL_ID y la clave.";
  return e?.error_user_msg ?? e?.message ?? `Meta respondió HTTP ${status}`;
}

@Injectable()
export class MetaCapi {
  private readonly log = new Logger("Meta (conversiones)");
  /** Esperas antes de cada reintento, si Meta no respondió o falló de su lado. */
  retryDelaysMs = [3_000, 20_000];
  /** Sustituible en pruebas. */
  http: typeof fetch = (input, init) => fetch(input, init);

  /** El píxel (el mismo número que el de la web) y la clave; sin los dos no se manda nada. */
  config(): CapiConfig | null {
    const pixelId = env("META_PIXEL_ID") ?? env("NEXT_PUBLIC_META_PIXEL_ID");
    const token = env("META_CAPI_TOKEN");
    if (!pixelId || !/^\d+$/.test(pixelId) || !token) return null;
    return { pixelId, token, testCode: env("META_CAPI_TEST_CODE") ?? null };
  }

  private url(pixelId: string): string {
    const base = (env("META_GRAPH_URL") ?? "https://graph.facebook.com").replace(/\/+$/, "");
    return `${base}/${env("WHATSAPP_GRAPH_VERSION") ?? "v24.0"}/${pixelId}/events`;
  }

  /** Manda el evento. null: sin configurar, no se intentó. Nunca lanza. */
  async send(ev: CapiEvent): Promise<CapiResult | null> {
    const cfg = this.config();
    if (!cfg) return null;
    const payload = capiPayload(ev, cfg.testCode);
    if (!payload) return { status: "skipped", error: "Sin datos del navegador: Meta no acepta un evento de la web sin ellos." };

    let error = "";
    for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, this.retryDelaysMs[attempt - 1]));
      let retry = false;
      try {
        const res = await this.http(this.url(cfg.pixelId), {
          method: "POST",
          headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(15_000),
        });
        const body = (await res.json().catch(() => ({}))) as { events_received?: number; error?: { message?: string; error_user_msg?: string; code?: number; error_subcode?: number } };
        if (res.ok && (body.events_received ?? 0) > 0) {
          this.log.log(`${ev.name} enviado a Meta${cfg.testCode ? " (modo prueba)" : ""}`);
          return { status: "sent" };
        }
        error = res.ok ? "Meta no registró el evento" : reasonOf(res.status, body);
        retry = res.status >= 500 || res.status === 429;
      } catch (e) {
        error = `Sin respuesta de Meta: ${(e as Error).message}`;
        retry = true;
      }
      if (!retry) break;
    }
    this.log.warn(`${ev.name} no llegó a Meta: ${error}`);
    return { status: "failed", error };
  }
}
