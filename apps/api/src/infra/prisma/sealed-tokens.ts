import { Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { decryptSecret, encryptSecret } from "../../common/utils/secret-box";

/**
 * Los accesos de Meta (el de cada página de Facebook y el de cada número de
 * WhatsApp) se guardan cifrados, con la misma caja que las claves de IA y los
 * accesos de TikTok.
 *
 * Se hace aquí, en el cliente de la base, y no en cada servicio: hay más de
 * veinte sitios que los usan y uno olvidado dejaría de enviar WhatsApp (leería
 * el texto cifrado) o guardaría un acceso en claro. Con esto ningún servicio
 * sabe que van cifrados: al escribir se cifran y al leer llegan abiertos,
 * también cuando vienen colgando de otra consulta (el canal de un chat).
 *
 * Lo guardado antes de este cambio está en claro y se lee igual; la API lo
 * cifra al arrancar (SealTokensService).
 */
const SEALED = /^v1:[\w-]+:[\w-]+:[\w-]+$/;
const logger = new Logger("Accesos");
const reported = new Set<string>();

export const isSealed = (stored: string): boolean => SEALED.test(stored);

/**
 * El acceso listo para usar. Vacío si no se puede abrir (se cambió el secreto
 * del servidor): quien lo use lo trata como «sin conectar» y se vuelve a
 * conectar el número o la página.
 */
export function openToken(stored: string): string {
  if (!stored || !isSealed(stored)) return stored;
  const open = decryptSecret(stored);
  if (open !== null) return open;
  // Una vez por acceso: se lee con cada mensaje y llenaría el log.
  if (!reported.has(stored)) {
    reported.add(stored);
    logger.error(
      "No se pudo abrir un acceso de Meta guardado. ¿Cambió JWT_ACCESS_SECRET (o APP_ENCRYPTION_KEY)? Hay que volver a conectar ese número o esa página.",
    );
  }
  return "";
}

type Data = Record<string, unknown>;

/** Los datos de una escritura, con el acceso cifrado. No toca el objeto de quien llama. */
export function sealData(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(sealData);
  if (!data || typeof data !== "object") return data;
  const d = data as Data;
  const value = d.accessToken;
  if (typeof value === "string" && value) return { ...d, accessToken: encryptSecret(value) };
  if (value && typeof value === "object") {
    const set = (value as { set?: unknown }).set;
    if (typeof set === "string" && set) return { ...d, accessToken: { set: encryptSecret(set) } };
  }
  return data;
}

/** Las partes de una operación que llevan datos: `data` y, en un upsert, `create` y `update`. */
export function sealArgs(args: unknown): unknown {
  if (!args || typeof args !== "object") return args;
  const a = { ...(args as Data) };
  for (const key of ["data", "create", "update"]) if (key in a) a[key] = sealData(a[key]);
  return a;
}

const seal = {
  async $allOperations({ args, query }: { args: unknown; query: (args: never) => Promise<unknown> }) {
    return query(sealArgs(args) as never);
  },
};
const open = {
  accessToken: {
    needs: { accessToken: true },
    compute: (row: { accessToken: string }) => openToken(row.accessToken),
  },
} as const;

export const sealedTokensExtension = Prisma.defineExtension({
  name: "sealed-meta-tokens",
  query: { whatsappConnection: seal, metaPage: seal },
  result: { whatsappConnection: open, metaPage: open },
});

// ── Lo ya guardado ───────────────────────────────────────────
/** Las tablas con un acceso de Meta. Nombres fijos: nunca vienen de fuera. */
const TABLES = [
  { table: "whatsapp_connections", label: "números de WhatsApp" },
  { table: "meta_pages", label: "páginas de Facebook" },
] as const;

interface RawClient {
  $queryRawUnsafe<T>(sql: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(sql: string, ...values: unknown[]): Promise<number>;
}
export interface TokenReport {
  label: string;
  total: number;
  sealed: number;
  plain: number;
  /** Cifrados que este servidor no puede abrir. */
  unreadable: number;
  changed: number;
}

/**
 * Recorre los accesos guardados tal como están en la base y, según `mode`,
 * solo los cuenta, cifra los que siguen en claro o los deja en claro (para
 * volver a una versión anterior). Cada fila se cambia solo si sigue como se
 * leyó: si entretanto alguien reconectó el número, no se pisa.
 */
export async function convertStoredTokens(db: RawClient, mode: "report" | "seal" | "open"): Promise<TokenReport[]> {
  const out: TokenReport[] = [];
  for (const { table, label } of TABLES) {
    const rows = await db.$queryRawUnsafe<{ id: string; accessToken: string }[]>(`SELECT "id", "accessToken" FROM "${table}"`);
    const r: TokenReport = { label, total: rows.length, sealed: 0, plain: 0, unreadable: 0, changed: 0 };
    for (const row of rows) {
      const stored = row.accessToken;
      const sealed = isSealed(stored);
      const plain = sealed ? decryptSecret(stored) : stored;
      if (sealed) r.sealed++;
      else if (stored) r.plain++;
      if (sealed && plain === null) r.unreadable++;
      let next: string | null = null;
      if (mode === "seal" && !sealed && stored) {
        next = encryptSecret(stored);
        // Antes de tirar el original, que lo cifrado se pueda abrir.
        if (decryptSecret(next) !== stored) throw new Error(`No se pudo comprobar el cifrado (${label})`);
      }
      if (mode === "open" && sealed && plain !== null) next = plain;
      if (next === null) continue;
      r.changed += await db.$executeRawUnsafe(`UPDATE "${table}" SET "accessToken" = $1 WHERE "id" = $2 AND "accessToken" = $3`, next, row.id, stored);
    }
    out.push(r);
  }
  return out;
}
