import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import type { Prisma } from "@prisma/client";
import {
  effectivePushPrefs,
  type PushNoticeKind,
  type PushState,
  type PushTestResult,
  type RegisterPushDeviceInput,
  type UpdatePushPrefsInput,
} from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { runJobInOrg } from "../../infra/tenant/job-org";
import type { InboxChangedPayload } from "../realtime/realtime.gateway";
import { PUSH_SENDER, type PushMessage, type PushSender } from "./fcm.sender";
import { aiAnswersAlone, chatNotice, noticeLocale, testNotice, wantsNotice, type NoticeInput } from "./push.rules";

export const PUSH_SETTLE_MS = Symbol("PUSH_SETTLE_MS");

/**
 * Cuánto se espera antes de decidir a quién avisar de un mensaje entrante.
 *
 * El aviso de la bandeja sale antes de que la automatización decida si la IA
 * atiende sola ese chat (en uno nuevo lo decide justo después). Sin esta
 * espera, cada chat nuevo sonaría como si hiciera falta una persona.
 */
const DEFAULT_SETTLE_MS = 1500;
const RETRY_AFTER_MS = 400;
const LOG_EVERY_MS = 30_000;

export interface DeliveryResult {
  /** Celulares a los que llegó. */
  sent: number;
  failed: number;
  /** Celulares que Firebase ya no reconoce y se olvidaron. */
  forgotten: number;
}

const NOTHING: DeliveryResult = { sent: 0, failed: 0, forgotten: 0 };

/** Los celulares que reciben avisos: los que siguen con la sesión abierta. */
const receiving = (now = new Date()): Prisma.DeviceWhereInput => ({
  isActive: true,
  session: { revokedAt: null, expiresAt: { gt: now } },
});

/**
 * Avisos al celular: qué celulares tiene cada persona, qué avisos quiere y el
 * envío cuando entra un mensaje o la IA pasa un chat.
 *
 * Un aviso que no sale nunca frena lo demás: el mensaje ya está guardado y la
 * bandeja ya lo enseña. Aquí todo fallo se registra y se sigue.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger("Push");
  private lastErrorLog = 0;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PUSH_SENDER) private readonly sender: PushSender,
    @Optional() @Inject(PUSH_SETTLE_MS) private readonly settleMs: number = DEFAULT_SETTLE_MS,
  ) {}

  // ── Lo que hace la app desde el celular ──────────────────────────────────

  /**
   * El celular se apunta (o vuelve a apuntarse: el mismo celular puede cambiar
   * de persona). Queda atado a la sesión con la que lo hizo.
   */
  async register(userId: string, sessionId: string, input: RegisterPushDeviceInput): Promise<void> {
    const data = {
      userId,
      sessionId,
      platform: input.platform,
      locale: input.locale ?? null,
      installationId: input.installationId ?? null,
      isActive: true,
      lastSeenAt: new Date(),
    };
    await this.prisma.device.upsert({ where: { pushToken: input.token }, update: data, create: { ...data, pushToken: input.token } });
    // Firebase cambia la dirección del celular de vez en cuando: la anterior de esa misma instalación sobra.
    if (input.installationId) {
      await this.prisma.device.deleteMany({ where: { installationId: input.installationId, pushToken: { not: input.token } } });
    }
  }

  /** Al cerrar sesión en el celular: deja de recibir avisos de esta persona. */
  async unregister(userId: string, token: string): Promise<void> {
    await this.prisma.device.deleteMany({ where: { userId, pushToken: token } });
  }

  async state(userId: string): Promise<PushState> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        pushPrefs: true,
        devices: { where: receiving(), orderBy: { lastSeenAt: "desc" }, select: { id: true, platform: true, lastSeenAt: true } },
      },
    });
    return {
      available: this.sender.ready,
      prefs: effectivePushPrefs(user?.pushPrefs),
      devices: (user?.devices ?? []).map((d) => ({ id: d.id, platform: d.platform, lastSeenAt: d.lastSeenAt.toISOString() })),
    };
  }

  async updatePrefs(userId: string, patch: UpdatePushPrefsInput): Promise<PushState> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { pushPrefs: true } });
    const next = { ...effectivePushPrefs(user?.pushPrefs), ...patch };
    await this.prisma.user.update({ where: { id: userId }, data: { pushPrefs: next as Prisma.InputJsonObject } });
    return this.state(userId);
  }

  /** «Probar aviso»: uno de prueba a los celulares de quien lo pide. */
  async sendTest(userId: string): Promise<PushTestResult> {
    if (!this.sender.ready) return { sent: 0, problem: "El servidor todavía no tiene configurados los avisos al celular." };
    const devices = await this.prisma.device.findMany({ where: { userId, ...receiving() }, select: { id: true, pushToken: true, locale: true } });
    if (!devices.length) return { sent: 0, problem: "Ningún celular tuyo está apuntado a los avisos. Abre la app en tu celular y acepta los avisos." };
    const result = await this.sendAll(devices.map((d) => ({ ...d, message: testNotice(noticeLocale(d.locale)) })));
    if (result.sent) return { sent: result.sent, problem: null };
    return { sent: 0, problem: "Firebase no entregó el aviso. Vuelve a abrir la app en el celular e inténtalo otra vez." };
  }

  // ── Cuándo se avisa ──────────────────────────────────────────────────────

  @OnEvent("inbox.changed")
  onInboxChanged(payload: InboxChangedPayload): void {
    if (!this.sender.ready) return;
    const { inbound, handoff } = payload;
    if (handoff) {
      void this.notify(payload.orgId, { kind: "handoff", conversationId: payload.conversationId, contactName: handoff.contactName, text: handoff.reason }, 0);
    }
    // Un mensaje viejo que Meta reenvía se guarda, pero no es motivo para hacer sonar un celular.
    if (inbound && !inbound.stale) {
      const kind: PushNoticeKind = inbound.isNew ? "newChat" : "reply";
      void this.notify(payload.orgId, { kind, conversationId: payload.conversationId, contactName: inbound.contactName, text: inbound.preview }, this.settleMs);
    }
  }

  /** Un flujo pide avisar a una persona concreta: le llega aunque tenga los avisos de chats apagados. */
  @OnEvent("flow.notice")
  onFlowNotice(payload: { orgId?: string; userId: string; conversationId: string; contactName: string; text: string }): void {
    if (!this.sender.ready) return;
    void (async () => {
      try {
        await runJobInOrg("Aviso de un flujo", payload.orgId, async () => {
          const devices = await this.prisma.device.findMany({ where: { userId: payload.userId, ...receiving() }, select: { id: true, pushToken: true, locale: true } });
          const message: PushMessage = {
            title: payload.contactName.slice(0, 80) || "Driony",
            body: payload.text.slice(0, 180),
            data: { kind: "flow", conversationId: payload.conversationId, path: `/?c=${payload.conversationId}` },
            tag: `flow-${payload.conversationId}`,
          };
          if (devices.length) await this.sendAll(devices.map((d) => ({ ...d, message })));
        });
      } catch (e) {
        this.logError(`Aviso de flujo en ${payload.conversationId}: ${(e as Error).message}`);
      }
    })();
  }

  /** Nunca lanza: lo llama un evento, y un aviso fallido no es un error de quien lo emitió. */
  private async notify(orgId: string | undefined, input: NoticeInput, waitMs: number): Promise<void> {
    try {
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      await runJobInOrg("Aviso al celular", orgId, () => this.deliver(input));
    } catch (e) {
      this.logError(`Aviso de ${input.conversationId}: ${(e as Error).message}`);
    }
  }

  /** Decide a quién le toca este aviso y lo envía a sus celulares. */
  async deliver(input: NoticeInput): Promise<DeliveryResult> {
    if (!this.sender.ready) return NOTHING;
    const convo = await this.prisma.conversation.findUnique({
      where: { id: input.conversationId },
      select: { id: true, orgId: true, assignedAgentId: true, aiMode: true, aiPausedUntil: true, contact: { select: { sourceId: true } } },
    });
    if (!convo) return NOTHING;

    const users = await this.prisma.user.findMany({
      where: { orgId: convo.orgId, isActive: true, devices: { some: receiving() } },
      select: {
        id: true,
        role: true,
        isActive: true,
        permissions: true,
        pushPrefs: true,
        sources: { select: { sourceId: true } },
        devices: { where: receiving(), select: { id: true, pushToken: true, locale: true } },
      },
    });
    const about = { id: convo.id, assignedAgentId: convo.assignedAgentId, sourceId: convo.contact?.sourceId ?? null, aiAlone: aiAnswersAlone(convo) };
    const targets = users
      .filter((u) => wantsNotice({ ...u, sourceIds: u.sources.map((s) => s.sourceId) }, input.kind, about))
      .flatMap((u) => u.devices.map((d) => ({ ...d, message: chatNotice(input, noticeLocale(d.locale)) })));
    if (!targets.length) return NOTHING;
    return this.sendAll(targets);
  }

  private async sendAll(targets: Array<{ id: string; pushToken: string; message: PushMessage }>): Promise<DeliveryResult> {
    const result: DeliveryResult = { sent: 0, failed: 0, forgotten: 0 };
    const gone: string[] = [];
    let lastDetail = "";
    await Promise.all(
      targets.map(async (target) => {
        let r = await this.sender.send(target.pushToken, target.message);
        if (!r.ok && r.retry) {
          await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
          r = await this.sender.send(target.pushToken, target.message);
        }
        if (r.ok) {
          result.sent++;
          return;
        }
        result.failed++;
        if (r.gone) gone.push(target.id);
        else lastDetail = r.detail;
      }),
    );
    if (gone.length) {
      result.forgotten = (await this.prisma.device.deleteMany({ where: { id: { in: gone } } })).count;
    }
    // Un celular que ya no existe es normal (la app se desinstaló); lo demás es un problema que hay que ver.
    if (result.failed > gone.length) this.logError(`${result.failed - gone.length} aviso(s) sin entregar: ${lastDetail}`);
    return result;
  }

  /** Con Firebase caído habría un error por mensaje: se dice una vez cada medio minuto. */
  private logError(message: string): void {
    const now = Date.now();
    if (now - this.lastErrorLog < LOG_EVERY_MS) return;
    this.lastErrorLog = now;
    this.logger.error(message);
  }
}
