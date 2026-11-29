/**
 * La cuenta de Firebase con la que se envían los avisos al celular.
 *
 * Va en una sola variable, FCM_SERVICE_ACCOUNT: el archivo de «cuenta de
 * servicio» que se descarga de Firebase, tal cual o en base64 (lo cómodo en un
 * .env, porque el archivo trae comillas y saltos de línea).
 *
 * Sin la variable no hay avisos y no pasa nada más: el CRM funciona igual.
 */

export interface FcmConfig {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  privateKeyId: string | null;
  /** Dónde se pide el permiso para enviar. Viene en el archivo. */
  tokenUri: string;
  /** La API de envío. Solo se cambia en las pruebas. */
  apiUrl: string;
}

export class PushConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`FCM_SERVICE_ACCOUNT no sirve para enviar avisos:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "PushConfigError";
  }
}

const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const DEFAULT_API_URL = "https://fcm.googleapis.com";

/** Sin las comillas con que a veces se envuelve el valor en un .env. El archivo en sí empieza por «{», nunca por una comilla. */
function unquote(value: string): string {
  const v = value.trim();
  const q = v[0];
  return v.length > 1 && (q === "'" || q === '"') && v.endsWith(q) ? v.slice(1, -1).trim() : v;
}

function parseAccount(raw: string): Record<string, unknown> | null {
  const text = unquote(raw);
  const candidates = text.startsWith("{") ? [text] : [Buffer.from(text, "base64").toString("utf8"), text];
  for (const candidate of candidates) {
    try {
      const value: unknown = JSON.parse(candidate);
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {
      /* se prueba la siguiente forma */
    }
  }
  return null;
}

/** null = sin configurar (no hay avisos). Lanza PushConfigError si la variable está pero no sirve. */
export function pushConfig(env: Record<string, string | undefined> = process.env): FcmConfig | null {
  const raw = env.FCM_SERVICE_ACCOUNT?.trim();
  if (!raw) return null;

  const account = parseAccount(raw);
  if (!account) {
    throw new PushConfigError([
      "no se puede leer: tiene que ser el archivo .json de la cuenta de servicio de Firebase, pegado tal cual o en base64",
    ]);
  }

  const text = (key: string): string => (typeof account[key] === "string" ? (account[key] as string).trim() : "");
  const problems: string[] = [];
  if (account.type && account.type !== "service_account") {
    problems.push("no es una cuenta de servicio (ese archivo es otro: el de la app, google-services.json, no vale aquí)");
  }
  const projectId = text("project_id");
  const clientEmail = text("client_email");
  // En un .env los saltos de línea de la clave suelen llegar escritos como «\n».
  const privateKey = text("private_key").replace(/\\n/g, "\n").trim();
  if (!projectId) problems.push("falta «project_id»");
  if (!clientEmail) problems.push("falta «client_email»");
  if (!privateKey) problems.push("falta «private_key»");
  else if (!privateKey.includes("PRIVATE KEY")) problems.push("«private_key» no es una clave privada");
  if (problems.length) throw new PushConfigError(problems);

  return {
    projectId,
    clientEmail,
    privateKey,
    privateKeyId: text("private_key_id") || null,
    tokenUri: text("token_uri") || DEFAULT_TOKEN_URI,
    apiUrl: (env.FCM_API_URL?.trim() || DEFAULT_API_URL).replace(/\/+$/, ""),
  };
}

/** La configuración dicha para una persona. Nunca enseña la clave. */
export function describePushConfig(config: FcmConfig | null): string[] {
  if (!config) return ["Avisos al celular: sin configurar (falta FCM_SERVICE_ACCOUNT)"];
  return [
    "Avisos al celular: Firebase Cloud Messaging",
    `  Proyecto:  ${config.projectId}`,
    `  Cuenta:    ${config.clientEmail}`,
  ];
}
