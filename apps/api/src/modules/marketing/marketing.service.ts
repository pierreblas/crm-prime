import { HttpException, HttpStatus, Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import {
  BUSINESS_TYPES,
  CONTACT_EMAIL_KEY,
  normalizeReferralCode,
  type AdAttribution,
  type BusinessType,
  type MarketingConversionDto,
  type MarketingDays,
  type MarketingInterest,
  type MarketingMetaStatus,
  type MarketingReport,
  type MarketingRequestInput,
  type MarketingSlot,
  type MetaBrowser,
} from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { runInOrg, runUnscoped } from "../../infra/tenant/tenant.context";
import { LeadService } from "../leads/lead.service";
import { ImplementationsService } from "../platform/implementations.service";
import { ReferralsService } from "../referrals/referrals.service";
import { MetaCapi, type CapiEvent } from "./meta-capi";

/** Lo que avisa el alta (OrganizationService) al crear una empresa. */
export interface OrganizationRegistered {
  orgId: string;
  attribution: AdAttribution | null;
  /** Su navegador, para la API de conversiones de Meta. */
  browser?: MetaBrowser | null;
  /** Quien la creó: solo viaja cifrado en el aviso a Meta. */
  admin?: { email: string; phone: string | null; name: string } | null;
}

/** Más que esto en un minuto, entre todos, ya no es gente llenando un formulario. */
const REQUESTS_PER_MINUTE = 20;
/** El mismo número otra vez en este rato es la misma solicitud (doble clic, recarga). */
const SAME_PHONE_MS = 10 * 60_000;
export const TOO_MANY_REQUESTS = "Hay muchas solicitudes en este momento. Inténtalo en unos minutos.";

/** Cada pedido: su etiqueta y su título en el CRM propio, y la página pública de la que sale. */
const LANDING = { source: "Landing de anuncios", path: "/empieza" };
const INTEREST: Record<MarketingInterest, { tag: string; title: string; source: string; path: string }> = {
  implementation: { tag: "implementación", title: "Implementación", ...LANDING },
  meeting: { tag: "reunión", title: "Reunión", ...LANDING },
  diagnosis: { tag: "diagnóstico", title: "Diagnóstico", source: "Página de diagnóstico", path: "/diagnostico" },
};
const SLOT: Record<MarketingSlot, string> = { morning: "mañana", afternoon: "tarde" };

/** Cuántas conversiones trae la lista de la pestaña. */
const REPORT_LIST = 500;

/** De dónde vino: la fuente del UTM, la web de la que venía (sin www) o «directo». */
export function sourceOf(r: { utmSource: string | null; referrer: string | null }): string {
  if (r.utmSource) return r.utmSource;
  if (r.referrer) {
    try {
      return new URL(r.referrer).hostname.replace(/^www\./, "");
    } catch {
      /* referrer raro: cuenta como directo */
    }
  }
  return "directo";
}

/** Las columnas del anuncio en la tabla. */
function adColumns(a: AdAttribution | null | undefined) {
  return {
    utmSource: a?.utmSource ?? null,
    utmMedium: a?.utmMedium ?? null,
    utmCampaign: a?.utmCampaign ?? null,
    utmContent: a?.utmContent ?? null,
    utmTerm: a?.utmTerm ?? null,
    fbclid: a?.fbclid ?? null,
    landingPath: a?.landingPath ?? null,
    referrer: a?.referrer ?? null,
    firstSeenAt: a?.firstSeenAt ? new Date(a.firstSeenAt) : null,
    eventId: a?.eventId ?? null,
  };
}

/**
 * La publicidad de Driony: las solicitudes de la landing de anuncios (/empieza)
 * y de la página de diagnóstico (/diagnostico), y la tabla que guarda de qué anuncio llegó cada cuenta y cada solicitud.
 */
@Injectable()
export class MarketingService {
  private readonly log = new Logger("Publicidad");
  /** Avisos a Meta en curso: van después de responder, sin hacer esperar a nadie. */
  private readonly inflight = new Set<Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly leads: LeadService,
    private readonly impl: ImplementationsService,
    // Para anotar quién recomendó a quien manda una solicitud.
    @Optional() @Inject(ReferralsService) private readonly referrals: ReferralsService | null = null,
    // La API de conversiones de Meta; sin el píxel y la clave en el servidor no manda nada.
    @Optional() @Inject(MetaCapi) private readonly capi: MetaCapi | null = null,
  ) {}

  /**
   * Avisa a Meta de una cuenta o una solicitud ya guardada y anota en su fila
   * cómo terminó. No espera ni lanza: lo que falle queda en la fila y en el log.
   */
  private toMeta(rowId: string, ev: CapiEvent): void {
    if (!this.capi) return;
    const capi = this.capi;
    const job = (async () => {
      try {
        const r = await capi.send(ev);
        if (!r) return; // sin configurar: la fila queda sin estado
        await runUnscoped("publicidad: aviso a Meta", () =>
          this.prisma.marketingConversion.update({
            where: { id: rowId },
            data: { metaStatus: r.status, metaError: r.status === "sent" ? null : r.error.slice(0, 300), metaAt: new Date() },
            select: { id: true },
          }),
        );
      } catch (e) {
        this.log.warn(`No se anotó el aviso a Meta de ${rowId}: ${(e as Error).message}`);
      }
    })();
    this.inflight.add(job);
    void job.finally(() => this.inflight.delete(job));
  }

  /** Espera los avisos a Meta en curso (las pruebas, y al apagar). */
  async metaSettled(): Promise<void> {
    while (this.inflight.size) await Promise.all([...this.inflight]);
  }

  /**
   * Guarda la solicitud y, si hay empresa propia, la mete a su CRM como lead con
   * una oportunidad. El CRM nunca hace perder la solicitud: si falla, se guarda igual.
   */
  async createRequest(input: MarketingRequestInput): Promise<{ id: string; duplicate: boolean }> {
    return runUnscoped("publicidad: solicitud de la landing", async () => {
      const lastMinute = await this.prisma.marketingConversion.count({
        where: { kind: "request", createdAt: { gte: new Date(Date.now() - 60_000) } },
      });
      if (lastMinute >= REQUESTS_PER_MINUTE) throw new HttpException(TOO_MANY_REQUESTS, HttpStatus.TOO_MANY_REQUESTS);
      const recent = await this.prisma.marketingConversion.findFirst({
        where: { kind: "request", phone: input.phone, createdAt: { gte: new Date(Date.now() - SAME_PHONE_MS) } },
        select: { id: true },
      });
      if (recent) return { id: recent.id, duplicate: true };

      const crm = await this.toOwnCrm(input);
      // Llegó con el enlace de un cliente: se anota quién lo recomendó. No da
      // saldo; sirve para que el operador ponga el referido cuando cierre la venta.
      const referrer = (await this.referrals?.lookup(input.referralCode).catch(() => null)) ?? null;
      const row = await this.prisma.marketingConversion.create({
        data: {
          kind: "request",
          name: input.name,
          phone: input.phone,
          email: input.email ?? null,
          company: input.company,
          businessType: input.businessType ?? null,
          interest: input.interest,
          preferredDate: input.preferredDate ?? null,
          preferredSlot: input.preferredSlot ?? null,
          message: input.message ?? null,
          ...adColumns(input.attribution),
          crmContactId: crm.contactId,
          crmDealId: crm.dealId,
          referralCode: referrer ? normalizeReferralCode(input.referralCode) : null,
          referrerOrgId: referrer?.orgId ?? null,
        },
        select: { id: true, createdAt: true, eventId: true },
      });
      this.log.log(`Solicitud de ${INTEREST[input.interest].path}: ${input.company} (${input.interest})${crm.dealId ? " · en el CRM propio" : ""}`);
      this.toMeta(row.id, {
        name: "Lead",
        // El id del píxel del navegador: Meta se queda con uno de los dos.
        eventId: row.eventId ?? `request-${row.id}`,
        at: row.createdAt,
        fallbackPath: INTEREST[input.interest].path,
        person: { email: input.email, phone: input.phone, name: input.name },
        browser: input.browser,
        attribution: input.attribution,
        custom: { content_name: INTEREST[input.interest].title },
      });
      return { id: row.id, duplicate: false };
    });
  }

  /**
   * Una cuenta creada, con el anuncio del que llegó (o sin él: directo). Llega
   * por evento después del alta y nunca la hace fallar.
   */
  @OnEvent("organization.registered", { async: true })
  async recordSignup(e: OrganizationRegistered): Promise<void> {
    let row: { id: string; createdAt: Date; eventId: string | null };
    try {
      row = await runUnscoped("publicidad: cuenta creada", () =>
        this.prisma.marketingConversion.create({
          data: { kind: "signup", orgId: e.orgId, ...adColumns(e.attribution) },
          select: { id: true, createdAt: true, eventId: true },
        }),
      );
    } catch (err) {
      this.log.warn(`No se guardó el anuncio del alta ${e.orgId}: ${(err as Error).message}`);
      return;
    }
    this.toMeta(row.id, {
      name: "CompleteRegistration",
      eventId: row.eventId ?? `signup-${e.orgId}`,
      at: row.createdAt,
      fallbackPath: "/signup",
      person: { email: e.admin?.email, phone: e.admin?.phone, name: e.admin?.name, externalId: e.orgId },
      browser: e.browser,
      attribution: e.attribution,
    });
  }

  /** La pestaña «Publicidad»: por campaña (todo el periodo) y la lista (hasta 500, lo más nuevo primero). */
  async report(days: MarketingDays): Promise<MarketingReport> {
    return runUnscoped("publicidad: pestaña de la consola", async () => {
      const where = { createdAt: { gte: new Date(Date.now() - days * 86_400_000) } };
      const [all, list, own] = await Promise.all([
        this.prisma.marketingConversion.findMany({
          where,
          select: { kind: true, utmSource: true, utmMedium: true, utmCampaign: true, referrer: true, metaStatus: true, metaError: true, metaAt: true },
        }),
        this.prisma.marketingConversion.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take: REPORT_LIST,
          include: { org: { select: { id: true, name: true, slug: true } } },
        }),
        this.impl.ownCrm().catch(() => null),
      ]);

      const groups = new Map<string, MarketingReport["campaigns"][number]>();
      for (const r of all) {
        const g = { source: sourceOf(r), medium: r.utmMedium ?? null, campaign: r.utmCampaign ?? null };
        const key = JSON.stringify(g);
        const row = groups.get(key) ?? { ...g, signups: 0, requests: 0 };
        if (r.kind === "signup") row.signups++;
        else row.requests++;
        groups.set(key, row);
      }
      const campaigns = [...groups.values()].sort((a, b) => b.signups + b.requests - (a.signups + a.requests));

      const referrerIds = [...new Set(list.map((r) => r.referrerOrgId).filter((id): id is string => !!id))];
      const referrers = referrerIds.length
        ? new Map((await this.prisma.organization.findMany({ where: { id: { in: referrerIds } }, select: { id: true, name: true } })).map((o) => [o.id, o]))
        : new Map<string, { id: string; name: string }>();
      const urls = await this.impl.ownDealUrls(list.map((r) => r.crmDealId).filter((id): id is string => !!id)).catch(() => new Map<string, string>());
      const conversions: MarketingConversionDto[] = list.map((r) => ({
        id: r.id,
        kind: r.kind === "signup" ? "signup" : "request",
        createdAt: r.createdAt.toISOString(),
        org: r.org ?? null,
        name: r.name,
        phone: r.phone,
        email: r.email,
        company: r.company,
        businessType: r.businessType,
        interest: (r.interest as MarketingInterest | null) ?? null,
        preferredDate: r.preferredDate,
        preferredSlot: (r.preferredSlot as MarketingSlot | null) ?? null,
        message: r.message,
        utmSource: r.utmSource,
        utmMedium: r.utmMedium,
        utmCampaign: r.utmCampaign,
        utmContent: r.utmContent,
        utmTerm: r.utmTerm,
        fbclid: r.fbclid,
        landingPath: r.landingPath,
        referrer: r.referrer,
        firstSeenAt: r.firstSeenAt ? new Date(r.firstSeenAt).toISOString() : null,
        crmUrl: r.crmDealId ? (urls.get(r.crmDealId) ?? null) : null,
        referredBy: (r.referrerOrgId && referrers.get(r.referrerOrgId)) || null,
        meta: (r.metaStatus as MarketingMetaStatus | null) ?? null,
        metaError: r.metaError ?? null,
      }));
      return { days, crmReady: !!own, campaigns, conversions, meta: this.metaSummary(all) };
    });
  }

  /** Cómo va la API de conversiones de Meta en el periodo: enviados, los que no llegaron y el último motivo. */
  private metaSummary(rows: { metaStatus: string | null; metaError: string | null; metaAt: Date | null }[]): MarketingReport["meta"] {
    const cfg = this.capi?.config() ?? null;
    let sent = 0;
    let failed = 0;
    let last: { at: number; error: string } | null = null;
    for (const r of rows) {
      if (r.metaStatus === "sent") sent++;
      else if (r.metaStatus === "failed" || r.metaStatus === "skipped") {
        failed++;
        const at = r.metaAt?.getTime() ?? 0;
        if (!last || at > last.at) last = { at, error: r.metaError ?? "Sin motivo" };
      }
    }
    return { configured: !!cfg, testMode: !!cfg?.testCode, sent, failed, lastError: last?.error ?? null };
  }

  /** Lead y oportunidad en la empresa propia; lo que falle queda en null y en el log. */
  private async toOwnCrm(input: MarketingRequestInput): Promise<{ contactId: string | null; dealId: string | null }> {
    const none = { contactId: null, dealId: null };
    const own = await this.impl.ownCrm().catch(() => null);
    if (!own) return none;
    const interest = INTEREST[input.interest];
    const a = input.attribution;
    const fields: Record<string, string | null | undefined> = {
      empresa: input.company,
      [CONTACT_EMAIL_KEY]: input.email,
      rubro: input.businessType ? (BUSINESS_TYPES[input.businessType as BusinessType]?.label ?? input.businessType) : null,
      dia_preferido: input.preferredDate,
      franja: input.preferredSlot ? SLOT[input.preferredSlot] : null,
      mensaje: input.message,
      utm_source: a?.utmSource,
      utm_medium: a?.utmMedium,
      utm_campaign: a?.utmCampaign,
      utm_content: a?.utmContent,
      utm_term: a?.utmTerm,
    };
    let contactId: string;
    try {
      const lead = await runInOrg(own.orgId, () =>
        this.leads.ingestLead(
          {
            phone: input.phone,
            name: input.name,
            source: interest.source,
            tags: ["landing", interest.tag],
            fields: Object.fromEntries(Object.entries(fields).filter((e): e is [string, string] => !!e[1])),
            integration: interest.source,
          },
          null,
          { via: "webhook", formName: interest.source },
        ),
      );
      contactId = lead.id;
    } catch (e) {
      this.log.warn(`La solicitud de ${input.company} no entró al CRM propio: ${(e as Error).message}`);
      return none;
    }
    try {
      const deal = await this.impl.createOwnDeal(own, contactId, `${interest.title} · ${input.company}`);
      return { contactId, dealId: deal.id };
    } catch (e) {
      this.log.warn(`La solicitud de ${input.company} quedó sin oportunidad en el CRM propio: ${(e as Error).message}`);
      return { contactId, dealId: null };
    }
  }
}
