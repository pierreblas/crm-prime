import { BadRequestException, ConflictException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import {
  REFERRAL_CODES_MAX,
  REFERRAL_INVITE_MAILBOX_DAYS,
  REFERRAL_INVITE_MAX_PER_DAY,
  REFERRAL_PARAM,
  cleanReferralCode,
  formatCents,
  inTrial,
  inviteMailboxKey,
  newReferralCode,
  normalizeReferralCode,
  referralCodeProblem,
  referralStatus,
  type AdjustCreditInput,
  type BillingCreditKind,
  type PlatformReferralCodeDto,
  type PlatformReferralDto,
  type ReferralCodeCheckDto,
  type ReferralInviteInput,
  type ReferralInviteResultDto,
  type ReferralInviteSkip,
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
import { SystemMailer } from "../auth/system-mailer";
import { creditBalance, lockCredit } from "../billing/billing-credit";
import { BillingService } from "../billing/billing.service";
import { REFERRAL_SETTINGS_ID, readReferralSettings } from "../billing/referral-settings";
import { referralInviteEmail } from "./referral-invite-email";

/**
 * Invitaciones por correo entre todas las empresas en una hora. El correo sale
 * del mismo servidor que los códigos del alta y las contraseñas: si alguien
 * abusa, que no se lleve por delante la entrega de esos.
 */
export const REFERRAL_INVITE_MAX_ALL_HOUR = 300;
/**
 * Intentos de envío por empresa cada 24 horas, salgan o no. Un correo que no
 * sale no gasta el cupo del día (se puede reintentar), pero sin este tope se
 * podría reintentar sin fin contra el servidor de correo.
 */
export const REFERRAL_INVITE_MAX_ATTEMPTS_DAY = 2 * REFERRAL_INVITE_MAX_PER_DAY;
const HOUR_MS = 3_600_000;
/** Correos que se mandan a la vez en un mismo envío. */
const INVITE_BATCH = 5;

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
const CODE_TAKEN = "Ese código ya lo usa otra empresa. Prueba con otro.";
/** Uno que Driony retiró a otra empresa: no se dice de quién era ni por qué. */
const CODE_UNAVAILABLE = "Ese código no está disponible. Elige otro.";
const CODE_RETIRED = "Driony retiró ese código: ya no se puede usar. Elige otro.";
const CODES_LIMIT = `Ya elegiste todos los códigos que se pueden tener (${REFERRAL_CODES_MAX}). Los anteriores siguen funcionando y puedes volver a cualquiera de ellos.`;

@Injectable()
export class ReferralsService {
  private readonly log = new Logger("Referidos");
  /** Cuándo intentó mandar invitaciones cada empresa (en memoria; ver {@link REFERRAL_INVITE_MAX_ATTEMPTS_DAY}). */
  private readonly inviteAttempts = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    @Optional() @Inject(BillingService) private readonly billing: BillingService | null = null,
    @Optional() @Inject(SystemMailer) private readonly mailer: SystemMailer | null = null,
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
    if (!this.available()) {
      return { enabled: false, code: null, url: null, codeIsCustom: false, oldCodes: [], retiredCodes: [], codesLeft: 0, currency, ...offer, balanceCents: 0, earnedCents: 0, welcomeCents: 0, referrals: [], emailInvites: false, invitesLeftToday: 0, invitesSent: 0 };
    }
    const orgId = this.tenant.orgId();
    const sum = async (kind: string) => (await this.prisma.billingCredit.aggregate({ where: { orgId, kind }, _sum: { cents: true } }))._sum.cents ?? 0;
    const code = settings.enabled ? await this.ensureCode(orgId) : null;
    const [codes, balanceCents, earnedCents, welcomeCents, invitesToday, invitesSent, rows] = await Promise.all([
      // Todos los que ha tenido: el de ahora, los anteriores (que siguen valiendo) y los que Driony le retiró.
      runUnscoped("referidos: los códigos de una empresa", () =>
        this.prisma.referralCode.findMany({ where: { ownerId: orgId }, orderBy: { createdAt: "desc" }, select: { code: true, custom: true, retiredAt: true } }),
      ),
      creditBalance(this.prisma, orgId),
      sum("reward"),
      sum("welcome"),
      this.prisma.referralInvite.count({ where: { orgId, createdAt: { gte: new Date(Date.now() - 24 * HOUR_MS) } } }),
      this.prisma.referralInvite.count({ where: { orgId } }),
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
      codeIsCustom: !!code && codes.some((c) => c.code === code && c.custom),
      oldCodes: code ? codes.filter((c) => c.code !== code && !c.retiredAt).map((c) => c.code) : [],
      retiredCodes: codes.filter((c) => c.retiredAt).map((c) => c.code),
      codesLeft: Math.max(0, REFERRAL_CODES_MAX - Math.max(codes.length, code ? 1 : 0)),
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
      emailInvites: settings.enabled && !!this.mailer?.enabled(),
      invitesLeftToday: Math.max(0, REFERRAL_INVITE_MAX_PER_DAY - invitesToday),
      invitesSent,
    };
  }

  /**
   * «Invitar»: manda el enlace de la empresa por correo a las direcciones que
   * escribió un administrador. El correo sale de Driony con un texto fijo, así
   * que va con freno: a un mismo buzón una empresa lo invita una sola vez (las
   * variantes con «+etiqueta» o con puntos de Gmail son el mismo buzón: se
   * apunta su clave, {@link inviteMailboxKey}), nunca a alguien de su propio
   * equipo, hasta {@link REFERRAL_INVITE_MAX_PER_DAY} cada 24 horas y con un tope
   * por hora entre todas las empresas. Y a un buzón le llega como mucho una
   * invitación a Driony cada {@link REFERRAL_INVITE_MAILBOX_DAYS} días, la mande
   * quien la mande.
   *
   * Las invitaciones se apuntan antes de mandar los correos, con el candado de
   * la empresa (varios envíos a la vez no se saltan el cupo ni escriben dos
   * veces a la misma dirección), y la que no sale se borra para poder
   * reintentar. Los intentos, salgan o no, también tienen tope.
   * No dice si una dirección ya es cliente de Driony: no hace de buscador.
   */
  async invite(input: ReferralInviteInput, userId: string): Promise<ReferralInviteResultDto> {
    const settings = this.available() ? await this.on() : null;
    if (!settings) throw new BadRequestException("El programa de recomendaciones no está activo.");
    const mailer = this.mailer;
    if (!mailer?.enabled()) throw new BadRequestException("Este servidor no manda correos: comparte tu enlace.");

    const orgId = this.tenant.orgId();
    const emails = [...new Set(input.emails.map((e) => e.trim().toLowerCase()))];
    const keyOf = new Map(emails.map((email) => [email, inviteMailboxKey(email)]));
    const keys = [...new Set(keyOf.values())];
    const now = Date.now();
    const [inviter, org, team, lastHour, lately] = await Promise.all([
      this.prisma.user.findFirst({ where: { id: userId, orgId }, select: { id: true } }),
      runUnscoped("referidos: el nombre de quien invita", () => this.prisma.organization.findUnique({ where: { id: orgId }, select: { name: true } })),
      this.prisma.user.findMany({ where: { orgId }, select: { email: true } }),
      runUnscoped("referidos: invitaciones de todas las empresas en la última hora", () =>
        this.prisma.referralInvite.count({ where: { createdAt: { gte: new Date(now - HOUR_MS) } } }),
      ),
      // Solo si a esos buzones les escribió OTRA empresa hace poco: un sí o un no, sin decir cuál.
      runUnscoped("referidos: buzones a los que otra empresa escribió hace poco", () =>
        this.prisma.referralInvite.findMany({
          where: { email: { in: keys }, orgId: { not: orgId }, createdAt: { gte: new Date(now - REFERRAL_INVITE_MAILBOX_DAYS * 24 * HOUR_MS) } },
          select: { email: true },
        }),
      ),
    ]);
    if (!inviter || !org) throw new NotFoundException("Usuario no encontrado");
    if (lastHour >= REFERRAL_INVITE_MAX_ALL_HOUR) {
      throw new HttpException("Hay demasiadas invitaciones en este momento. Inténtalo en un rato o comparte tu enlace.", HttpStatus.TOO_MANY_REQUESTS);
    }
    const url = this.link(await this.ensureCode(orgId));

    // Apartar las invitaciones con el candado de la empresa: leer el cupo y
    // apuntarlas son dos pasos, y sin candado varios envíos a la vez leerían
    // el mismo cupo y saldrían todos.
    const ownTeam = new Set(team.map((u) => inviteMailboxKey(u.email)));
    const recent = new Set(lately.map((i) => i.email));
    const why = new Map<string, ReferralInviteSkip>();
    const { toSend, today } = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`referral-invites:${orgId}`}))`;
      const invited = await tx.referralInvite.findMany({ where: { orgId, email: { in: keys } }, select: { email: true } });
      const today = await tx.referralInvite.count({ where: { orgId, createdAt: { gte: new Date(now - 24 * HOUR_MS) } } });
      const already = new Set(invited.map((i) => i.email));
      const toSend: string[] = [];
      let left = Math.max(0, Math.min(REFERRAL_INVITE_MAX_PER_DAY - today, REFERRAL_INVITE_MAX_ALL_HOUR - lastHour));
      for (const email of emails) {
        const key = keyOf.get(email)!;
        if (ownTeam.has(key)) why.set(email, "team");
        else if (already.has(key)) why.set(email, "already");
        else if (recent.has(key)) why.set(email, "recent");
        else if (left <= 0) why.set(email, "limit");
        else {
          toSend.push(email);
          already.add(key); // otra variante del mismo buzón en este mismo envío
          left--;
        }
      }
      if (toSend.length && !this.takeInviteAttempts(orgId, toSend.length, now)) {
        throw new HttpException("Demasiados intentos de invitación por hoy. Comparte tu enlace o inténtalo mañana.", HttpStatus.TOO_MANY_REQUESTS);
      }
      // Se apunta el buzón, no la variante escrita; el correo va a la dirección tal como se escribió.
      if (toSend.length) await tx.referralInvite.createMany({ data: toSend.map((email) => ({ orgId, email: keyOf.get(email)!, sentById: userId })) });
      return { toSend, today };
    });

    const mail = referralInviteEmail(input.locale ?? "es", {
      orgName: org.name,
      url,
      welcome: formatCents(settings.welcomeCents, this.currency()),
    });
    const failed: string[] = [];
    const sendOne = async (email: string): Promise<void> => {
      try {
        await mailer.send({ to: email, ...mail });
      } catch (e) {
        this.log.warn(`No se pudo enviar una invitación: ${(e as Error).message}`);
        failed.push(email);
        why.set(email, "failed");
      }
    };
    for (let i = 0; i < toSend.length; i += INVITE_BATCH) {
      await Promise.all(toSend.slice(i, i + INVITE_BATCH).map(sendOne));
    }
    // La que no salió se desapunta: no gasta cupo y se puede reintentar.
    if (failed.length) {
      await this.prisma.referralInvite.deleteMany({ where: { orgId, email: { in: failed.map((email) => keyOf.get(email)!) } } }).catch((e) => this.log.warn(`No se pudo desapuntar una invitación fallida: ${(e as Error).message}`));
    }

    const sent = toSend.filter((email) => !why.has(email));
    if (sent.length) this.log.log(`Invitaciones por correo: ${sent.length} de la empresa ${orgId}`);
    return {
      sent,
      skipped: emails.filter((email) => why.has(email)).map((email) => ({ email, reason: why.get(email)! })),
      leftToday: Math.max(0, REFERRAL_INVITE_MAX_PER_DAY - today - sent.length),
    };
  }

  /** Apunta `n` intentos de envío de la empresa si le caben en las últimas 24 horas. */
  private takeInviteAttempts(orgId: string, n: number, now: number): boolean {
    if (this.inviteAttempts.size > 5_000) {
      for (const [k, list] of this.inviteAttempts) if (!list.some((t) => now - t < 24 * HOUR_MS)) this.inviteAttempts.delete(k);
    }
    const recent = (this.inviteAttempts.get(orgId) ?? []).filter((t) => now - t < 24 * HOUR_MS);
    const fits = recent.length + n <= REFERRAL_INVITE_MAX_ATTEMPTS_DAY;
    if (fits) for (let i = 0; i < n; i++) recent.push(now);
    this.inviteAttempts.set(orgId, recent);
    return fits;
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
    const org = await this.ownerOf(normalized);
    return org?.isActive ? { orgId: org.id, name: org.name, welcomeCents: settings.welcomeCents } : null;
  }

  /**
   * A qué empresa lleva un código, sea el de ahora o uno anterior: los
   * anteriores siguen valiendo para que un enlace o un video viejo no deje de
   * contar. Uno que el operador retiró no lleva a nadie. Si no está en la
   * tabla, se mira el de ahora de cada empresa (uno anterior a la tabla que no
   * hubiera pasado).
   */
  private ownerOf(code: string): Promise<{ id: string; name: string; isActive: boolean } | null> {
    const who = { id: true, name: true, isActive: true } as const;
    return runUnscoped("referidos: de quién es un código", async () => {
      const row = await this.prisma.referralCode.findUnique({ where: { code }, select: { retiredAt: true, owner: { select: who } } });
      if (row) return row.retiredAt ? null : row.owner;
      return this.prisma.organization.findFirst({ where: { referralCode: code }, select: who });
    });
  }

  /** Quién tiene apuntado un código (aunque esté retirado): para saber si se puede elegir. */
  private holder(code: string): Promise<{ ownerId: string; retired: boolean } | null> {
    return runUnscoped("referidos: quién tiene un código", async () => {
      const row = await this.prisma.referralCode.findUnique({ where: { code }, select: { ownerId: true, retiredAt: true } });
      if (row) return { ownerId: row.ownerId, retired: !!row.retiredAt };
      const org = await this.prisma.organization.findFirst({ where: { referralCode: code }, select: { id: true } });
      return org ? { ownerId: org.id, retired: false } : null;
    });
  }

  /** El programa admite códigos hoy: lo pregunta el registro para ofrecer (o no) el campo del código. */
  async open(): Promise<boolean> {
    return !!(await this.on());
  }

  /** Lo que ve quien llega con un enlace: quién lo recomienda y cuánto se le descuenta. Nada más. */
  async offer(code: unknown): Promise<{ name: string; welcomeCents: number; currency: string } | null> {
    const found = await this.lookup(code);
    return found ? { name: found.name, welcomeCents: found.welcomeCents, currency: this.currency() } : null;
  }

  /**
   * El código de una empresa; se crea la primera vez que hace falta. Luego solo
   * lo cambia la propia empresa, al elegir el suyo (`setCode`).
   */
  async ensureCode(orgId: string): Promise<string> {
    const current = () =>
      runUnscoped("referidos: el código de una empresa", () => this.prisma.organization.findUnique({ where: { id: orgId }, select: { referralCode: true } }));
    const org = await current();
    if (!org) throw new NotFoundException("Empresa no encontrada");
    if (org.referralCode) return org.referralCode;
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newReferralCode();
      try {
        // El código queda en la tabla y en la empresa a la vez. Primero se toma
        // la fila de la empresa: dos peticiones a la vez van una detrás de otra
        // y la segunda se queda con el código que puso la primera. (Sin tomarla
        // antes, las dos se bloqueaban entre sí: cada una esperaba a la otra.)
        return await runUnscoped("referidos: crear el código de una empresa", () =>
          this.prisma.$transaction(async (tx) => {
            const [row] = await tx.$queryRaw<Array<{ referralCode: string | null }>>`SELECT "referralCode" FROM organizations WHERE id = ${orgId} FOR UPDATE`;
            if (row?.referralCode) return row.referralCode;
            await tx.referralCode.create({ data: { code, ownerId: orgId, custom: false } });
            await tx.organization.update({ where: { id: orgId }, data: { referralCode: code } });
            return code;
          }),
        );
      } catch (e) {
        // El código ya es de otra empresa: se prueba con otro.
        if ((e as { code?: string }).code !== "P2002") throw e;
      }
    }
    throw new Error("No se pudo crear el código de referido");
  }

  /**
   * La empresa elige su código («PIERRE»), para poder decirlo en un video. El
   * anterior no se pierde: sigue valiendo y puede volver a él. Uno que ya es de
   * otra empresa (el suyo de ahora o uno anterior) no se puede tomar, y cada
   * empresa tiene un tope de códigos distintos (REFERRAL_CODES_MAX). Uno de los
   * reservados solo vale si ya es suyo (se lo dio el operador), y uno que
   * Driony le retiró no vuelve.
   */
  async setCode(raw: string): Promise<ReferralStateDto> {
    if (!this.available() || !(await this.on())) throw new BadRequestException("El programa de referidos no está activo.");
    const shape = referralCodeProblem(raw, { reserved: false });
    if (shape) throw new BadRequestException(shape);
    const reserved = referralCodeProblem(raw);
    const code = cleanReferralCode(raw);
    const orgId = this.tenant.orgId();
    await this.ensureCode(orgId);
    try {
      await runUnscoped("referidos: elegir el código de una empresa", () =>
        this.prisma.$transaction(async (tx) => {
          // Una petición a la vez por empresa: el tope se cuenta sin carreras.
          await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${orgId} FOR UPDATE`;
          const org = await tx.organization.findUnique({ where: { id: orgId }, select: { referralCode: true } });
          if (!org) throw new NotFoundException("Empresa no encontrada");
          if (org.referralCode === code) return;
          // El de ahora queda guardado como anterior (por si venía de antes de la tabla).
          if (org.referralCode) {
            await tx.referralCode.upsert({ where: { code: org.referralCode }, create: { code: org.referralCode, ownerId: orgId, custom: false }, update: {} });
          }
          const taken = await tx.referralCode.findUnique({ where: { code }, select: { ownerId: true, retiredAt: true } });
          if (reserved && taken?.ownerId !== orgId) throw new BadRequestException(reserved);
          if (taken && taken.ownerId !== orgId) throw new ConflictException(taken.retiredAt ? CODE_UNAVAILABLE : CODE_TAKEN);
          if (taken?.retiredAt) throw new ConflictException(CODE_RETIRED);
          if (!taken) {
            const other = await tx.organization.findFirst({ where: { referralCode: code, id: { not: orgId } }, select: { id: true } });
            if (other) throw new ConflictException(CODE_TAKEN);
            if ((await tx.referralCode.count({ where: { ownerId: orgId } })) >= REFERRAL_CODES_MAX) throw new BadRequestException(CODES_LIMIT);
            await tx.referralCode.create({ data: { code, ownerId: orgId, custom: true } });
          }
          await tx.organization.update({ where: { id: orgId }, data: { referralCode: code } });
        }),
      );
    } catch (e) {
      // Otra empresa lo tomó entre la comprobación y el guardado.
      if ((e as { code?: string }).code === "P2002") throw new ConflictException(CODE_TAKEN);
      throw e;
    }
    this.log.log(`La empresa ${orgId} eligió el código de referido ${code}`);
    return this.state();
  }

  /** Mientras lo escribe: si ese código se puede elegir y, si no, por qué. No reserva nada. */
  async checkCode(raw: string): Promise<ReferralCodeCheckDto> {
    const code = cleanReferralCode(raw);
    const shape = referralCodeProblem(raw, { reserved: false });
    if (shape) return { code, available: false, problem: shape };
    const orgId = this.tenant.orgId();
    const [held, mine] = await Promise.all([
      this.holder(code),
      runUnscoped("referidos: cuántos códigos lleva una empresa", () => this.prisma.referralCode.count({ where: { ownerId: orgId } })),
    ]);
    const own = held?.ownerId === orgId;
    // Uno reservado solo vale si ya es suyo: se lo dio el operador.
    const reserved = referralCodeProblem(raw);
    if (reserved && !own) return { code, available: false, problem: reserved };
    if (held && !own) return { code, available: false, problem: held.retired ? CODE_UNAVAILABLE : CODE_TAKEN };
    if (held?.retired) return { code, available: false, problem: CODE_RETIRED };
    // Uno suyo (el de ahora o uno anterior) no gasta cupo.
    if (!held && mine >= REFERRAL_CODES_MAX) return { code, available: false, problem: CODES_LIMIT };
    return { code, available: true, problem: null };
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
        select: { referralCode: true, createdAt: true, referredBy: { select: { byOperator: true, referrer: { select: { id: true, name: true } } } } },
      });
      if (!org) throw new NotFoundException("Empresa no encontrada");
      const [referredCount, invitesSent, balanceCents, rows, codeRows, signups] = await Promise.all([
        this.prisma.referral.count({ where: { referrerOrgId: orgId } }),
        this.prisma.referralInvite.count({ where: { orgId } }),
        creditBalance(this.prisma, orgId),
        this.prisma.billingCredit.findMany({ where: { orgId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 }),
        this.prisma.referralCode.findMany({ where: { ownerId: orgId }, orderBy: [{ createdAt: "desc" }, { code: "asc" }] }),
        this.prisma.referral.groupBy({ by: ["code"], where: { referrerOrgId: orgId }, _count: { _all: true } }),
      ]);
      const signupsOf = new Map(signups.map((s) => [s.code, s._count._all]));
      const codes: PlatformReferralCodeDto[] = codeRows.map((c) => ({
        code: c.code,
        current: c.code === org.referralCode,
        custom: c.custom,
        createdAt: c.createdAt.toISOString(),
        signups: signupsOf.get(c.code) ?? 0,
        retiredAt: c.retiredAt?.toISOString() ?? null,
        retiredBy: c.retiredBy,
      }));
      // Uno anterior a la tabla que no hubiera pasado: se enseña igual.
      if (org.referralCode && !codes.some((c) => c.current)) {
        codes.push({ code: org.referralCode, current: true, custom: false, createdAt: org.createdAt.toISOString(), signups: signupsOf.get(org.referralCode) ?? 0, retiredAt: null, retiredBy: null });
      }
      // El de ahora primero, luego los que valen y al final los retirados.
      const rank = (c: PlatformReferralCodeDto) => (c.current ? 0 : c.retiredAt ? 2 : 1);
      codes.sort((a, b) => rank(a) - rank(b));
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
        codes,
        referredBy: org.referredBy ? { id: org.referredBy.referrer.id, name: org.referredBy.referrer.name, byOperator: !!org.referredBy.byOperator } : null,
        referredCount,
        invitesSent,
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
   * Toma la fila de la empresa (una petición a la vez sobre sus códigos) y deja
   * apuntado su código de ahora, por si venía de antes de la tabla. Devuelve
   * ese código, o null si aún no tiene.
   */
  private async lockCodes(tx: Prisma.TransactionClient, orgId: string): Promise<string | null> {
    const [org] = await tx.$queryRaw<Array<{ referralCode: string | null }>>`SELECT "referralCode" FROM organizations WHERE id = ${orgId} FOR UPDATE`;
    if (!org) throw new NotFoundException("Empresa no encontrada");
    if (org.referralCode) {
      await tx.referralCode.upsert({ where: { code: org.referralCode }, create: { code: org.referralCode, ownerId: orgId, custom: false }, update: {} });
    }
    return org.referralCode;
  }

  /**
   * El operador pone el código de una empresa: un cliente que lo pide por
   * soporte, o uno «oficial» para una campaña propia. Puede dar uno de los
   * reservados y no tiene el tope de códigos de la empresa. Lo que no puede es
   * quitárselo a otra: uno que es o fue de otra empresa sigue siendo de ella.
   * Si era uno suyo retirado, vuelve a valer. El que tenía sigue valiendo como
   * anterior. Funciona con el programa apagado (para dejarlo listo antes de
   * encenderlo). Queda en el diario; poner el que ya tiene no escribe nada.
   */
  async operatorSetCode(orgId: string, raw: string, actor: string): Promise<PlatformReferralDto> {
    const problem = referralCodeProblem(raw, { reserved: false });
    if (problem) throw new BadRequestException(problem);
    const code = cleanReferralCode(raw);
    const ofOther = (name: string, retired: boolean) =>
      new ConflictException(`Ese código es de «${name}»${retired ? " (retirado)" : ""}: no se puede dar a otra empresa.`);
    try {
      await runUnscoped("consola de plataforma: poner el código de una empresa", () =>
        this.prisma.$transaction(async (tx) => {
          const from = await this.lockCodes(tx, orgId);
          if (from === code) return;
          const row = await tx.referralCode.findUnique({ where: { code }, select: { ownerId: true, retiredAt: true, owner: { select: { name: true } } } });
          if (row && row.ownerId !== orgId) throw ofOther(row.owner.name, !!row.retiredAt);
          if (!row) {
            const other = await tx.organization.findFirst({ where: { referralCode: code, id: { not: orgId } }, select: { name: true } });
            if (other) throw ofOther(other.name, false);
            await tx.referralCode.create({ data: { code, ownerId: orgId, custom: true } });
          } else if (row.retiredAt) {
            await tx.referralCode.update({ where: { code }, data: { retiredAt: null, retiredBy: null } });
          }
          await tx.organization.update({ where: { id: orgId }, data: { referralCode: code } });
          await tx.platformAuditLog.create({ data: { actorEmail: actor, action: "referral_code_set", orgId, details: { from, to: code } } });
        }),
      );
    } catch (e) {
      // Otra empresa lo tomó entre la comprobación y el guardado.
      if ((e as { code?: string }).code === "P2002") throw new ConflictException("Ese código acaba de tomarlo otra empresa.");
      throw e;
    }
    return this.forOperator(orgId);
  }

  /**
   * Retirar un código de una empresa (uno ofensivo, o que suplanta a otra
   * marca): deja de llevar a nadie y nadie puede elegirlo. Es la única
   * excepción a «los códigos anteriores valen para siempre», por eso solo la
   * hace el operador y queda en el diario. Si era el de ahora, la empresa
   * vuelve a su último código al azar que siga valiendo, o se le da uno nuevo.
   * Los referidos que ya entraron con él no cambian.
   *
   * Con `retired: false` se devuelve: vuelve a valer como anterior, sin pasar
   * a ser el de ahora. Repetir lo que ya está hecho no escribe nada.
   */
  async operatorRetireCode(orgId: string, raw: string, retired: boolean, actor: string): Promise<PlatformReferralDto> {
    const code = normalizeReferralCode(raw);
    const missing = () => new NotFoundException("Esa empresa no tiene ese código.");
    if (!code) throw missing();
    for (let attempt = 0; ; attempt++) {
      try {
        await runUnscoped("consola de plataforma: retirar o devolver un código", () =>
          this.prisma.$transaction(async (tx) => {
            const current = await this.lockCodes(tx, orgId);
            const row = await tx.referralCode.findUnique({ where: { code }, select: { ownerId: true, retiredAt: true } });
            if (!row || row.ownerId !== orgId) throw missing();
            if (!!row.retiredAt === retired) return;
            if (!retired) {
              await tx.referralCode.update({ where: { code }, data: { retiredAt: null, retiredBy: null } });
              await tx.platformAuditLog.create({ data: { actorEmail: actor, action: "referral_code_restored", orgId, details: { code } } });
              return;
            }
            await tx.referralCode.update({ where: { code }, data: { retiredAt: new Date(), retiredBy: actor } });
            let now: string | null = null;
            if (current === code) {
              const back = await tx.referralCode.findFirst({ where: { ownerId: orgId, custom: false, retiredAt: null }, orderBy: { createdAt: "desc" }, select: { code: true } });
              now = back?.code ?? newReferralCode();
              if (!back) await tx.referralCode.create({ data: { code: now, ownerId: orgId, custom: false } });
              await tx.organization.update({ where: { id: orgId }, data: { referralCode: now } });
            }
            await tx.platformAuditLog.create({ data: { actorEmail: actor, action: "referral_code_retired", orgId, details: { code, ...(now ? { now } : {}) } } });
          }),
        );
        break;
      } catch (e) {
        // El código al azar nuevo ya era de otra empresa: se prueba con otro.
        if ((e as { code?: string }).code !== "P2002" || attempt >= 4) throw e;
      }
    }
    this.log.log(`${retired ? "Retirado" : "Devuelto"} el código de referido ${code} de la empresa ${orgId}`);
    return this.forOperator(orgId);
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
