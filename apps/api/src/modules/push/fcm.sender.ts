import { createSign } from "node:crypto";
import type { FcmConfig } from "./push.config";

/**
 * El envío de un aviso a un celular, por Firebase Cloud Messaging (su API
 * HTTP v1). Sin la librería de Firebase: son dos peticiones, una para pedir
 * permiso con la cuenta de servicio y otra para enviar.
 *
 * Android y iPhone van por el mismo sitio: Firebase entrega a los dos.
 */

export const PUSH_SENDER = Symbol("PUSH_SENDER");

export interface PushMessage {
  title: string;
  body: string;
  /** Lo que recibe la app al tocar el aviso. Solo textos. */
  data: Record<string, string>;
  /** Los avisos con la misma marca se pisan: un chat ocupa una sola línea en el celular. */
  tag?: string;
}

export type PushResult =
  | { ok: true }
  | {
      ok: false;
      /** Ese celular ya no existe para Firebase: hay que olvidarlo. */
      gone: boolean;
      /** Fallo pasajero: vale la pena reintentar. */
      retry: boolean;
      detail: string;
    };

export interface PushSender {
  /** Hay con qué enviar. Si no, `send` no se llama. */
  readonly ready: boolean;
  /** Por qué no está listo, dicho para una persona. */
  readonly problem: string | null;
  send(token: string, message: PushMessage, options?: { dryRun?: boolean }): Promise<PushResult>;
}

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TIMEOUT_MS = 10_000;
/** El permiso dura una hora; se renueva un poco antes. */
const RENEW_BEFORE_MS = 5 * 60_000;
/** Canal de avisos de la app en Android (lo crea la app al arrancar). */
export const ANDROID_CHANNEL = "chats";

const b64url = (value: string | Buffer): string => Buffer.from(value).toString("base64url");

/** La petición firmada con la que la cuenta de servicio pide permiso para enviar. */
export function serviceAccountJwt(config: FcmConfig, now = Date.now()): string {
  const iat = Math.floor(now / 1000);
  const header = { alg: "RS256", typ: "JWT", ...(config.privateKeyId ? { kid: config.privateKeyId } : {}) };
  const claims = { iss: config.clientEmail, scope: SCOPE, aud: config.tokenUri, iat, exp: iat + 3600 };
  const body = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = createSign("RSA-SHA256").update(body).sign(config.privateKey);
  return `${body}.${b64url(signature)}`;
}

/** El mensaje tal como lo espera Firebase. */
export function fcmMessage(token: string, message: PushMessage): Record<string, unknown> {
  const tag = message.tag;
  return {
    token,
    notification: { title: message.title, body: message.body },
    data: message.data,
    android: {
      priority: "HIGH",
      // Un aviso de un chat sirve hoy; mañana ya se verá en la bandeja.
      ttl: "86400s",
      notification: { channel_id: ANDROID_CHANNEL, sound: "default", ...(tag ? { tag } : {}) },
    },
    apns: {
      headers: { "apns-priority": "10", ...(tag ? { "apns-collapse-id": tag } : {}) },
      payload: { aps: { sound: "default", ...(tag ? { "thread-id": tag } : {}) } },
    },
  };
}

interface GoogleError {
  error?: { code?: number; message?: string; status?: string; details?: Array<{ errorCode?: string }> };
  error_description?: string;
}

/** Lo que respondió Firebase a un envío, traducido a qué hacer con ese celular. */
export function readSendResponse(status: number, body: GoogleError | null): PushResult {
  if (status >= 200 && status < 300) return { ok: true };
  const code = body?.error?.details?.find((d) => d.errorCode)?.errorCode ?? body?.error?.status ?? `HTTP ${status}`;
  const message = body?.error?.message ?? "";
  const badToken = code === "INVALID_ARGUMENT" && /registration token|not a valid fcm/i.test(message);
  // UNREGISTERED: la app se desinstaló o el celular cambió. SENDER_ID_MISMATCH:
  // ese celular se apuntó con otro proyecto de Firebase; con este no llegará nunca.
  const gone = code === "UNREGISTERED" || code === "SENDER_ID_MISMATCH" || status === 404 || badToken;
  const retry = status === 429 || status === 500 || status === 503;
  return { ok: false, gone, retry, detail: `${code}${message ? `: ${message}` : ""}` };
}

/** El fallo dicho para quien configura el servidor. */
export function explainPushError(detail: string): string {
  if (/invalid_grant|invalid_client|account not found|Invalid JWT/i.test(detail)) {
    return `Google no acepta la cuenta de servicio (${detail}). Descarga una clave nueva en Firebase › Configuración del proyecto › Cuentas de servicio y vuelve a ponerla en FCM_SERVICE_ACCOUNT.`;
  }
  if (/PERMISSION_DENIED|SERVICE_DISABLED|has not been used|is disabled/i.test(detail)) {
    return `Firebase no deja enviar con esta cuenta (${detail}). Revisa que «Firebase Cloud Messaging API (V1)» esté habilitada en el proyecto.`;
  }
  if (/NOT_FOUND|HTTP 404/i.test(detail) && /project/i.test(detail)) {
    return `Firebase no encuentra el proyecto (${detail}). El archivo de la cuenta de servicio es de otro proyecto o ya no existe.`;
  }
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|fetch failed|aborted|timeout/i.test(detail)) {
    return `No se pudo hablar con Google (${detail}). Revisa la salida a internet del servidor.`;
  }
  return detail;
}

export class FcmSender implements PushSender {
  readonly ready = true;
  readonly problem = null;
  private token: { value: string; until: number } | null = null;
  private asking: Promise<string> | null = null;

  constructor(private readonly config: FcmConfig) {}

  /** El permiso para enviar. Se pide una vez y se reutiliza hasta poco antes de caducar. */
  async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.until) return this.token.value;
    this.asking ??= this.askToken().finally(() => {
      this.asking = null;
    });
    return this.asking;
  }

  private async askToken(): Promise<string> {
    const res = await fetch(this.config.tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: serviceAccountJwt(this.config),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Aquí el error viene como texto («invalid_grant») y no como objeto.
    const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number; error?: unknown; error_description?: string } | null;
    if (!res.ok || !body?.access_token) {
      const why = typeof body?.error === "string" ? `${body.error}${body.error_description ? `: ${body.error_description}` : ""}` : `HTTP ${res.status}`;
      throw new Error(why);
    }
    const lifeMs = (body.expires_in ?? 3600) * 1000;
    this.token = { value: body.access_token, until: Date.now() + Math.max(lifeMs - RENEW_BEFORE_MS, 30_000) };
    return body.access_token;
  }

  async send(token: string, message: PushMessage, options: { dryRun?: boolean } = {}): Promise<PushResult> {
    try {
      const access = await this.accessToken();
      const res = await fetch(`${this.config.apiUrl}/v1/projects/${encodeURIComponent(this.config.projectId)}/messages:send`, {
        method: "POST",
        headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
        body: JSON.stringify({ ...(options.dryRun ? { validate_only: true } : {}), message: fcmMessage(token, message) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      // Un permiso rechazado no vale para el siguiente envío: se pide otro.
      if (res.status === 401) this.token = null;
      return readSendResponse(res.status, (await res.json().catch(() => null)) as GoogleError | null);
    } catch (e) {
      const cause = (e as { cause?: { code?: string } }).cause?.code;
      return { ok: false, gone: false, retry: true, detail: `${(e as Error).message}${cause ? ` (${cause})` : ""}` };
    }
  }
}

/** Sin cuenta de Firebase (o con una que no sirve): no se envía nada y se dice por qué. */
export class NoPushSender implements PushSender {
  readonly ready = false;
  constructor(readonly problem: string) {}
  async send(): Promise<PushResult> {
    return { ok: false, gone: false, retry: false, detail: this.problem };
  }
}
