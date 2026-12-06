import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { ApiKeyService, type AuthenticatedApiKey } from "../api-keys/api-key.service";

type Headers = Record<string, string | string[] | undefined>;

/**
 * La credencial que presenta el asistente. Claude la manda en la cabecera que
 * la persona eligió al añadir el conector (`Authorization` o `x-api-key`), con
 * o sin «Bearer» delante; Cursor y Claude Code, como `Authorization: Bearer`.
 * Nunca se lee de la dirección: una URL acaba en registros e historiales.
 */
export function credentialFrom(headers: Headers): string | null {
  const header = (name: string): string | null => {
    const v = headers[name];
    return typeof v === "string" && v.trim() ? v.trim() : null;
  };
  const auth = header("authorization");
  if (auth) return auth.replace(/^bearer(\s+|$)/i, "").trim() || null;
  return header("x-api-key");
}

/**
 * Quién puede hablar con el servidor MCP: una clave de API de Driony. La clave
 * dice de qué empresa son los datos y qué puede hacer el asistente; deja
 * `req.apiKey`, de donde `TenantInterceptor` saca la empresa, igual que en la
 * API pública.
 */
@Injectable()
export class McpAuthGuard implements CanActivate {
  constructor(private readonly keys: ApiKeyService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ headers: Headers; apiKey?: AuthenticatedApiKey }>();
    const presented = credentialFrom(req.headers);
    if (!presented) {
      throw new UnauthorizedException(
        "Falta la clave de API de Driony. Créala en Ajustes › Claves de API y envíala en la cabecera Authorization: Bearer crm_…",
      );
    }
    const key = presented.startsWith("crm_") ? await this.keys.verify(presented) : null;
    if (!key) throw new UnauthorizedException("Clave de API inválida o revocada");
    req.apiKey = key;
    return true;
  }
}
