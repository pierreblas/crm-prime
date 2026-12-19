import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import { Role, type ApiKeyActivity } from "@crm/shared";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { McpActivityService } from "./mcp-activity.service";

/**
 * Lo que hizo una clave por el servidor MCP, para la pantalla de Ajustes ›
 * Claves de API. Solo administradores, y solo de las claves de su empresa.
 */
@Controller("api-keys")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
export class McpActivityController {
  constructor(private readonly activity: McpActivityService) {}

  @Get(":id/activity")
  forKey(@Param("id") id: string, @Query("limit") limit?: string): Promise<ApiKeyActivity> {
    const n = Number(limit);
    return this.activity.forKey(id, Number.isFinite(n) && n > 0 ? n : 50);
  }
}
