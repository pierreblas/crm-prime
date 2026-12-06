import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from "@nestjs/common";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { RawBodyRequest } from "@nestjs/common";
import type { Request } from "express";
import { isLocalDev } from "../../common/utils/dev-mode";
import { IntegrationSettingsService } from "../integrations/integration-settings.service";

/**
 * Valida la firma X-Hub-Signature-256 de los webhooks de Meta.
 * El app secret sale de Ajustes › Integraciones (con respaldo en
 * WHATSAPP_APP_SECRET).
 *
 * Sin app secret no hay forma de saber quién envía: el webhook se RECHAZA.
 * La única excepción es el desarrollo local, donde se prueba sin cuenta de
 * Meta. Hasta el 2026-12-06 pasaba con un aviso en cualquier entorno, y
 * quien conociera la dirección podía inyectar mensajes de cualquier cliente.
 */
@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  private readonly logger = new Logger("WebhookSignature");

  constructor(private readonly settings: IntegrationSettingsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const secret = (await this.settings.whatsappAppSecret()) ?? "";
    if (!secret) {
      if (isLocalDev()) {
        this.logger.warn(
          "Sin app secret de WhatsApp: firma del webhook NO verificada (desarrollo local). Configúralo en Ajustes › Integraciones.",
        );
        return true;
      }
      this.logger.error(
        "Webhook de Meta RECHAZADO: no hay app secret con el que comprobar la firma. " +
          "Ponlo en Ajustes › Integraciones (o en WHATSAPP_APP_SECRET) para volver a recibir mensajes.",
      );
      throw new UnauthorizedException("Firma inválida");
    }

    const req = context
      .switchToHttp()
      .getRequest<RawBodyRequest<Request>>();
    const header = req.headers["x-hub-signature-256"];
    const raw = req.rawBody;
    if (!header || typeof header !== "string" || !raw) {
      throw new UnauthorizedException("Firma ausente");
    }

    const expected =
      "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
    const a = Buffer.from(header);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException("Firma inválida");
    }
    return true;
  }
}
