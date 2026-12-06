import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import type { AccessTokenClaims } from "@crm/shared";
import { runInOrg } from "../../infra/tenant/tenant.context";
import { PermissionsService } from "./permissions.service";

/**
 * Nadie toca una conversación que no es de su empresa, y un vendedor solo las
 * de su alcance.
 *
 * Va en el controlador de mensajería entero: mira si la petición apunta a una
 * conversación (`/conversations/:id/...`, `body.conversationId`) o a un
 * mensaje (`body.messageId`) y comprueba que entra en el alcance del usuario.
 * Las rutas sin conversación (el listado) pasan; el listado se acota solo.
 *
 * Corre antes del interceptor que fija la empresa, así que entra en ella con
 * la del token: es la misma que usará el resto de la petición.
 *
 * La comprobación vale para todos, administradores incluidos. Lo que cuelga
 * de un chat (notas, ejecuciones y acciones de la IA) no lleva empresa propia:
 * se alcanza por el id del chat, así que este es el punto donde se decide si
 * ese id es suyo. Hasta el 2026-12-06 un administrador pasaba sin mirar, y con
 * el id de un chat de otra empresa leía sus notas o descartaba sus acciones.
 */
@Injectable()
export class ConversationAccessGuard implements CanActivate {
  constructor(private readonly perms: PermissionsService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<{
      user?: AccessTokenClaims;
      params?: Record<string, string>;
      body?: Record<string, unknown>;
      route?: { path?: string };
    }>();
    const user = req.user;
    if (!user) return true;
    // Un administrador no tiene alcance que mirar, pero el chat tiene que ser de su empresa igual.
    const admin = user.role === "ADMIN";

    const path = req.route?.path ?? "";
    const id = req.params?.id;
    const body = req.body ?? {};
    await runInOrg(user.org, async () => {
      if (id && /conversations\/:id/.test(path)) return this.perms.assertConversation(user.sub, id, admin);
      if (typeof body.conversationId === "string") return this.perms.assertConversation(user.sub, body.conversationId, admin);
      if (typeof body.messageId === "string") return this.perms.assertMessageConversation(user.sub, body.messageId, admin);
    });
    return true;
  }
}
