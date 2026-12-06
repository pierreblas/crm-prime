import { CanActivate, ExecutionContext, Injectable, NotFoundException } from "@nestjs/common";
import { isLocalDev } from "../utils/dev-mode";

/**
 * Rutas que solo existen en desarrollo local (ver `isLocalDev`). Fuera de ahí
 * responden 404, como si no estuvieran: va el primero de los guardias, para
 * que en producción ni siquiera se mire la sesión.
 */
@Injectable()
export class DevOnlyGuard implements CanActivate {
  canActivate(_context: ExecutionContext): boolean {
    if (!isLocalDev()) throw new NotFoundException();
    return true;
  }
}
