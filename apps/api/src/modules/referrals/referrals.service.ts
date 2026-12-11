import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import {
  REFERRAL_PARAM,
  inTrial,
  newReferralCode,
  normalizeReferralCode,
  referralStatus,
  type AdjustCreditInput,
  type BillingCreditKind,
  type PlatformReferralDto,
  type ReferralProgramDto,
  type ReferralReportDto,
  type ReferralSettings,
  type ReferralStateDto,
} from "@crm/shared";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { TenantService } from "../../infra/tenant/tenant.service";
import { runUnscoped } from "../../infra/tenant/tenant.context";
import { webBaseUrl } from "../auth/system-email";
import { creditBalance, lockCredit } from "../billing/billing-credit";
import { BillingService } from "../billing/billing.service";
import { REFERRAL_SETTINGS_ID, readReferralSettings } from "../billing/referral-settings";

/**
 * Referidos: el código de cada empresa, quién recomendó a quién y lo que ven
 * de ello la empresa y el operador.
 *
 * La tabla `referrals` une dos empresas, así que es de la plataforma (sin RLS):
 * este servicio es quien acota a mano qué ve cada una. El saldo y el premio los
 * lleva el cobro (BillingService); aquí solo se leen.
 *
 * El operador enciende o apaga el programa y fija los dos importes desde la
 * consola (`referral_settings`). Apagado no hay enlaces, ni franja, ni entran
 * referidos nuevos; el saldo ya dado se sigue usando y los referidos que ya
 * existen siguen dando premio.
 */
@Injectable()
export class ReferralsService {
  private readonly log = new Logger("Referidos");

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    @Optional() @Inject(BillingService) private readonly billing: BillingService | null = null,
  ) {}

  /** El servidor puede ofrecer el programa: la nube con el cobro en línea activo. */
  available(): boolean {
    return !!this.billing?.enabled();
  }

  /** Los ajustes del programa si el interruptor de la consola está encendido; si no, null. */
  private async on(): Promise<ReferralSettings | null> {
    const { settings } = await readReferralSettings(this.prisma);
    return settings.enabled ? settings : null;
  }

  private currency(): string {
    return this.billing?.currency() ?? "USD";
  }

  /** El enlace para recomendar: la portada con el código. Vale igual en cualquier página pública. */
  private link(code: string): string {
    return `${webBaseUrl()}/?${REFERRAL_PARAM}=${code}`;
  }

  /**
   * El bloque «Recomienda Driony» de la empresa en curso: su enlace, su saldo,
   * lo ganado y sus referidos. De cada referido sale solo el nombre, desde
   * cuándo y cómo va: nunca su plan ni lo que paga. Con el programa apagado no
   * hay enlace (ni se le crea código), pero su saldo y sus referidos siguen a
   * la vista.
   */
  async state(): Promise<ReferralStateDto> {
    const currency = this.currency();
    const { settings } = await readReferralSettings(this.prisma);
    const offer = { welcomeOfferCents: settings.welcomeCents, rewardCentsPerMonth: settings.rewardCentsPerMonth };
    if (!this.available()) return { enabled: false, code: null, url: null, currency, ...offer, balanceCents: 0, earnedCents: 0, welcomeCents: 0, referrals: [] };
    const orgId = this.tenant.orgId();
    const sum = async (kind: string) => (await this.prisma.billingCredit.aggregate({ where: { orgId, kind }, _sum: { cents: true } }))._sum.cents ?? 0;
    const [code, balanceCents, earnedCents, welcomeCents, rows] = await Promise.all([
      settings.enabled ? this.ensureCode(orgId) : null,
      creditBalance(this.prisma, orgId),
      sum("reward"),
      sum("welcome"),
      runUnscoped("referidos: los referidos de una empresa", () =>
        this.prisma.referral.findMany({
          where: { referrerOrgId: orgId },
          orderBy: { createdAt: "desc" },
          take: 200,
          select: {
            createdAt: true,
            firstPaidAt: true,
            referred: { select: { name: true, plan: true, trialEndsAt: true, billingSubscription: { select: { status: true } } } },
          },
        }),
      ),
    ]);
    const now = new Date();
    return {
      enabled: settings.enabled,
      code,
      url: code ? this.link(code) : null,
      currency,
      ...offer,
      balanceCents,
      earnedCents,
      welcomeCents,
      referrals: rows.map((r) => ({
        name: r.referred.name,
        since: r.createdAt.toISOString(),
        status: referralStatus({
          subStatus: r.referred.billingSubscription?.status ?? null,
          inTrial: inTrial(r.referred.plan, r.referred.trialEndsAt, now),
          firstPaidAt: r.firstPaidAt,
        }),
      })),
    };
  }

  /**
   * La empresa activa dueña de un código y la bienvenida que se ofrece hoy, o
   * null. El código llega de fuera: cualquier forma rara es «nadie». Con el
   * programa apagado ningún código lleva a nadie.
   */
  async lookup(code: unknown): Promise<{ orgId: string; name: string; welcomeCents: number } | null> {
    const normalized = normalizeReferralCode(code);
    if (!normalized) return null;
    const settings = await this.on();
    if (!settings) return null;
    const org = await runUnscoped("referidos: de quién es un código", () =>
      this.prisma.organization.findFirst({ where: { referralCode: normalized, isActive: true }, select: { id: true, name: true } }),
    );
    return org ? { orgId: org.id, name: org.name, welcomeCents: settings.welcomeCents } : null;
  }

  /** Lo que ve quien llega con un enlace: quién lo recomienda y cuánto se le descuenta. Nada más. */
  async offer(code: unknown): Promise<{ name: string; welcomeCents: number; currency: string } | null> {
    const found = await this.lookup(code);
    return found ? { name: found.name, welcomeCents: found.welcomeCents, currency: this.currency() } : null;
  }

  /** El código de una empresa; se crea la primera vez que hace falta y no cambia. */
  async ensureCode(orgId: string): Promise<string> {
    const current = () =>
      runUnscoped("referidos: el código de una empresa", () => this.prisma.organization.findUnique({ where: { id: orgId }, select: { referralCode: true } }));
    const org = await current();
    if (!org) throw new NotFoundException("Empresa no encontrada");
    if (org.referralCode) return org.referralCode;
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newReferralCode();
      try {
        // Solo si sigue sin código: dos peticiones a la vez se quedan con el mismo.
        const r = await runUnscoped("referidos: crear el código de una empresa", () =>
          this.prisma.organization.updateMany({ where: { id: orgId, referralCode: null }, data: { referralCode: code } }),
        );
        if (r.count === 1) return code;
        const again = await current();
        if (again?.referralCode) return again.referralCode;
      } catch (e) {
        // El código ya es de otra empresa: se prueba con otro.
        if ((e as { code?: string }).code !== "P2002") throw e;
      }
    }
    throw new Error("No se pudo crear el código de referido");
  }

  /**
   * Para el alta: a quién atribuir la cuenta nueva y con cuánto saldo de
   * bienvenida, o null si el programa está apagado, el código no vale, la
   * empresa está desactivada o quien se registra ya es de esa empresa (su
   * correo o su WhatsApp coinciden con el de alguno de sus usuarios: no vale
   * recomendarse a sí mismo). Nunca lanza: por un problema con los referidos no
   * se deja de crear una cuenta.
   */
  async resolveForSignup(code: unknown, admin: { email: string; phone: string | null }): Promise<{ referrerOrgId: string; code: string; welcomeCents: number } | null> {
    try {
      const found = await this.lookup(code);
      if (!found) return null;
      const email = admin.email.trim().toLowerCase();
      const own = await runUnscoped("referidos: ¿se recomienda a sí mismo?", () =>
        this.prisma.user.findFirst({
          where: { orgId: found.orgId, OR: [{ email: { equals: email, mode: "insensitive" } }, ...(admin.phone ? [{ phone: admin.phone }] : [])] },
          select: { id: true },
        }),
      );
      if (own) return null;
      return { referrerOrgId: found.orgId, code: normalizeReferralCode(code)!, welcomeCents: found.welcomeCents };
    } catch (e) {
      this.log.warn(`Código de referido sin resolver: ${(e as Error).message}`);
      return null;
    }
  }
  // ── La consola del operador ─────────────────────────────────

  /** Los ajustes del programa tal como los ve el operador: si este servidor puede ofrecerlo, lo guardado y quién lo cambió. */
  async program(): Promise<ReferralProgramDto> {
    const row = await readReferralSettings(this.prisma);
    return { available: this.available(), settings: row.settings, updatedBy: row.updatedBy, updatedAt: row.updatedAt?.toISOString() ?? null };
  }

  /**
   * Guardar los ajustes: encender o apagar el programa y cambiar los importes.
   * Vale desde ese momento: no toca el saldo ya dado ni a los referidos que ya
   * existen. Queda en el diario con lo de antes y lo de ahora; guardar lo mismo
   * no escribe nada.
   */
  async updateSettings(input: ReferralSettings, actor: string): Promise<ReferralProgramDto> {
    await runUnscoped("consola de plataforma: ajustes de referidos", async () => {
      const before = (await readReferralSettings(this.prisma)).settings;
      if (before.enabled === input.enabled && before.welcomeCents === input.welcomeCents && before.rewardCentsPerMonth === input.rewardCentsPerMonth) return;
      const settings = input as Prisma.InputJsonValue;
      await this.prisma.$transaction([
        this.prisma.referralSettings.upsert({
          where: { id: REFERRAL_SETTINGS_ID },
          create: { id: REFERRAL_SETTINGS_ID, settings, updatedBy: actor },
          update: { settings, updatedBy: actor },
        }),
        this.prisma.platformAuditLog.create({ data: { actorEmail: actor, action: "referral_settings_changed", details: { from: before, to: input } } }),
      ]);
    });
    return this.program();
  }

  /** La pestaña «Referidos»: los ajustes, los totales («este mes» es el mes de calendario, en UTC) y una fila por referido. */
  async report(): Promise<ReferralReportDto> {
    const program = await this.program();
    return runUnscoped("consola de plataforma: referidos", async () => {
      const now = new Date();
      const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const live = { in: ["active", "past_due"] };
      const [rows, referrals, paying, generated, rewarded, applied, balances] = await Promise.all([
        this.prisma.referral.findMany({
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 500,
          select: {
            id: true,
            createdAt: true,
            byOperator: true,
            firstPaidAt: true,
            referrer: { select: { id: true, name: true } },
            referred: { select: { id: true, name: true, plan: true, trialEndsAt: true, billingSubscription: { select: { status: true } } } },
          },
        }),
        this.prisma.referral.count(),
        this.prisma.referral.count({ where: { referred: { billingSubscription: { status: live } } } }),
        this.prisma.billingCredit.groupBy({ by: ["referralId"], where: { kind: "reward", referralId: { not: null } }, _sum: { cents: true } }),
        this.prisma.billingCredit.aggregate({ where: { kind: { in: ["reward", "welcome"] }, createdAt: { gte: monthStart } }, _sum: { cents: true } }),
        // Lo descontado de verdad: el saldo de los pagos que se confirmaron este mes.
        this.prisma.billingPayment.aggregate({ where: { status: "paid", paidAt: { gte: monthStart }, creditCents: { gt: 0 } }, _sum: { creditCents: true } }),
        this.prisma.billingCredit.groupBy({ by: ["orgId"], _sum: { cents: true } }),
      ]);
      const byReferral = new Map(generated.map((g) => [g.referralId, g._sum.cents ?? 0]));
      return {
        currency: this.currency(),
        program,
        totals: {
          referrals,
          paying,
          rewardedMonthCents: rewarded._sum.cents ?? 0,
          appliedMonthCents: applied._sum.creditCents ?? 0,
          unusedCents: balances.reduce((n, b) => n + Math.max(0, b._sum.cents ?? 0), 0),
        },
        rows: rows.map((r) => ({
          id: r.id,
          createdAt: r.createdAt.toISOString(),
          referrer: r.referrer,
          referred: { id: r.referred.id, name: r.referred.name },
          status: referralStatus({
            subStatus: r.referred.billingSubscription?.status ?? null,
            inTrial: inTrial(r.referred.plan, r.referred.trialEndsAt, now),
            firstPaidAt: r.firstPaidAt,
          }),
          plan: r.referred.plan,
          generatedCents: byReferral.get(r.id) ?? 0,
          byOperator: !!r.byOperator,
        })),
      };
    });
  }

  /**
   * El bloque «Referidos» de la ficha de una empresa: su enlace (si ya tiene
   * código: verla no le crea uno), quién la recomendó, a cuántas recomendó, su
   * saldo y sus últimos movimientos, cada uno con la otra empresa.
   */
  async forOperator(orgId: string): Promise<PlatformReferralDto> {
    return runUnscoped("consola de plataforma: referidos de una empresa", async () => {
      const org = await this.prisma.organization.findUnique({
        where: { id: orgId },
        select: { referralCode: true, referredBy: { select: { byOperator: true, referrer: { select: { id: true, name: true } } } } },
      });
      if (!org) throw new NotFoundException("Empresa no encontrada");
      const [referredCount, balanceCents, rows] = await Promise.all([
        this.prisma.referral.count({ where: { referrerOrgId: orgId } }),
        creditBalance(this.prisma, orgId),
        this.prisma.billingCredit.findMany({ where: { orgId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 }),
      ]);
      const ids = [...new Set(rows.map((r) => r.referralId).filter((id): id is string => !!id))];
      const refs = ids.length
        ? await this.prisma.referral.findMany({
            where: { id: { in: ids } },
            select: { id: true, referrerOrgId: true, referrer: { select: { name: true } }, referred: { select: { name: true } } },
          })
        : [];
      // La otra empresa de un movimiento: el referido que pagó (para quien recomendó) o quien la recomendó (para el referido).
      const other = new Map(refs.map((r) => [r.id, r.referrerOrgId === orgId ? r.referred.name : r.referrer.name]));
      return {
        code: org.referralCode,
        url: org.referralCode ? this.link(org.referralCode) : null,
        referredBy: org.referredBy ? { id: org.referredBy.referrer.id, name: org.referredBy.referrer.name, byOperator: !!org.referredBy.byOperator } : null,
        referredCount,
        balanceCents,
        currency: this.currency(),
        movements: rows.map((r) => ({
          id: r.id,
          kind: r.kind as BillingCreditKind,
          cents: r.cents,
          note: r.note,
          createdBy: r.createdBy,
          createdAt: r.createdAt.toISOString(),
          otherOrgName: (r.referralId && other.get(r.referralId)) || null,
          paymentId: r.paymentId,
        })),
      };
    });
  }

  /**
   * Poner a mano quién recomendó a una empresa (una venta cerrada por fuera) o,
   * con null, quitarlo. Ponerlo no da saldo de bienvenida: solo cuentan para el
   * premio los pagos que se confirmen desde ahora. Quitarlo no toca el saldo ya
   * ganado. Queda en el diario de la consola.
   */
  async setReferrer(orgId: string, referrerOrgId: string | null, actor: string): Promise<PlatformReferralDto> {
    await runUnscoped("consola de plataforma: quién recomendó a una empresa", async () => {
      const org = await this.prisma.organization.findUnique({ where: { id: orgId }, select: { id: true } });
      if (!org) throw new NotFoundException("Empresa no encontrada");
      const current = await this.prisma.referral.findUnique({ where: { referredOrgId: orgId }, select: { id: true, referrerOrgId: true } });
      if (referrerOrgId === null) {
        if (!current) return;
        await this.prisma.$transaction([
          this.prisma.referral.delete({ where: { id: current.id } }),
          this.prisma.platformAuditLog.create({ data: { actorEmail: actor, action: "referrer_removed", orgId, details: { referrerOrgId: current.referrerOrgId } } }),
        ]);
        return;
      }
      if (referrerOrgId === orgId) throw new BadRequestException("Una empresa no puede recomendarse a sí misma");
      if (current) throw new BadRequestException("Esta empresa ya tiene quien la recomendó: quítalo antes de poner otro");
      const referrer = await this.prisma.organization.findUnique({ where: { id: referrerOrgId }, select: { id: true, referredBy: { select: { referrerOrgId: true } } } });
      if (!referrer) throw new NotFoundException("La empresa que recomienda no existe");
      if (referrer.referredBy?.referrerOrgId === orgId) throw new BadRequestException("Dos empresas no pueden recomendarse entre sí");
      const code = await this.ensureCode(referrerOrgId);
      await this.prisma.$transaction([
        this.prisma.referral.create({ data: { referrerOrgId, referredOrgId: orgId, code, byOperator: actor } }),
        this.prisma.platformAuditLog.create({ data: { actorEmail: actor, action: "referrer_set", orgId, details: { referrerOrgId } } }),
      ]);
    });
    return this.forOperator(orgId);
  }

  /**
   * «Ajustar saldo»: suma o resta saldo a una empresa, con una nota. El saldo
   * no puede quedar en negativo. Queda en sus movimientos y en el diario.
   */
  async adjustCredit(orgId: string, input: AdjustCreditInput, actor: string): Promise<PlatformReferralDto> {
    await runUnscoped("consola de plataforma: ajustar el saldo de una empresa", () =>
      this.prisma.$transaction(async (tx) => {
        const org = await tx.organization.findUnique({ where: { id: orgId }, select: { id: true } });
        if (!org) throw new NotFoundException("Empresa no encontrada");
        // Con el candado del saldo: un pago que lo esté apartando a la vez no lo deja en negativo.
        await lockCredit(tx, orgId);
        const balanceCents = (await creditBalance(tx, orgId)) + input.cents;
        if (balanceCents < 0) throw new BadRequestException("El saldo no puede quedar en negativo");
        await tx.billingCredit.create({ data: { orgId, kind: "adjust", cents: input.cents, note: input.note, createdBy: actor } });
        await tx.platformAuditLog.create({ data: { actorEmail: actor, action: "credit_adjusted", orgId, details: { cents: input.cents, note: input.note, balanceCents } } });
      }),
    );
    return this.forOperator(orgId);
  }
}
