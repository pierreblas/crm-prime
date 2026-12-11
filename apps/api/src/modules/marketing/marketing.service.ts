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
  type MarketingReport,
  type MarketingRequestInput,
  type MarketingSlot,
} from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { runInOrg, runUnscoped } from "../../infra/tenant/tenant.context";
import { LeadService } from "../leads/lead.service";
import { ImplementationsService } from "../platform/implementations.service";
import { ReferralsService } from "../referrals/referrals.service";

/** Más que esto en un minuto, entre todos, ya no es gente llenando un formulario. */
const REQUESTS_PER_MINUTE = 20;
/** El mismo número otra vez en este rato es la misma solicitud (doble clic, recarga). */
const SAME_PHONE_MS = 10 * 60_000;
export const TOO_MANY_REQUESTS = "Hay muchas solicitudes en este momento. Inténtalo en unos minutos.";

const INTEREST: Record<MarketingInterest, { tag: string; title: string }> = {
  implementation: { tag: "implementación", title: "Implementación" },
  meeting: { tag: "reunión", title: "Reunión" },
};
const SLOT: Record<MarketingSlot, string> = { morning: "mañana", afternoon: "tarde" };
const SOURCE = "Landing de anuncios";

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
 * y la tabla que guarda de qué anuncio llegó cada cuenta y cada solicitud.
 */
@Injectable()
export class MarketingService {
  private readonly log = new Logger("Publicidad");

  constructor(
    private readonly prisma: PrismaService,
    private readonly leads: LeadService,
    private readonly impl: ImplementationsService,
    // Para anotar quién recomendó a quien manda una solicitud.
    @Optional() @Inject(ReferralsService) private readonly referrals: ReferralsService | null = null,
  ) {}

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
        select: { id: true },
      });
      this.log.log(`Solicitud de la landing: ${input.company} (${input.interest})${crm.dealId ? " · en el CRM propio" : ""}`);
      return { id: row.id, duplicate: false };
    });
  }

  /**
   * Una cuenta creada, con el anuncio del que llegó (o sin él: directo). Llega
   * por evento después del alta y nunca la hace fallar.
   */
  @OnEvent("organization.registered", { async: true })
  async recordSignup(e: { orgId: string; attribution: AdAttribution | null }): Promise<void> {
    try {
      await runUnscoped("publicidad: cuenta creada", () =>
        this.prisma.marketingConversion.create({ data: { kind: "signup", orgId: e.orgId, ...adColumns(e.attribution) }, select: { id: true } }),
      );
    } catch (err) {
      this.log.warn(`No se guardó el anuncio del alta ${e.orgId}: ${(err as Error).message}`);
    }
  }

  /** La pestaña «Publicidad»: por campaña (todo el periodo) y la lista (hasta 500, lo más nuevo primero). */
  async report(days: MarketingDays): Promise<MarketingReport> {
    return runUnscoped("publicidad: pestaña de la consola", async () => {
      const where = { createdAt: { gte: new Date(Date.now() - days * 86_400_000) } };
      const [all, list, own] = await Promise.all([
        this.prisma.marketingConversion.findMany({ where, select: { kind: true, utmSource: true, utmMedium: true, utmCampaign: true, referrer: true } }),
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
      }));
      return { days, crmReady: !!own, campaigns, conversions };
    });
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
            source: SOURCE,
            tags: ["landing", interest.tag],
            fields: Object.fromEntries(Object.entries(fields).filter((e): e is [string, string] => !!e[1])),
            integration: SOURCE,
          },
          null,
          { via: "webhook", formName: SOURCE },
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
