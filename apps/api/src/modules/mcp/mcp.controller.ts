import { All, Controller, OnModuleDestroy, Req, Res, UseGuards } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { toNodeHandler, type NodeMcpRequestHandler } from "@modelcontextprotocol/node";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AuthenticatedApiKey } from "../api-keys/api-key.service";
import { PublicApiService } from "../public-api/public-api.service";
import { PublicProductsService } from "../public-api/public-products.service";
import { McpAuthGuard } from "./mcp-auth.guard";
import { callerAuth, createDrionyMcpHandler, type CallerAuth } from "./mcp.server";

/**
 * El servidor MCP de Driony (`/mcp`): la puerta para que un asistente de IA
 * (Claude, ChatGPT, Cursor…) consulte y opere el CRM de una empresa.
 *
 * Queda fuera de `/api/v1` (ver common/global-prefix.ts) porque su dirección
 * es la que la gente pega en su asistente: corta y sin versión; el protocolo
 * negocia la suya.
 *
 * El guardia verifica la clave; aquí solo se le pasa al servidor quién llama.
 */
@ApiExcludeController()
@Controller("mcp")
@UseGuards(McpAuthGuard)
export class McpController implements OnModuleDestroy {
  private readonly handler: ReturnType<typeof createDrionyMcpHandler>;
  private readonly node: NodeMcpRequestHandler;

  constructor(api: PublicApiService, products: PublicProductsService) {
    this.handler = createDrionyMcpHandler({ api, products });
    this.node = toNodeHandler(this.handler);
  }

  @All()
  async handle(
    @Req() req: IncomingMessage & { apiKey: AuthenticatedApiKey; auth?: CallerAuth; body?: unknown },
    @Res() res: ServerResponse,
  ): Promise<void> {
    const key = req.apiKey;
    req.auth = callerAuth({ id: key.id, name: key.name, orgId: key.orgId, scopes: key.scopes });
    await this.node(req, res, req.body);
  }

  async onModuleDestroy(): Promise<void> {
    await this.handler.close();
  }
}
