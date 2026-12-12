import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { Prisma } from "@prisma/client";
import {
  countryFromPhone,
  dialCodeOf,
  isValidPhone,
  mapMetaLeadFields,
  mergeLeadFields,
  parseMetaFormRules,
  splitLeadData,
  type LeadOrigin,
  phoneWithDefaultCountry,
  MessageAuthor,
  type MetaLeadDto,
  type MetaLeadField,
  type MetaLeadStatusValue,
} from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { findOrOpenConversation, withContactLock } from "../../infra/prisma/contact-lock";
import { runAsActor } from "../../infra/tenant/actor";
import { TenantService } from "../../infra/tenant/tenant.service";
import { LeadService } from "../leads/lead.service";
import { MessagingService } from "../messaging/messaging.service";
import { decideIntake, intakeDeal } from "../pipeline/intake";
import { fuenteAutomatica, fuenteAutomaticaExistente } from "../sources/fuente-automatica";
import { MetaGraphClient } from "./meta-graph.client";

/** Lo que el lead necesita de su página para decidir qué hacer. */
type LeadPage = {
  // Los leads llegan por webhook de Meta, sin petición del usuario detrás.
  // La empresa sale de la página conectada, que es quien recibió el lead.
  orgId: string;
  pageId: string;
  name: string;
  sourceId: string | null;
  tagIds: unknown;
  createDeal: boolean;
  dealStageId: string | null;
  formRules: unknown;
  newFormsEnter?: boolean;
  welcomeTemplateId: string | null;
};

export interface LeadgenNotification {
  leadgenId: string;
  pageId: string;
  formId?: string;
  adId?: string;
  /** Importado de los leads anteriores del formulario: sin bienvenida ni flujos. */
  backfill?: boolean;
  /** Cuándo se envió en Meta (los importados conservan su fecha). */
  createdTime?: string | null;
}

/**
 * Al crear el contacto: `silent` = sin plantilla de bienvenida ni flujos (importaciones y reprocesados);
 * `leadgenId` = el lead de Meta del que sale, para devolverle a Meta sus conversiones.
 */
type ContactOpts = {
  silent?: boolean;
  leadgenId?: string;
  /**
   * Con el contacto y la oportunidad ya creados, justo antes de avisar a los
   * flujos de «lead nuevo» y de enviar la bienvenida: ahí se guarda el lead.
   */
  onReady?: (made: { contactId: string; dealId: string | null }) => Promise<void>;
};

/** La fecha de envío que da Meta («2026-10-01T10:00:00+0000»), como Date; null si no viene o no se entiende. */
function sentAt(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const iso = raw.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(t);
}

/**
 * Procesa un lead de un formulario de Meta: lo descarga, crea o actualiza el
 * contacto y, según la configuración de la página, abre una oportunidad y
 * manda la plantilla de bienvenida por WhatsApp.
 */
@Injectable()
export class MetaLeadService {
  private readonly logger = new Logger("MetaLeads");

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly graph: MetaGraphClient,
    private readonly leads: LeadService,
    private readonly messaging: MessagingService,
    private readonly events: EventEmitter2,
  ) {}

  /** La regla de ese formulario en la página, si la tiene. */
  private ruleFor(page: LeadPage, formId: string | null | undefined) {
    return formId ? parseMetaFormRules(page.formRules).find((r) => r.formId === formId) : undefined;
  }

  /** Si los leads de ese formulario entran: lo que diga su regla o, sin regla, la política de la página para los nuevos. */
  private formEnters(page: LeadPage, formId: string | null | undefined): boolean {
    if (!formId) return true;
    const rule = this.ruleFor(page, formId);
    return rule ? rule.enabled : page.newFormsEnter !== false;
  }

  /**
   * Dónde va la oportunidad del lead: la etapa elegida para su formulario, la
   * de la página o ninguna. `stageId` null = primera del embudo predeterminado.
   */
  private dealTarget(page: LeadPage, formId: string | null | undefined): { stageId: string | null } | null {
    const rule = this.ruleFor(page, formId);
    if (rule?.stage === "none") return null;
    if (rule && rule.stage !== "page") return { stageId: rule.stage };
    return page.createDeal ? { stageId: page.dealStageId } : null;
  }

  async processNotification(note: LeadgenNotification): Promise<void> {
    // Meta reintenta el webhook si tardamos: no dupliques el lead. Uno que
    // falló al leerse en Meta sí se vuelve a intentar: es el reintento de la cola.
    const already = await this.prisma.metaLead.findUnique({
      where: { leadgenId: note.leadgenId },
    });
    if (already && already.status !== "ERROR") {
      this.logger.debug(`Lead ${note.leadgenId} ya procesado`);
      return;
    }

    const page = await this.prisma.metaPage.findUnique({
      where: { pageId: note.pageId },
    });
    if (!page || !page.isActive) {
      this.logger.warn(
        `Lead de una página no conectada (${note.pageId}): se ignora`,
      );
      return;
    }
    // Formulario apagado en Ajustes (o nuevo en una página que los deja esperando): sus leads no entran.
    if (!this.formEnters(page, note.formId)) {
      this.logger.log(`Lead ${note.leadgenId} del formulario ${note.formId}, desactivado: se ignora`);
      return;
    }

    let detail;
    try {
      detail = await this.graph.getLead(note.leadgenId, page.accessToken);
    } catch (e) {
      // Se deja constancia: el lead existe en Meta aunque no podamos leerlo.
      await this.record(note, page, [], {
        status: "ERROR",
        error: (e as Error).message.slice(0, 300),
      });
      throw e;
    }

    // El aviso de Meta puede no traer el formulario: con el del lead se mira otra vez.
    if (!note.formId && !this.formEnters(page, detail.formId)) {
      this.logger.log(`Lead ${note.leadgenId} del formulario ${detail.formId}, desactivado: se ignora`);
      return;
    }

    const mapped = mapMetaLeadFields(detail.fields, this.ruleFor(page, detail.formId ?? note.formId)?.fieldMap);
    const [formName, adInfo] = await Promise.all([
      detail.formId ? this.graph.getFormName(detail.formId, page.accessToken) : null,
      this.graph.getLeadAdInfo(note.leadgenId, page.accessToken),
    ]);
    const ad = { adName: adInfo?.adName ?? null, campaignName: adInfo?.campaignName ?? null, platform: adInfo?.platform ?? null };

    // Sin teléfono no se puede crear el contacto (es su identificador), así
    // que el lead queda en la bandeja de pendientes para revisarlo a mano.
    // Tampoco vale lo que no es un número (texto libre, uno demasiado corto, el
    // lead de la herramienta de pruebas de Meta): todos acabarían en un mismo
    // contacto sin teléfono, pisándose el nombre y los datos.
    const phone = await this.validPhone(mapped.phone);
    if (!phone) {
      await this.record(
        { ...note, formId: detail.formId ?? undefined },
        page,
        detail.fields,
        { status: "NO_PHONE", formName, ...ad, ...mapped, phone: null },
      );
      this.logger.log(`Lead ${note.leadgenId} sin un teléfono válido: queda pendiente`);
      return;
    }

    // El lead se guarda antes de que arranquen los flujos: uno que mueva la
    // oportunidad al instante necesita encontrarlo para que esa etapa llegue
    // a Meta (ConversionsService busca el lead de la oportunidad).
    const { contactId } = await this.createContact(page, { ...mapped, phone }, formName, ad, detail.formId ?? note.formId ?? null, {
      silent: !!note.backfill,
      leadgenId: note.leadgenId,
      onReady: (made) =>
        this.record({ ...note, formId: detail.formId ?? undefined }, page, detail.fields, { status: "PROCESSED", formName, ...ad, ...mapped, phone, ...made }),
    });
    this.logger.log(
      `Lead ${note.leadgenId} → contacto ${contactId} (${page.name})${note.backfill ? " [importado]" : ""}`,
    );
  }

  /** Crea/actualiza el contacto y dispara las acciones de la página. */
  private async createContact(
    page: LeadPage,
    mapped: ReturnType<typeof mapMetaLeadFields>,
    formName: string | null,
    ad: { adName: string | null; campaignName: string | null; platform?: string | null } = { adName: null, campaignName: null },
    formId: string | null = null,
    opts: ContactOpts = {},
  ): Promise<{ contactId: string; dealId: string | null }> {
    // Fuente: la del formulario si la tiene («auto» = la automática); si no, o
    // si ya no existe, la de la página. Etiquetas: las de los dos.
    const rule = this.ruleFor(page, formId);
    const formSourceId = rule && rule.source !== "page" && rule.source !== "auto" ? rule.source : null;
    const source =
      rule?.source === "auto"
        ? null
        : ((formSourceId && (await this.prisma.source.findUnique({ where: { id: formSourceId } }))) ||
          (page.sourceId ? await this.prisma.source.findUnique({ where: { id: page.sourceId } }) : null));
    const tagIds = [...new Set([...(Array.isArray(page.tagIds) ? (page.tagIds as string[]) : []), ...(rule?.tagIds ?? [])])];
    const tags = tagIds.length
      ? await this.prisma.tag.findMany({ where: { id: { in: tagIds } } })
      : [];

    // La persona y su interés se guardan aparte. Del formulario, al contacto va
    // lo que lo identifica y lo que la regla manda a un campo suyo; las
    // respuestas a las preguntas son del lead, que es la oportunidad. Sin
    // oportunidad (el formulario no las crea), se quedan en el contacto.
    const target = this.dealTarget(page, formId);
    const defs = await this.prisma.customField.findMany({ select: { key: true, label: true, entity: true } });
    const unmapped = new Set(mapped.unmapped ?? []);
    const split = splitLeadData({
      contact: Object.fromEntries(Object.entries(mapped.extra).filter(([k]) => !unmapped.has(k))),
      lead: mapped.lead ?? {},
      answers: Object.fromEntries(Object.entries(mapped.extra).filter(([k]) => unmapped.has(k))),
      defs,
      hasLead: !!target,
    });
    // Los utm_* van con el contacto: él guarda la primera campaña y la última.
    const fields: Record<string, string> = { ...split.contact, ...split.utms };
    if (mapped.email) fields.email = mapped.email;
    if (formName) fields.formulario = formName;
    if (ad.adName) fields.anuncio = ad.adName;
    if (ad.campaignName) fields.campana = ad.campaignName;

    const { id: contactId, announce } = await this.leads.ingestLead(
      {
        // Sin prefijo de país, el del número de WhatsApp de la empresa: así el
        // lead y su chat de WhatsApp son el mismo contacto.
        phone: phoneWithDefaultCountry(mapped.phone!, await this.defaultDialCode()),
        name: mapped.name ?? undefined,
        source: source?.name,
        tags: tags.map((t) => t.name),
        fields,
        integration: `Meta · ${page.name}`,
      },
      `Meta Lead Ads · ${page.name}`,
      { via: "meta", formName, formId, silent: !!opts.silent, hold: true },
    );
    if (!source) await this.formSource(page.orgId, contactId);

    // Un lead recién llegado es la primera etapa del embudo para Meta: se avisa
    // antes de crear la oportunidad, para que salga antes que los de su etapa.
    // Uno importado o reprocesado puede ser de hace semanas: no se avisa.
    const lead = opts.leadgenId ? { leadgenId: opts.leadgenId, pageId: page.pageId } : undefined;
    if (lead && !opts.silent) this.events.emit("meta_lead.received", { orgId: page.orgId, contactId, ...lead });

    // Cómo llegó este lead, tal como es hoy: se queda con la oportunidad.
    const origin: LeadOrigin = {
      form: formName,
      formId,
      campaign: ad.campaignName,
      ad: ad.adName,
      platform: ad.platform ?? null,
      utm: split.utms,
      at: new Date().toISOString(),
    };
    let dealId: string | null = null;
    if (target) {
      dealId = await runAsActor("system:meta", () =>
        this.createDeal(page.orgId, contactId, mapped.name, formName, target.stageId, !!opts.silent, lead, { fields: split.lead, origin }),
      );
      // No hubo dónde guardarlas (el embudo no tiene etapas): que no se pierdan.
      if (!dealId && Object.keys(split.lead).length) await this.keepOnContact(contactId, split.lead);
    }
    await opts.onReady?.({ contactId, dealId });
    // Los flujos de «lead nuevo» arrancan con la oportunidad ya en la etapa de
    // su formulario: si la crean ellos, no es otra.
    announce?.();
    // Un lead importado o reprocesado puede ser de hace semanas: no se le escribe solo.
    if (page.welcomeTemplateId && !opts.silent) {
      await this.sendWelcome(page.orgId, contactId, page.welcomeTemplateId);
    }

    return { contactId, dealId };
  }

  /** Respuestas que no pudieron ir a una oportunidad: se guardan en la ficha del contacto. */
  private async keepOnContact(contactId: string, fields: Record<string, string>): Promise<void> {
    const contact = await this.prisma.contact.findUnique({ where: { id: contactId }, select: { metadata: true } });
    const current = contact?.metadata && typeof contact.metadata === "object" ? (contact.metadata as Record<string, unknown>) : {};
    await this.prisma.contact.update({ where: { id: contactId }, data: { metadata: { ...current, ...fields } as Prisma.InputJsonValue } });
  }

  /**
   * Página sin fuente elegida: la automática «Formulario de Facebook». Solo si
   * el contacto no tiene fuente o tiene la automática «WhatsApp» (escribió por
   * el botón del formulario antes de que llegara el lead): una puesta a mano
   * se respeta.
   */
  private async formSource(orgId: string, contactId: string): Promise<void> {
    const formId = await fuenteAutomatica(this.prisma, orgId, "form");
    const whatsappId = await fuenteAutomaticaExistente(this.prisma, orgId, "whatsapp");
    await this.prisma.contact.updateMany({
      where: {
        id: contactId,
        OR: [{ sourceId: null }, ...(whatsappId ? [{ sourceId: whatsappId }] : [])],
      },
      data: { sourceId: formId },
    });
  }

  /**
   * El teléfono de un formulario en E.164 (con el prefijo de la empresa si no
   * trae el suyo), o null si falta o lo escrito no es un número de teléfono.
   */
  private async validPhone(raw: string | null | undefined): Promise<string | null> {
    if (!raw) return null;
    const phone = phoneWithDefaultCountry(raw, await this.defaultDialCode());
    return isValidPhone(phone) ? phone : null;
  }

  /** Prefijo del país del número de WhatsApp principal de la empresa («51»), o null. */
  private async defaultDialCode(): Promise<string | null> {
    const conn = await this.prisma.whatsappConnection.findFirst({
      where: { isActive: true, displayPhoneNumber: { not: null } },
      orderBy: { connectedAt: "asc" },
      select: { displayPhoneNumber: true },
    });
    const country = countryFromPhone(conn?.displayPhoneNumber);
    return country ? dialCodeOf(country.code) : null;
  }

  /**
   * Oportunidad en la etapa elegida (sin ella o si ya no existe, la primera
   * del embudo predeterminado). Como la entrada desde WhatsApp: si el cliente
   * ya tiene una en curso no se duplica, y una descartada por inactividad en
   * ese embudo vuelve. Avisa del cambio de etapa para que corran sus
   * automatizaciones, conversiones y flujos, salvo en silencio (leads
   * importados o reprocesados: el tablero se entera, las automatizaciones no).
   */
  private async createDeal(
    orgId: string,
    contactId: string,
    name: string | null,
    formName: string | null,
    stageId: string | null,
    silent = false,
    // El lead del que nace: va en el aviso de etapa porque aún no está guardado
    // y las conversiones de Meta lo necesitan para atribuirla.
    metaLead?: { leadgenId: string; pageId: string },
    // Lo que es del lead: sus respuestas y cómo llegó.
    data?: { fields: Record<string, string>; origin: LeadOrigin },
  ): Promise<string | null> {
    const select = { id: true, pipelineId: true } as const;
    const stage =
      (stageId ? await this.prisma.pipelineStage.findUnique({ where: { id: stageId }, select }) : null) ??
      (await this.prisma.pipelineStage.findFirst({ where: { pipeline: { isDefault: true } }, orderBy: { order: "asc" }, select }));
    if (!stage) {
      this.logger.warn("No hay etapas en el pipeline: no se creó la oportunidad");
      return null;
    }

    try {
      const { dealId, entered } = await withContactLock(this.prisma, contactId, async (tx) => {
        const last = await intakeDeal(tx, contactId);
        const decision = decideIntake(last, stage.pipelineId);
        // Otro formulario en un lead que sigue vivo: lo nuevo manda, lo demás se conserva.
        const kept = data && last && decision !== "create" ? { fields: mergeLeadFields(last.fields, data.fields) as Prisma.InputJsonValue, origin: data.origin as Prisma.InputJsonValue } : {};
        // Cada formulario que llega queda en el historial del lead, con lo que respondió ese día.
        const note = (id: string) =>
          data
            ? tx.dealEvent.create({
                data: {
                  orgId,
                  dealId: id,
                  kind: "form",
                  actor: "system:meta",
                  meta: { form: data.origin.form, campaign: data.origin.campaign, ad: data.origin.ad, fields: data.fields } as Prisma.InputJsonValue,
                },
              })
            : null;
        if (decision === "skip") {
          // Ya tiene una en curso: no se abre otra, pero sus respuestas van a esa.
          if (last && data) {
            await tx.deal.update({ where: { id: last.id }, data: kept });
            await note(last.id);
          }
          return { dealId: last?.id ?? null, entered: false };
        }
        if (decision === "restore" && last) {
          await tx.deal.update({ where: { id: last.id }, data: { discardedAt: null, discardReason: null, stageId: stage.id, ...kept } });
          await note(last.id);
          return { dealId: last.id, entered: true };
        }
        const created = await tx.deal.create({
          data: {
            orgId,
            contactId,
            stageId: stage.id,
            title: formName ? `${name ?? "Lead"} · ${formName}` : (name ?? "Lead de Meta"),
            ...(data ? { fields: data.fields as Prisma.InputJsonValue, origin: data.origin as Prisma.InputJsonValue } : {}),
          },
        });
        await note(created.id);
        return { dealId: created.id, entered: true };
      });
      if (!entered || !dealId) {
        this.logger.log(`El contacto ${contactId} ya tiene una oportunidad en curso: no se crea otra`);
        return dealId;
      }
      if (!silent) this.events.emit("deal.stage_changed", { orgId, dealId, contactId, stageId: stage.id, ...(metaLead ? { metaLead } : {}) });
      this.events.emit("pipeline.changed", { orgId, dealId });
      return dealId;
    } catch (e) {
      this.logger.warn(`No se pudo crear la oportunidad: ${(e as Error).message}`);
      return null;
    }
  }

  /**
   * Plantilla de bienvenida. Un lead nunca nos ha escrito, así que la ventana
   * de 24h está cerrada y solo una plantilla aprobada puede abrir el chat.
   */
  private async sendWelcome(
    orgId: string,
    contactId: string,
    templateId: string,
  ): Promise<void> {
    try {
      const conversation = await this.ensureConversation(orgId, contactId);
      await this.messaging.sendTemplateMessage(
        {
          conversationId: conversation,
          templateId,
          fill: {
            // {{1}} = nombre del contacto, que es el caso habitual.
            body: [{ index: 1, source: "contact_name" }],
            urlButtons: [],
          },
        },
        MessageAuthor.AI,
      );
    } catch (e) {
      this.logger.warn(
        `No se pudo enviar la bienvenida: ${(e as Error).message}`,
      );
    }
  }

  private async ensureConversation(
    orgId: string,
    contactId: string,
  ): Promise<string> {
    return (await findOrOpenConversation(this.prisma, contactId, { orgId, status: "OPEN" })).conversation.id;
  }

  private async record(
    note: LeadgenNotification,
    page: { pageId: string; orgId: string },
    fields: MetaLeadField[],
    extra: {
      status: MetaLeadStatusValue;
      error?: string;
      formName?: string | null;
      adName?: string | null;
      campaignName?: string | null;
      platform?: string | null;
      name?: string | null;
      phone?: string | null;
      email?: string | null;
      contactId?: string;
      dealId?: string | null;
    },
  ): Promise<void> {
    const data = {
      pageId: page.pageId,
      formId: note.formId ?? null,
      formName: extra.formName ?? null,
      adId: note.adId ?? null,
      adName: extra.adName ?? null,
      campaignName: extra.campaignName ?? null,
      platform: extra.platform ?? null,
      fieldData: fields as unknown as Prisma.InputJsonValue,
      name: extra.name ?? null,
      phone: extra.phone ?? null,
      email: extra.email ?? null,
      status: extra.status,
      error: extra.error ?? null,
      contactId: extra.contactId ?? null,
      ...(extra.dealId ? { dealId: extra.dealId } : {}),
    };
    // Si ya hay fila es la de un intento que falló: se actualiza con el resultado de este.
    await this.prisma.metaLead.upsert({
      where: { leadgenId: note.leadgenId },
      create: {
        // El lead es de la empresa de la página que lo recibió.
        orgId: page.orgId,
        leadgenId: note.leadgenId,
        ...data,
        // Un lead importado conserva la fecha en que se envió (Meta la manda con «+0000», sin los dos puntos).
        ...(sentAt(note.createdTime) ? { createdAt: sentAt(note.createdTime)! } : {}),
      },
      update: data,
    });
  }

  // ── Bandeja de leads ───────────────────────────────────────
  async listLeads(filter: { status?: MetaLeadStatusValue; pageId?: string; formId?: string } = {}): Promise<MetaLeadDto[]> {
    const rows = await this.prisma.metaLead.findMany({
      where: {
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.pageId ? { pageId: filter.pageId } : {}),
        ...(filter.formId ? { formId: filter.formId } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 200,
      include: { page: { select: { name: true } } },
    });
    return rows.map((r) => this.toDto(r));
  }

  private toDto(r: {
    id: string;
    leadgenId: string;
    pageId: string;
    page: { name: string };
    formId: string | null;
    formName: string | null;
    adName: string | null;
    campaignName: string | null;
    name: string | null;
    phone: string | null;
    email: string | null;
    status: string;
    error: string | null;
    contactId: string | null;
    fieldData: unknown;
    createdAt: Date;
  }): MetaLeadDto {
    return {
      id: r.id,
      leadgenId: r.leadgenId,
      pageId: r.pageId,
      pageName: r.page.name,
      formId: r.formId,
      formName: r.formName,
      adName: r.adName,
      campaignName: r.campaignName,
      name: r.name,
      phone: r.phone,
      email: r.email,
      status: r.status as MetaLeadStatusValue,
      error: r.error,
      contactId: r.contactId,
      fields: (r.fieldData as MetaLeadField[] | null) ?? [],
      createdAt: r.createdAt.toISOString(),
    };
  }

  /**
   * Vuelve a pasar un lead con la configuración actual del formulario: tras
   * corregir a dónde va cada pregunta, o si falló al leerlo. Uno que falló se
   * vuelve a pedir a Meta. Si ahora tiene teléfono, crea o actualiza el
   * contacto (en silencio: sin bienvenida ni flujos); si no, queda pendiente.
   */
  async reprocessLead(id: string): Promise<MetaLeadDto> {
    const lead = await this.prisma.metaLead.findUnique({ where: { id }, include: { page: true } });
    if (!lead) throw new NotFoundException("Lead no encontrado");
    let fields = (lead.fieldData as MetaLeadField[] | null) ?? [];
    let formId = lead.formId;
    let formName = lead.formName;
    let ad = { adName: lead.adName, campaignName: lead.campaignName, platform: lead.platform };
    if (lead.status === "ERROR" || fields.length === 0) {
      const detail = await this.graph.getLead(lead.leadgenId, lead.page.accessToken);
      fields = detail.fields;
      formId = detail.formId ?? formId;
      const [name, info] = await Promise.all([
        formId ? this.graph.getFormName(formId, lead.page.accessToken) : null,
        this.graph.getLeadAdInfo(lead.leadgenId, lead.page.accessToken),
      ]);
      formName = name ?? formName;
      if (info) ad = info;
    }
    if (!this.formEnters(lead.page, formId)) throw new BadRequestException("Ese formulario está apagado: actívalo para reprocesar sus leads.");

    const mapped = mapMetaLeadFields(fields, this.ruleFor(lead.page, formId)?.fieldMap);
    // El mismo número que recibe el contacto (E.164, con el prefijo de la empresa si falta). Uno
    // puesto a mano al convertirlo se conserva si el formulario no trae ninguno que valga.
    const phone = (await this.validPhone(mapped.phone)) ?? (await this.validPhone(lead.phone));
    const base = {
      fieldData: fields as unknown as Prisma.InputJsonValue,
      formId,
      formName,
      adName: ad.adName,
      campaignName: ad.campaignName,
      platform: ad.platform,
      name: mapped.name ?? lead.name,
      email: mapped.email ?? lead.email,
      error: null,
    };
    if (!phone) {
      const row = await this.prisma.metaLead.update({ where: { id }, data: { ...base, status: "NO_PHONE" }, include: { page: { select: { name: true } } } });
      return this.toDto(row);
    }
    const { contactId, dealId } = await this.createContact(lead.page, { ...mapped, phone }, formName, ad, formId, { silent: true });
    const row = await this.prisma.metaLead.update({
      where: { id },
      data: { ...base, phone, status: "PROCESSED", contactId, ...(dealId ? { dealId } : {}) },
      include: { page: { select: { name: true } } },
    });
    this.logger.log(`Lead ${lead.leadgenId} reprocesado → contacto ${contactId}`);
    return this.toDto(row);
  }

  /** Convierte a contacto un lead que llegó sin teléfono. */
  async convertLead(id: string, phone: string): Promise<{ contactId: string }> {
    const lead = await this.prisma.metaLead.findUnique({
      where: { id },
      include: { page: true },
    });
    if (!lead) throw new NotFoundException("Lead no encontrado");

    const fields = (lead.fieldData as MetaLeadField[] | null) ?? [];
    const mapped = { ...mapMetaLeadFields(fields, this.ruleFor(lead.page, lead.formId)?.fieldMap), phone };

    const { contactId, dealId } = await this.createContact(
      lead.page,
      mapped,
      lead.formName,
      { adName: lead.adName, campaignName: lead.campaignName, platform: lead.platform },
      lead.formId,
      { leadgenId: lead.leadgenId },
    );

    await this.prisma.metaLead.update({
      where: { id },
      data: { status: "PROCESSED", phone, contactId, error: null, ...(dealId ? { dealId } : {}) },
    });
    return { contactId };
  }

  async discardLead(id: string): Promise<{ ok: true }> {
    const lead = await this.prisma.metaLead.findUnique({ where: { id } });
    if (!lead) throw new NotFoundException("Lead no encontrado");
    await this.prisma.metaLead.delete({ where: { id } });
    return { ok: true };
  }
}
