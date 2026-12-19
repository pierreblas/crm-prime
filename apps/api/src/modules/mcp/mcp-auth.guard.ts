import { CanActivate, ExecutionContext, Injectable, Logger, UnauthorizedException } from "@nestjs/common";
import { ApiKeyService, type AuthenticatedApiKey } from "../api-keys/api-key.service";
import { McpLimits } from "./mcp-limits";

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

/** Una clave con la forma de las de Driony: `crm_` + 8 hex + `_` + 48 hex. Lo demás ni se busca. */
const KEY_SHAPE = /^crm_[0-9a-f]{8}_[0-9a-f]{48}$/;

/** De dónde viene la petición, para el aviso de intentos fallidos (detrás de Cloudflare, la cabecera que él pone). */
export function callerIp(req: { headers: Headers; ip?: string }): string {
  const one = (name: string): string | null => {
    const v = req.headers[name];
    const first = (Array.isArray(v) ? v[0] : v)?.split(",")[0]?.trim();
    return first && /^[0-9a-fA-F:.]{3,45}$/.test(first) ? first : null;
  };
  return one("cf-connecting-ip") ?? one("x-forwarded-for") ?? req.ip ?? "?";
}

/**
 * Quién puede hablar con el servidor MCP: una clave de API de Driony. La clave
 * dice de qué empresa son los datos y qué puede hacer el asistente; deja
 * `req.apiKey`, de donde `TenantInterceptor` saca la empresa, igual que en la
 * API pública.
 */
@Injectable()
export class McpAuthGuard implements CanActivate {
  private readonly logger = new Logger("McpAuth");

  constructor(
    private readonly keys: ApiKeyService,
    private readonly limits: McpLimits,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ headers: Headers; ip?: string; apiKey?: AuthenticatedApiKey }>();
    const presented = credentialFrom(req.headers);
    if (!presented) {
      throw new UnauthorizedException(
        "Falta la clave de API de Driony. Créala en Ajustes › Claves de API y envíala en la cabecera Authorization: Bearer crm_…",
      );
    }
    // Lo que no tiene forma de clave no llega a la base de datos.
    const key = KEY_SHAPE.test(presented) ? await this.keys.verify(presented) : null;
    if (!key) {
      const ip = callerIp(req);
      if (this.limits.authFailed(ip)) {
        this.logger.warn(`Muchos intentos con claves que no valen desde ${ip} (más de ${this.limits.options.failedAuthPer5Min} en 5 minutos)`);
      }
      // Sin distinguir el motivo: no se dice si la clave existe, caducó o es de una empresa suspendida.
      throw new UnauthorizedException("Clave de API inválida, caducada o revocada");
    }
    req.apiKey = key;
    return true;
  }
}
