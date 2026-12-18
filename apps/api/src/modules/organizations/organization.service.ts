import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Inject,
  Optional,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { JwtService } from "@nestjs/jwt";
import type { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import * as bcrypt from "bcryptjs";
import {
  RESERVED_SUBDOMAINS,
  extraReserved,
  trialEndsFrom,
  type RegisterOrgInput,
  type RegisterOrgResult,
  businessSetupSchema,
} from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { runInOrg, runUnscoped, tenancyMode } from "../../infra/tenant/tenant.context";
import { env } from "../../common/utils/env";

import { DEFAULT_STAGES } from "../pipeline/pipeline.service";
import { PROMPT_POR_DEFECTO } from "./default-prompt";
import { ReferralsService } from "../referrals/referrals.service";
import { SignupVerificationService } from "./signup-verification.service";
import type { OrganizationRegistered } from "../marketing/marketing.service";


/** Altas por IP en la ventana. Cinco empresas por hora es mucho para un humano. */
const ALTAS_MAX = 5;
const ALTAS_VENTANA_MS = 60 * 60_000;

@Injectable()
export class OrganizationService {
  private readonly log = new Logger(OrganizationService.name);

  // Mismo patrón que el límite de intentos de login: en memoria, por proceso.
  // Con varias instancias detrás del proxy cada una lleva su cuenta, así que
  // el límite real es N veces esto. Suficiente contra un script; para algo
  // serio va a Redis, que ya está en la pila.
  private readonly altas = new Map<string, { count: number; firstAt: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly verification: SignupVerificationService,
    // Avisa del alta (con su anuncio) a la pestaña «Publicidad», sin depender de ella.
    @Optional() @Inject(EventEmitter2) private readonly events?: EventEmitter2,
    // Quién recomendó a la empresa nueva (solo en la nube).
    @Optional() @Inject(ReferralsService) private readonly referrals?: ReferralsService,
  ) {}

  /** Dominio bajo el que cuelgan los subdominios: `acme.<base>`. */
  private get baseDomain(): string {
    return env("SAAS_BASE_DOMAIN") ?? "localhost:3000";
  }

  /**
   * ¿Está reservado este subdominio?
   *
   * Dos fuentes: la lista fija del proyecto y la de este despliegue concreto
   * (los subdominios que ya estás usando para otra cosa). La segunda importa
   * más de lo que parece: si hoy sirves el producto en `crm.tudominio.com` y
   * alguien registra la empresa "crm", te quita tu propia URL.
   */
  private reservado(slug: string): boolean {
    return (
      RESERVED_SUBDOMAINS.has(slug) ||
      extraReserved(env("RESERVED_SUBDOMAINS_EXTRA")).has(slug)
    );
  }

  /**
   * Da de alta una empresa con su primer administrador.
   *
   * Todo en **una transacción**. Una empresa a medias —creada pero sin
   * administrador, o sin etapas— es peor que un alta que falla: el usuario no
   * puede entrar, no puede reintentar porque el slug ya está cogido, y hay que
   * arreglarlo a mano en la base.
   */
  async register(input: RegisterOrgInput, ip?: string): Promise<RegisterOrgResult> {
    this.assertAltasPermitidas(ip ?? "?");

    const slug = input.slug.toLowerCase();
    if (this.reservado(slug)) {
      throw new BadRequestException("Ese subdominio está reservado, elige otro");
    }

    // Comprobación previa para dar un error entendible. La garantía de verdad
    // la da el índice único de la base, que es lo que resuelve dos altas
    // simultáneas con el mismo slug.
    const ocupado = await runUnscoped("alta: comprobar subdominio libre", () =>
      this.prisma.organization.findUnique({ where: { slug } }),
    );
    if (ocupado) {
      throw new ConflictException(`El subdominio "${slug}" ya está ocupado`);
    }

    // El correo, confirmado con el código que le llegó. Después del subdominio
    // a propósito: un subdominio ocupado no gasta intentos del código.
    const confirmado = this.verification.enabled()
      ? await this.verification.verify(input.adminEmail, input.emailCode)
      : null;

    const passwordHash = await bcrypt.hash(input.password, 10);

    // Si llegó con el enlace de otra empresa: a quién atribuirla y con cuánto
    // saldo de bienvenida (el de los ajustes del programa en este momento). Lo
    // decide la API (la ruta es pública y el código viene en el cuerpo); un
    // código que no vale, el de su propia empresa o el programa apagado no
    // frenan el alta: sigue sin referido.
    const referral =
      tenancyMode === "multi" && this.referrals
        ? await this.referrals.resolveForSignup(input.referralCode, { email: input.adminEmail, phone: input.adminPhone ?? null })
        : null;

    // La petición entra por el dominio raíz, sin empresa en contexto. Sin
    // contexto, la transacción no fija `app.current_org` y, con el rol
    // restringido de producción, RLS rechaza la primera fila con dueño ("new
    // row violates row-level security policy for table users"). En desarrollo
    // no se nota: el usuario de la base es dueño de las tablas y se salta RLS.
    // Por eso el alta corre acotada a la empresa que está creando: el id se
    // decide antes, y todo lo que se escribe lleva ese mismo dueño.
    const orgId = randomUUID();

    try {
      const { org, adminId } = await runInOrg(orgId, () =>
        this.prisma.$transaction(async (tx) => {
          // En la nube cada alta empieza con la prueba de Pro; en una
          // instalación propia no hay planes y no tendría sentido.
          const creada = await tx.organization.create({
            data: {
              id: orgId,
              slug,
              name: input.companyName,
              ...(tenancyMode === "multi" ? { trialEndsAt: trialEndsFrom() } : {}),
            },
          });

          // Quién la recomendó y su saldo de bienvenida, en la misma transacción
          // que la cuenta: o se guardan con ella o no hay cuenta. Nunca después y
          // en silencio, que sería perder el referido sin que nadie lo viera.
          if (referral) {
            const fila = await tx.referral.create({ data: { referrerOrgId: referral.referrerOrgId, referredOrgId: orgId, code: referral.code } });
            await tx.billingCredit.create({ data: { orgId, kind: "welcome", cents: referral.welcomeCents, referralId: fila.id, createdBy: "system" } });
          }

          const admin = await tx.user.create({
            data: {
              orgId,
              email: input.adminEmail.toLowerCase().trim(),
              passwordHash,
              name: input.adminName,
              // Su WhatsApp, ya en formato internacional: lo ve el operador en la consola.
              phone: input.adminPhone,
              role: "ADMIN",
              emailVerifiedAt: confirmado ? new Date() : null,
            },
          });

          // Embudo "Ventas" con la entrada automática activada: lo que escriba
          // un contacto nuevo aparece en "Entrantes" sin configurar nada.
          const embudo = await tx.pipeline.create({
            data: { orgId, name: "Ventas", isDefault: true, inboundEnabled: true },
          });
          await tx.pipelineStage.createMany({
            data: DEFAULT_STAGES.map((e) => ({ ...e, orgId, pipelineId: embudo.id })),
          });
          const entrada = await tx.pipelineStage.findFirst({
            where: { pipelineId: embudo.id },
            orderBy: { order: "asc" },
            select: { id: true },
          });
          await tx.pipeline.update({
            where: { id: embudo.id },
            data: { inboundStageId: entrada?.id ?? null },
          });

          await tx.agentConfig.create({
            data: {
              orgId,
              name: "Agente por defecto",
              model: "claude-opus-4-8",
              effort: "medium",
              maxIterations: 6,
              isDefault: true,
              systemPrompt: PROMPT_POR_DEFECTO,
              enabledTools: [
                "search_contact",
                "update_contact",
                "search_knowledge",
                "schedule_followup",
                "handoff_to_human",
              ],
            },
          });

          // Lo que armó en el simulador de la landing: el asistente de bienvenida
          // arranca con ese perfil rellenado (los demás campos, por defecto).
          if (input.setup) {
            await tx.onboardingState.create({
              data: {
                orgId,
                business: businessSetupSchema.parse({
                  ...input.setup,
                  agentName: input.setup.agentName?.trim() || "Asistente",
                }) as unknown as Prisma.InputJsonObject,
              },
            });
          }

          return { org: creada, adminId: admin.id };
        }),
      );

      this.log.log(`Empresa dada de alta: ${org.slug} (${org.name})`);
      this.registrarAlta(ip ?? "?");
      if (confirmado) await this.verification.consume(confirmado.id);
      const registered: OrganizationRegistered = {
        orgId: org.id,
        attribution: input.attribution ?? null,
        // Para la API de conversiones de Meta: solo viajan cifrados en el aviso.
        browser: input.browser ?? null,
        admin: { email: input.adminEmail.toLowerCase().trim(), phone: input.adminPhone, name: input.adminName },
      };
      this.events?.emit("organization.registered", registered);

      // El pase para entrar en el subdominio nuevo sin volver a escribir la
      // contraseña. Dos minutos y un solo uso (lo hace cumplir AuthService).
      const handoffToken = await this.jwt.signAsync(
        { sub: adminId, org: org.id, purpose: "handoff", jti: randomUUID() },
        { secret: process.env.JWT_ACCESS_SECRET, expiresIn: "2m" },
      );

      return {
        orgId: org.id,
        slug: org.slug,
        url: this.urlFor(org.slug),
        handoffToken,
      };
    } catch (e) {
      // Carrera con otra alta del mismo slug: el índice único lo impidió.
      if ((e as { code?: string }).code === "P2002") {
        throw new ConflictException(`El subdominio "${slug}" ya está ocupado`);
      }
      throw e;
    }
  }

  /**
   * Traduce un subdominio a una organización.
   *
   * Consulta sin filtrar por necesidad: es justo la que averigua de qué empresa
   * estamos hablando. Devuelve lo mínimo — nada de datos de la empresa antes de
   * que nadie se haya autenticado.
   */
  async resolveSlug(slug: string): Promise<{ id: string; name: string } | null> {
    const org = await runUnscoped("acceso: resolver subdominio", () =>
      this.prisma.organization.findUnique({
        where: { slug: slug.toLowerCase() },
        select: { id: true, name: true, isActive: true },
      }),
    );
    if (!org || !org.isActive) return null;
    return { id: org.id, name: org.name };
  }

  /** Para la pantalla de acceso: el nombre de la empresa del subdominio. */
  async publicInfo(slug: string): Promise<{ slug: string; name: string }> {
    const org = await this.resolveSlug(slug);
    if (!org) throw new NotFoundException("Esa empresa no existe");
    return { slug: slug.toLowerCase(), name: org.name };
  }

  /** ¿Está libre este subdominio? Para avisar mientras se escribe el formulario. */
  async slugDisponible(slug: string): Promise<{ available: boolean; reason?: string }> {
    const limpio = slug.toLowerCase().trim();
    if (this.reservado(limpio)) {
      return { available: false, reason: "Está reservado" };
    }
    const existe = await runUnscoped("alta: comprobar subdominio libre", () =>
      this.prisma.organization.findUnique({ where: { slug: limpio } }),
    );
    return existe ? { available: false, reason: "Ya está ocupado" } : { available: true };
  }

  private assertAltasPermitidas(ip: string): void {
    const rec = this.altas.get(ip);
    if (!rec) return;
    if (Date.now() - rec.firstAt > ALTAS_VENTANA_MS) {
      this.altas.delete(ip);
      return;
    }
    if (rec.count >= ALTAS_MAX) {
      throw new HttpException(
        "Demasiadas altas desde esta conexión. Inténtalo dentro de una hora.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private registrarAlta(ip: string): void {
    const rec = this.altas.get(ip);
    if (rec && Date.now() - rec.firstAt <= ALTAS_VENTANA_MS) {
      rec.count += 1;
    } else {
      this.altas.set(ip, { count: 1, firstAt: Date.now() });
    }
  }

  private urlFor(slug: string): string {
    const base = this.baseDomain;
    const protocolo = base.startsWith("localhost") ? "http" : "https";
    return `${protocolo}://${slug}.${base}`;
  }
}
