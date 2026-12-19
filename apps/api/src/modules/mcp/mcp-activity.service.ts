import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { API_KEY_ACTIVITY_DAYS, type ApiKeyActivity } from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { runInOrg } from "../../infra/tenant/tenant.context";
import { MCP_TOOLS } from "./mcp.tools";

/** Una llamada tal como se anota. */
export interface McpActivityEntry {
  orgId: string;
  apiKeyId: string;
  tool: string;
  write: boolean;
  ok: boolean;
  error?: string | null;
  detail?: string | null;
  client?: string | null;
  ms: number;
}

const DAY = 86_400_000;
const TITLES = new Map(MCP_TOOLS.map((t) => [t.name, t.title]));
const short = (s: string | null | undefined, max: number): string | null => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t ? (t.length > max ? `${t.slice(0, max - 1)}…` : t) : null;
};

/**
 * El registro de lo que hace cada clave por el servidor MCP: qué herramienta
 * llamó el asistente, si cambió algo y cómo salió. Sirve al dueño para ver qué
 * hace su asistente y a nosotros para investigar si una clave se usó mal.
 *
 * Nunca guarda lo que devolvió una herramienta ni el texto de un chat: solo un
 * resumen de con qué se llamó (ver `detail` en mcp.tools.ts).
 */
@Injectable()
export class McpActivityService {
  private readonly logger = new Logger("McpActivity");
  /** Cuándo se limpió lo viejo de cada empresa (una vez al día basta). */
  private readonly pruned = new Map<string, number>();

  constructor(private readonly prisma: PrismaService) {}

  /** Anota una llamada. No espera ni falla: el registro no debe frenar ni tumbar al asistente. */
  record(e: McpActivityEntry): void {
    void runInOrg(e.orgId, async () => {
      await this.prisma.apiKeyActivity.create({
        data: {
          orgId: e.orgId,
          apiKeyId: e.apiKeyId,
          via: "mcp",
          tool: e.tool.slice(0, 80),
          write: e.write,
          ok: e.ok,
          error: short(e.error, 200),
          detail: short(e.detail, 200),
          client: short(e.client, 120),
          ms: Math.max(0, Math.round(e.ms)),
        },
      });
      await this.pruneSometimes(e.orgId);
    }).catch((err: Error) => this.logger.warn(`No se pudo anotar la actividad de ${e.apiKeyId}: ${err.message}`));
  }

  /** Lo último que hizo una clave de esta empresa y sus cifras de la semana. */
  async forKey(apiKeyId: string, limit = 50): Promise<ApiKeyActivity> {
    const key = await this.prisma.apiKey.findUnique({ where: { id: apiKeyId }, select: { id: true } });
    if (!key) throw new NotFoundException("Clave no encontrada");
    const since = new Date(Date.now() - 7 * DAY);
    const [rows, calls, writes, failed] = await Promise.all([
      this.prisma.apiKeyActivity.findMany({ where: { apiKeyId }, orderBy: { createdAt: "desc" }, take: Math.min(Math.max(limit, 1), 200) }),
      this.prisma.apiKeyActivity.count({ where: { apiKeyId, createdAt: { gte: since } } }),
      this.prisma.apiKeyActivity.count({ where: { apiKeyId, createdAt: { gte: since }, write: true, ok: true } }),
      this.prisma.apiKeyActivity.count({ where: { apiKeyId, createdAt: { gte: since }, ok: false } }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        at: r.createdAt.toISOString(),
        tool: r.tool,
        title: TITLES.get(r.tool) ?? r.tool,
        write: r.write,
        ok: r.ok,
        error: r.error,
        detail: r.detail,
        client: r.client,
        ms: r.ms,
      })),
      week: { calls, writes, failed },
      keptDays: API_KEY_ACTIVITY_DAYS,
    };
  }

  /** Lo de más de 90 días se borra, sin tarea programada: al anotar, como mucho una vez al día por empresa. */
  private async pruneSometimes(orgId: string): Promise<void> {
    const now = Date.now();
    if (now - (this.pruned.get(orgId) ?? 0) < DAY) return;
    this.pruned.set(orgId, now);
    await this.prisma.apiKeyActivity.deleteMany({ where: { orgId, createdAt: { lt: new Date(now - API_KEY_ACTIVITY_DAYS * DAY) } } });
  }
}
