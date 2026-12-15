import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { ContactDeleteImpact, DeleteContactsResult } from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";
import { PermissionsService } from "../permissions/permissions.service";

const NOTHING: ContactDeleteImpact = { contacts: 0, conversations: 0, messages: 0, deals: 0, bookings: 0, emails: 0 };

/**
 * Eliminar contactos, uno o varios (como en Kommo).
 *
 * Solo con el permiso «Eliminar contactos y oportunidades» (los
 * administradores lo tienen; a un vendedor se lo activa un administrador) y
 * solo los contactos que esa persona ve: los demás de la lista ni se cuentan
 * ni se borran.
 *
 * La base borra con el contacto sus chats (y mensajes, notas, flujos en
 * curso), oportunidades, citas, correos y etiquetas; llamadas y leads de Meta
 * se quedan sin contacto. Lo programado para esos chats (respuestas de la IA,
 * esperas de flujos, envíos) comprueba que siguen existiendo y se para solo.
 */
@Injectable()
export class ContactDeleteService {
  private readonly logger = new Logger(ContactDeleteService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly events: EventEmitter2,
    private readonly perms: PermissionsService,
  ) {}

  /** Cuánto se iría: se enseña antes de confirmar. */
  async impact(userId: string, ids: string[]): Promise<ContactDeleteImpact> {
    await this.perms.assertAction(userId, "delete");
    const found = await this.visible(userId, ids);
    if (!found.length) return NOTHING;
    const of = { contactId: { in: found } };
    const [conversations, messages, deals, bookings, emails] = await Promise.all([
      this.prisma.conversation.count({ where: of }),
      this.prisma.message.count({ where: { conversation: of } }),
      this.prisma.deal.count({ where: of }),
      this.prisma.booking.count({ where: of }),
      this.prisma.email.count({ where: of }),
    ]);
    return { contacts: found.length, conversations, messages, deals, bookings, emails };
  }

  async delete(userId: string, ids: string[]): Promise<DeleteContactsResult> {
    await this.perms.assertAction(userId, "delete");
    const found = await this.visible(userId, ids);
    if (!found.length) return { deleted: 0 };
    const { count } = await this.prisma.contact.deleteMany({ where: { id: { in: found } } });
    const orgId = this.tenant.orgId();
    this.logger.log(`Empresa ${orgId}: el usuario ${userId} eliminó ${count} contacto${count === 1 ? "" : "s"}`);
    // Las pantallas abiertas del equipo quitan esos chats, tarjetas y citas.
    this.events.emit("inbox.changed", { conversationId: "", orgId });
    this.events.emit("pipeline.changed", { dealId: "", orgId });
    this.events.emit("bookings.changed", { bookingId: "", orgId });
    return { deleted: count };
  }

  private async visible(userId: string, ids: string[]): Promise<string[]> {
    const scope = await this.perms.contactWhere(userId);
    const rows = await this.prisma.contact.findMany({
      where: { id: { in: [...new Set(ids)] }, ...(scope ?? {}) },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }
}
