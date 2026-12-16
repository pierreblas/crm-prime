import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { runInOrg, runUnscoped } from "../../infra/tenant/tenant.context";
import { supportReplyText } from "./support.logic";

/** Lo que el navegador del cliente escucha para volver a pedir su chat. */
export interface SupportChangedPayload {
  orgId: string;
  userId: string;
}

/**
 * El lado de la Bandeja del chat de soporte. Lo usa MessagingService (por eso
 * vive en MessagingModule y no depende de él): cuando el equipo responde una
 * conversación del canal «support», la respuesta se copia al hilo del cliente,
 * que es de SU empresa; cuando el equipo abre el chat, lo del cliente queda
 * como visto.
 *
 * Las dos operaciones cruzan empresas a propósito y de la forma más estrecha
 * posible: se busca el hilo por (cuenta de soporte, contacto) sin filtrar, y
 * todo lo que se escribe va dentro de la empresa dueña del hilo.
 */
@Injectable()
export class SupportBridge {
  private readonly logger = new Logger("Soporte");

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
  ) {}

  private findThread(supportOrgId: string, contactId: string) {
    return runUnscoped("soporte: el hilo del cliente de una conversación de la Bandeja de soporte", () =>
      this.prisma.supportThread.findFirst({
        where: { supportOrgId, contactId },
        select: { id: true, orgId: true, userId: true },
      }),
    );
  }

  /**
   * Respuesta del equipo: al hilo del cliente. Idempotente (el id del mensaje
   * de la Bandeja es único en el hilo): un reintento no la duplica. Lanza con
   * un motivo legible si no se puede entregar; el envío queda «falló».
   */
  async deliverReply(message: {
    id: string;
    orgId: string;
    type: string;
    content: string | null;
    interactive: unknown;
    createdAt: Date;
    conversation: { contactId: string };
  }): Promise<void> {
    const text = supportReplyText(message);
    const thread = await this.findThread(message.orgId, message.conversation.contactId);
    if (!thread) throw new Error("Este chat de soporte ya no tiene a quién responder: la persona o su empresa ya no están en Driony.");
    await runInOrg(thread.orgId, async () => {
      await this.prisma.supportMessage.upsert({
        where: { supportMessageId: message.id },
        create: {
          orgId: thread.orgId,
          threadId: thread.id,
          direction: "out",
          text,
          status: "delivered",
          supportMessageId: message.id,
        },
        update: {},
      });
      await this.prisma.supportThread.update({ where: { id: thread.id }, data: { lastMessageAt: new Date() } });
    });
    this.events.emit("support.changed", { orgId: thread.orgId, userId: thread.userId } satisfies SupportChangedPayload);
  }

  /** El equipo abrió el chat en la Bandeja: lo que escribió el cliente queda como visto. */
  async seenByTeam(conversation: { orgId: string; contactId: string }): Promise<void> {
    const thread = await this.findThread(conversation.orgId, conversation.contactId);
    if (!thread) return;
    const r = await runInOrg(thread.orgId, () =>
      this.prisma.supportMessage.updateMany({
        where: { threadId: thread.id, direction: "in", status: "delivered" },
        data: { status: "read" },
      }),
    );
    if (r.count) this.events.emit("support.changed", { orgId: thread.orgId, userId: thread.userId } satisfies SupportChangedPayload);
  }

  /** Sin await en quien lo llama: que un fallo aquí no rompa abrir el chat. */
  seenByTeamSoon(conversation: { orgId: string; contactId: string }): void {
    void this.seenByTeam(conversation).catch((e: Error) => this.logger.warn(`No se marcó como visto: ${e.message}`));
  }
}
