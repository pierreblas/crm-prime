import { Module } from "@nestjs/common";
import { PublicApiModule } from "../public-api/public-api.module";
import { McpActivityController } from "./mcp-activity.controller";
import { McpActivityService } from "./mcp-activity.service";
import { McpAuthGuard } from "./mcp-auth.guard";
import { McpLimits } from "./mcp-limits";
import { McpController } from "./mcp.controller";

/** Servidor MCP: la API pública, servida a asistentes de IA. Ver mcp.controller.ts. */
@Module({
  imports: [PublicApiModule],
  controllers: [McpController, McpActivityController],
  // Una sola cuenta de límites para todo el proceso: la comparten el guardia y las herramientas.
  providers: [McpAuthGuard, McpActivityService, { provide: McpLimits, useFactory: () => new McpLimits() }],
})
export class McpModule {}
