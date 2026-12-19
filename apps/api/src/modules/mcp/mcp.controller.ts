import { All, Controller, OnModuleDestroy, Req, Res, UseGuards } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { toNodeHandler, type NodeMcpRequestHandler } from "@modelcontextprotocol/node";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AuthenticatedApiKey } from "../api-keys/api-key.service";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { PublicApiService } from "../public-api/public-api.service";
import { PublicProductsService } from "../public-api/public-products.service";
import { McpActivityService } from "./mcp-activity.service";
import { McpAuthGuard } from "./mcp-auth.guard";
import { McpLimits } from "./mcp-limits";
import { callerAuth, createDrionyMcpHandler, type CallerAuth } from "./mcp.server";

const NO_STORE = "no-store, no-transform";

/**
 * Lo que sale por aquí son datos del negocio: que ningún intermediario lo
 * guarde. La librería del protocolo pone su propio `Cache-Control` al
 * responder (`no-cache`, que permite guardar): se fija aquí el definitivo, lo
 * ponga como lo ponga (`setHeader` o en `writeHead`).
 */
export function forceNoStore(res: ServerResponse): void {
  const setHeader = res.setHeader.bind(res);
  res.setHeader = ((name: string, value: number | string | readonly string[]) =>
    setHeader(name, name.toLowerCase() === "cache-control" ? NO_STORE : value)) as typeof res.setHeader;
  const writeHead = res.writeHead.bind(res) as (status: number, ...rest: unknown[]) => ServerResponse;
  res.writeHead = ((status: number, ...rest: unknown[]) => {
    const cleaned = rest.map((part) => {
      // Cabeceras como lista plana [nombre, valor, …]: fuera la pareja de caché.
      if (Array.isArray(part)) {
        const flat = part as unknown[];
        return flat.filter((item, i) => {
          const name = i % 2 === 0 ? item : flat[i - 1];
          return !(typeof name === "string" && name.toLowerCase() === "cache-control");
        });
      }
      if (part && typeof part === "object") {
        return Object.fromEntries(Object.entries(part as Record<string, unknown>).filter(([k]) => k.toLowerCase() !== "cache-control"));
      }
      return part;
    });
    setHeader("Cache-Control", NO_STORE);
    return writeHead(status, ...cleaned);
  }) as typeof res.writeHead;
  setHeader("Cache-Control", NO_STORE);
}

/** La zona horaria de quien no ha abierto nunca la agenda (la de serie de Driony). */
const DEFAULT_TIMEZONE = "America/Lima";

/**
 * El servidor MCP de Driony (`/mcp`): la puerta para que un asistente de IA
 * (Claude, ChatGPT, Cursor…) consulte y opere el CRM de una empresa.
 *
 * Queda fuera de `/api/v1` (ver common/global-prefix.ts) porque su dirección
 * es la que la gente pega en su asistente: corta y sin versión; el protocolo
 * negocia la suya.
 *
 * El guardia verifica la clave; aquí solo se le pasa al servidor quién llama.
 * Cada llamada a una herramienta pasa por el límite de su clave y queda en el
 * registro de actividad (mcp.server.ts).
 */
@ApiExcludeController()
@Controller("mcp")
@UseGuards(McpAuthGuard)
export class McpController implements OnModuleDestroy {
  private readonly handler: ReturnType<typeof createDrionyMcpHandler>;
  private readonly node: NodeMcpRequestHandler;

  constructor(api: PublicApiService, products: PublicProductsService, prisma: PrismaService, limits: McpLimits, activity: McpActivityService) {
    this.handler = createDrionyMcpHandler(
      {
        api,
        products,
        limits: limits.options,
        // Corre dentro del contexto de la empresa de la clave (lo abre runTool).
        account: async (caller) => {
          const [org, agenda] = await Promise.all([
            prisma.organization.findUnique({ where: { id: caller.orgId }, select: { name: true } }),
            prisma.bookingSettings.findFirst({ select: { timezone: true } }),
          ]);
          return { company: org?.name ?? "", timezone: agenda?.timezone || DEFAULT_TIMEZONE };
        },
      },
      { limits, activity },
    );
    this.node = toNodeHandler(this.handler);
  }

  @All()
  async handle(
    @Req() req: IncomingMessage & { apiKey: AuthenticatedApiKey; auth?: CallerAuth; body?: unknown },
    @Res() res: ServerResponse,
  ): Promise<void> {
    const key = req.apiKey;
    const agent = req.headers["user-agent"];
    req.auth = callerAuth({ id: key.id, name: key.name, orgId: key.orgId, scopes: key.scopes, client: typeof agent === "string" ? agent : null });
    forceNoStore(res);
    res.setHeader("X-Content-Type-Options", "nosniff");
    await this.node(req, res, req.body);
  }

  async onModuleDestroy(): Promise<void> {
    await this.handler.close();
  }
}
