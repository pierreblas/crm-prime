import { All, Body, Controller, Get, Header, HttpCode, Inject, NotFoundException, Optional, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { escapeHtml } from "../auth/system-email";
import { BillingService } from "./billing.service";
import { BILLING_GATEWAY, type BillingGateway } from "./gateway";
import { FakeGateway } from "./gateway/fake.gateway";

const page = (title: string, body: string) =>
  `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>body{margin:0;background:#edf4f3;font-family:Arial,Helvetica,sans-serif;color:#0b3a45}main{max-width:420px;margin:12vh auto 0;padding:28px;background:#fff;border:1px solid #cfdddb;border-radius:12px}h1{margin:0 0 10px;font-size:20px}p{margin:0 0 18px;line-height:1.5}button{padding:11px 16px;border:0;border-radius:8px;font-size:15px;cursor:pointer;margin-right:8px}.ok{background:#e2f80d;color:#0b3a45}.ko{background:#fff;border:1px solid #cfdddb;color:#0b3a45}</style></head><body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`;

/**
 * Las rutas a las que llama la pasarela de pagos, sin sesión.
 *
 * Nada de lo que llega aquí se cree tal cual: la pasarela solo manda un token y
 * Driony le pregunta a ella cómo quedó el pago o la tarjeta. La redirección va
 * siempre al subdominio de la empresa del pago, nunca a uno de la petición.
 */
@Controller("billing/gateway")
export class BillingPublicController {
  constructor(
    private readonly billing: BillingService,
    @Optional() @Inject(BILLING_GATEWAY) private readonly gateway: BillingGateway | null = null,
  ) {}

  /** Aviso de la pasarela («urlConfirmation»). Siempre 200: el resultado se guarda aparte. */
  @Post("confirm")
  @HttpCode(200)
  async confirm(@Body("token") token?: string): Promise<string> {
    if (typeof token === "string" && token) await this.billing.confirm(token).catch(() => null);
    return "ok";
  }

  /** El navegador vuelve de pagar («urlReturn»): la pasarela manda el token por POST. */
  @All("return")
  async back(@Query("p") p: string | undefined, @Body("token") bodyToken: unknown, @Query("token") queryToken: unknown, @Res() res: Response): Promise<void> {
    const token = typeof bodyToken === "string" ? bodyToken : typeof queryToken === "string" ? queryToken : undefined;
    res.redirect(303, await this.billing.returnTarget(typeof p === "string" ? p : undefined, token));
  }

  /** El navegador vuelve de registrar la tarjeta («url_return»). */
  @All("card-return")
  async cardBack(
    @Query("p") p: unknown,
    @Query("c") c: unknown,
    @Body("token") bodyToken: unknown,
    @Query("token") queryToken: unknown,
    @Res() res: Response,
  ): Promise<void> {
    const token = typeof bodyToken === "string" ? bodyToken : typeof queryToken === "string" ? queryToken : undefined;
    const ref = { p: typeof p === "string" ? p : undefined, c: typeof c === "string" ? c : undefined };
    res.redirect(303, await this.billing.cardReturnTarget(token, ref));
  }

  // ── Páginas de la pasarela simulada (BILLING_GATEWAY=fake, solo desarrollo) ──

  @Get("fake/pay")
  @Header("Content-Type", "text/html; charset=utf-8")
  fakePay(@Query("token") token: string): string {
    this.fake();
    const t = encodeURIComponent(String(token ?? ""));
    return page(
      "Pasarela simulada",
      `<p>Esto no cobra nada: es la pasarela de pruebas.</p><form method="post" action="pay?token=${t}&ok=1"><button class="ok">Pagar</button></form><form method="post" action="pay?token=${t}&ok=0"><button class="ko">Rechazar</button></form>`,
    );
  }

  @Post("fake/pay")
  fakePaid(@Query("token") token: string, @Query("ok") ok: string, @Res() res: Response): void {
    const back = this.fake().payCheckout(String(token), "Tarjeta de prueba", ok === "1");
    res.redirect(303, `${back}${back.includes("?") ? "&" : "?"}token=${encodeURIComponent(String(token))}`);
  }

  @Get("fake/card")
  @Header("Content-Type", "text/html; charset=utf-8")
  fakeCard(@Query("token") token: string): string {
    this.fake();
    const t = encodeURIComponent(String(token ?? ""));
    return page("Registrar tarjeta (simulada)", `<p>Esto no guarda ninguna tarjeta real.</p><form method="post" action="card?token=${t}"><button class="ok">Guardar Visa ••4242</button></form>`);
  }

  @Post("fake/card")
  fakeCardSaved(@Query("token") token: string, @Res() res: Response): void {
    const back = this.fake().completeCardRegistration(String(token), { brand: "Visa", last4: "4242" });
    res.redirect(303, `${back}${back.includes("?") ? "&" : "?"}token=${encodeURIComponent(String(token))}`);
  }

  private fake(): FakeGateway {
    if (!(this.gateway instanceof FakeGateway)) throw new NotFoundException();
    return this.gateway;
  }
}
