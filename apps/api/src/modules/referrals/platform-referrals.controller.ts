import { Body, Controller, Get, HttpCode, Param, Post, Put, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import {
  adjustCreditSchema,
  platformRetireReferralCodeSchema,
  platformSetReferralCodeSchema,
  referralSettingsSchema,
  setReferrerSchema,
  type AdjustCreditInput,
  type PlatformReferralDto,
  type PlatformRetireReferralCodeInput,
  type PlatformSetReferralCodeInput,
  type ReferralProgramDto,
  type ReferralReportDto,
  type ReferralSettings,
  type SetReferrerInput,
} from "@crm/shared";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { PlatformAdminGuard, type PlatformClaims } from "../platform/platform-admin.guard";
import { ReferralsService } from "./referrals.service";

/** Referidos en la consola de plataforma: solo la cuenta maestra. */
@Controller("platform")
@UseGuards(PlatformAdminGuard)
export class PlatformReferralsController {
  constructor(private readonly referrals: ReferralsService) {}

  /** Quién actúa, para el diario del operador (lo deja el guardia). */
  private actor(req: Request): string {
    return (req as unknown as { platformClaims?: PlatformClaims }).platformClaims?.email ?? "?";
  }

  /** La pestaña «Referidos». */
  @Get("referrals")
  report(): Promise<ReferralReportDto> {
    return this.referrals.report();
  }

  /** «Ajustes del programa»: encenderlo o apagarlo y cambiar los dos importes. */
  @Put("referrals/settings")
  updateSettings(@Body(new ZodValidationPipe(referralSettingsSchema)) body: ReferralSettings, @Req() req: Request): Promise<ReferralProgramDto> {
    return this.referrals.updateSettings(body, this.actor(req));
  }

  /** El bloque «Referidos» de la ficha de una empresa. */
  @Get("orgs/:id/referral")
  detail(@Param("id") id: string): Promise<PlatformReferralDto> {
    return this.referrals.forOperator(id);
  }

  /** Poner o quitar (null) a quien recomendó a una empresa. */
  @Post("orgs/:id/referrer")
  @HttpCode(200)
  setReferrer(@Param("id") id: string, @Body(new ZodValidationPipe(setReferrerSchema)) body: SetReferrerInput, @Req() req: Request): Promise<PlatformReferralDto> {
    return this.referrals.setReferrer(id, body.referrerOrgId, this.actor(req));
  }

  /** Poner el código de referido de una empresa (el que tenía sigue valiendo). */
  @Put("orgs/:id/referral-code")
  setCode(@Param("id") id: string, @Body(new ZodValidationPipe(platformSetReferralCodeSchema)) body: PlatformSetReferralCodeInput, @Req() req: Request): Promise<PlatformReferralDto> {
    return this.referrals.operatorSetCode(id, body.code, this.actor(req));
  }

  /** Retirar un código de una empresa (deja de valer) o devolvérselo. */
  @Put("orgs/:id/referral-codes/:code")
  retireCode(
    @Param("id") id: string,
    @Param("code") code: string,
    @Body(new ZodValidationPipe(platformRetireReferralCodeSchema)) body: PlatformRetireReferralCodeInput,
    @Req() req: Request,
  ): Promise<PlatformReferralDto> {
    return this.referrals.operatorRetireCode(id, code, body.retired, this.actor(req));
  }

  /** «Ajustar saldo». */
  @Post("orgs/:id/credit")
  @HttpCode(200)
  adjustCredit(@Param("id") id: string, @Body(new ZodValidationPipe(adjustCreditSchema)) body: AdjustCreditInput, @Req() req: Request): Promise<PlatformReferralDto> {
    return this.referrals.adjustCredit(id, body, this.actor(req));
  }
}
