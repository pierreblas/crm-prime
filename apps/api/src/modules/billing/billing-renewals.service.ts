import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { env } from "../../common/utils/env";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { runInOrg, runUnscoped, tenancyMode } from "../../infra/tenant/tenant.context";
import { BillingService } from "./billing.service";

/** Cada cuánto se miran renovaciones, reintentos y pagos a medias. */
const SWEEP_EVERY_MS = 10 * 60_000;
/** Un pago pendiente se vuelve a consultar pasado este rato. */
const RECHECK_AFTER_MS = 10 * 60_000;
/** Por pasada; si hubiera más, la siguiente sigue. */
const BATCH = 200;

export interface SweepResult {
  charged: number;
  failed: number;
  ended: number;
  reminded: number;
  rechecked: number;
  /** Premios de referido que faltaban y se dieron en esta pasada. */
  rewarded: number;
}

/**
 * El barrido del cobro, cada 10 minutos: cobra las renovaciones que tocan (o
 * las renueva con el saldo de referidos, si las cubre), reintenta, baja a
 * Gratis al acabar la gracia, manda los avisos y vuelve a
 * preguntar por los pagos que siguen a medias (por si un aviso de la pasarela
 * se perdió). Solo mira empresas con suscripción creada por el cobro: las
 * llevadas a mano desde la consola no las toca. Cada empresa, en su contexto.
 * También avisa por correo cuando termina la prueba del alta.
 *
 * Se apaga con BILLING_SWEEP=off. Sin pasarela, en la nube solo manda el aviso
 * de fin de prueba; en una instalación propia no arranca.
 */
@Injectable()
export class BillingRenewalsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("Cobros");
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
  ) {}

  onModuleInit(): void {
    // En la nube arranca aunque no haya pasarela: el aviso de fin de prueba no depende del cobro.
    if (env("BILLING_SWEEP") === "off" || (!this.billing.enabled() && tenancyMode !== "multi")) return;
    this.timer = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep(now: Date = new Date()): Promise<SweepResult> {
    const out: SweepResult = { charged: 0, failed: 0, ended: 0, reminded: 0, rechecked: 0, rewarded: 0 };
    if (this.running) return out;
    this.running = true;
    try {
      out.reminded += await this.billing.sendTrialReminders(now);
      if (!this.billing.enabled()) return out;
      const due = await runUnscoped("cobros: renovaciones que tocan", () =>
        this.prisma.billingSubscription.findMany({
          // Las pendientes de pago se miran en cada pasada, no solo cuando toca
          // reintento o acaba la gracia: en cuanto su saldo de referidos cubre lo
          // que deben (un premio, un ajuste del operador, un pago que devolvió su
          // saldo) se renuevan. Son pocas: la gracia dura días.
          where: {
            OR: [{ status: "active", periodEnd: { lte: now } }, { status: "past_due" }],
          },
          select: { orgId: true },
          orderBy: { periodEnd: "asc" },
          take: BATCH,
        }),
      );
      for (const { orgId } of due) {
        try {
          const r = await runInOrg(orgId, () => this.billing.processRenewal(now));
          if (r === "charged") out.charged++;
          else if (r === "failed") out.failed++;
          else if (r === "ended") out.ended++;
        } catch (e) {
          this.logger.error(`Renovación de ${orgId}: ${(e as Error).message}`);
        }
      }

      out.reminded += await this.billing.sendReminders(now);

      const pending = await runUnscoped("cobros: pagos a medias", () =>
        this.prisma.billingPayment.findMany({
          where: { status: "pending", createdAt: { lte: new Date(now.getTime() - RECHECK_AFTER_MS) } },
          select: { id: true, orgId: true },
          orderBy: { createdAt: "asc" },
          take: BATCH,
        }),
      );
      for (const p of pending) {
        try {
          const r = await runInOrg(p.orgId, () => this.billing.recheckPayment(p.id, now));
          if (r !== "skipped") out.rechecked++;
        } catch (e) {
          this.logger.error(`Pago ${p.id} sin revisar: ${(e as Error).message}`);
        }
      }
      // Los premios de referido que el paso de después del pago no llegó a dar.
      out.rewarded += await this.billing.awardMissingRewards(now);

      if (out.charged || out.failed || out.ended || out.rechecked || out.rewarded) {
        this.logger.log(`Barrido: ${out.charged} cobradas, ${out.failed} fallidas, ${out.ended} terminadas, ${out.rechecked} pagos revisados, ${out.rewarded} premios de referido`);
      }
      return out;
    } finally {
      this.running = false;
    }
  }
}
