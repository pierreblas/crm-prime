import { Logger } from "@nestjs/common";
import { currentOrgId, isUnscoped, tenancyMode } from "../tenant/tenant.context";
import type { ReadFile, StorageHealth, StorageProvider, StoredFile } from "./storage.provider";

/**
 * Cada archivo es de la empresa que lo guardó.
 *
 * Es al almacén lo que el filtro por empresa es a la base: va envolviendo al
 * proveedor (disco o S3) y todo el CRM pasa por aquí, así que quien lee, envía
 * o borra un archivo no tiene que acordarse de comprobar de quién es.
 *
 * - Al guardar se anota la empresa en contexto.
 * - Al leer o borrar, un archivo de otra empresa es como si no existiera.
 *
 * Hasta el 2026-12-06 un archivo no tenía dueña: lo único que lo separaba de
 * otra empresa era que su id (un UUID) no se puede adivinar. Con ese id en la
 * mano se podía descargar, reenviar por WhatsApp o adjuntar a una plantilla.
 *
 * Lo que queda abierto, a propósito:
 * - Los archivos de antes de este cambio, que no tienen dueña anotada: se
 *   siguen leyendo como hasta ahora (por su id).
 * - `runUnscoped()`: las tareas de la plataforma que cruzan empresas.
 * - Una instalación de una sola empresa sin empresa en contexto: no hay nada
 *   de lo que aislarse.
 */
export class OwnedStorage implements StorageProvider {
  private readonly logger = new Logger("Storage");

  constructor(
    private readonly inner: StorageProvider,
    private readonly mode: "single" | "multi" = tenancyMode,
  ) {}

  get name(): string {
    return this.inner.name;
  }

  /** ¿Puede la operación en curso tocar un archivo de esa dueña? */
  private allowed(owner: string | null | undefined): boolean {
    if (!owner || isUnscoped()) return true;
    const org = currentOrgId();
    if (org) return org === owner;
    // Sin empresa en contexto: en la nube no se sirve nada con dueña.
    return this.mode !== "multi";
  }

  async save(buffer: Buffer, mimeType: string, originalName: string, orgId?: string | null): Promise<StoredFile> {
    const owner = orgId ?? currentOrgId();
    if (!owner && this.mode === "multi" && !isUnscoped()) {
      // No se pierde el archivo (puede ser lo que acaba de mandar un cliente), pero queda sin dueña: que se vea.
      this.logger.warn(`Se guardó «${originalName.slice(0, 80)}» sin empresa en contexto: queda sin dueña`);
    }
    return this.inner.save(buffer, mimeType, originalName, owner);
  }

  async read(id: string): Promise<ReadFile | null> {
    const file = await this.inner.read(id);
    return file && this.allowed(file.orgId) ? file : null;
  }

  ownerOf(id: string): Promise<string | null> {
    return this.inner.ownerOf(id);
  }

  async remove(id: string): Promise<void> {
    // Sin saber de quién es (el almacén no responde), no se borra: `ownerOf` lanza.
    if (!isUnscoped() && !this.allowed(await this.inner.ownerOf(id))) return;
    await this.inner.remove(id);
  }

  health(): Promise<StorageHealth> {
    return this.inner.health();
  }
}
