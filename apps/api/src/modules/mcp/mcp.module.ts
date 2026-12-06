import { Module } from "@nestjs/common";
import { PublicApiModule } from "../public-api/public-api.module";
import { McpAuthGuard } from "./mcp-auth.guard";
import { McpController } from "./mcp.controller";

/** Servidor MCP: la API pública, servida a asistentes de IA. Ver mcp.controller.ts. */
@Module({
  imports: [PublicApiModule],
  controllers: [McpController],
  providers: [McpAuthGuard],
})
export class McpModule {}
