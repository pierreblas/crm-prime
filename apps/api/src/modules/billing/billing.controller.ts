import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import {
  Role,
  startCheckoutSchema,
  type AccessTokenClaims,
  type BillingPaymentDto,
  type BillingQuoteDto,
  type BillingStateDto,
  type CheckoutResultDto,
  type StartCheckoutInput,
} from "@crm/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { BillingService } from "./billing.service";

/**
 * Pagar el plan y los tokens extra desde Ajustes › Plan. Todo es de
 * administradores: la tarjeta, los pagos y la renovación son de la empresa.
 */
@Controller("billing")
@UseGuards(JwtAuthGuard, RolesGuard)
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  @Roles(Role.ADMIN)
  state(): Promise<BillingStateDto> {
    return this.billing.state();
  }

  @Post("checkout")
  @HttpCode(200)
  @Roles(Role.ADMIN)
  checkout(
    @Body(new ZodValidationPipe(startCheckoutSchema)) body: StartCheckoutInput,
    @CurrentUser() user: AccessTokenClaims,
  ): Promise<CheckoutResultDto> {
    return this.billing.startCheckout(body, user.sub);
  }

  /** La cifra antes de cobrar: precio, saldo de referidos y lo que queda por pagar. No cambia nada. */
  @Post("quote")
  @HttpCode(200)
  @Roles(Role.ADMIN)
  quote(@Body(new ZodValidationPipe(startCheckoutSchema)) body: StartCheckoutInput): Promise<BillingQuoteDto> {
    return this.billing.quote(body);
  }

  /** Para la pantalla que espera la confirmación de un pago. */
  @Get("payments/:id")
  @Roles(Role.ADMIN)
  payment(@Param("id") id: string): Promise<BillingPaymentDto> {
    return this.billing.paymentStatus(id);
  }

  @Post("card")
  @HttpCode(200)
  @Roles(Role.ADMIN)
  startCard(@CurrentUser() user: AccessTokenClaims): Promise<{ url: string }> {
    return this.billing.startCardRegistration(user.sub);
  }

  @Delete("card")
  @Roles(Role.ADMIN)
  async removeCard(@CurrentUser() user: AccessTokenClaims): Promise<{ ok: true }> {
    await this.billing.removeCard(user.sub);
    return { ok: true };
  }

  @Post("cancel")
  @HttpCode(200)
  @Roles(Role.ADMIN)
  async cancel(@CurrentUser() user: AccessTokenClaims): Promise<{ ok: true }> {
    await this.billing.cancelRenewal(user.sub);
    return { ok: true };
  }

  @Post("reactivate")
  @HttpCode(200)
  @Roles(Role.ADMIN)
  async reactivate(@CurrentUser() user: AccessTokenClaims): Promise<{ ok: true }> {
    await this.billing.reactivate(user.sub);
    return { ok: true };
  }
}
