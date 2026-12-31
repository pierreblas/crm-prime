import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, NotFoundException, Param, Post, Put, Query, Req, UseGuards } from "@nestjs/common";
import { ApiOperation } from "@nestjs/swagger";
import type { Request } from "express";
import {
  Role,
  referralInviteSchema,
  setReferralCodeSchema,
  type AccessTokenClaims,
  type ReferralCodeCheckDto,
  type ReferralInviteInput,
  type ReferralInviteResultDto,
  type ReferralStateDto,
  type SetReferralCodeInput,
} from "@crm/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { ReferralsService } from "./referrals.service";

/** Códigos que no existen que puede probar una misma dirección antes de tener que esperar. */
const MISSES_MAX = 60;
const MISSES_WINDOW_MS = 10 * 60_000;

@Controller("referrals")
export class ReferralsController {
  /** Códigos desconocidos probados por cada dirección (en memoria): ver `byCode`. */
  private readonly misses = new Map<string, number[]>();

  constructor(private readonly referrals: ReferralsService) {}

  /**
   * Si el programa admite códigos hoy. Pública: el registro la usa para
   * ofrecer el campo «¿Tienes un código de invitación?» solo cuando sirve.
   */
  @Get("open")
  @ApiOperation({ summary: "Si el programa de referidos está encendido" })
  async open(): Promise<{ open: boolean }> {
    return { open: await this.referrals.open() };
  }

  /** Elegir el código propio («PIERRE»). El anterior sigue valiendo. Solo administradores. */
  @Put("code")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: "Elegir el código de referido de la empresa" })
  setCode(@Body(new ZodValidationPipe(setReferralCodeSchema)) body: SetReferralCodeInput): Promise<ReferralStateDto> {
    return this.referrals.setCode(body.code);
  }

  /** Mientras se escribe: si ese código se puede elegir. No reserva nada. */
  @Get("code-check")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: "Si un código de referido está libre" })
  checkCode(@Query("code") code?: string): Promise<ReferralCodeCheckDto> {
    return this.referrals.checkCode(typeof code === "string" ? code.slice(0, 64) : "");
  }

  /** El bloque «Recomienda Driony» de Ajustes › Plan. Solo administradores, como el cobro. */
  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: "El enlace, el saldo y los referidos de la empresa" })
  state(): Promise<ReferralStateDto> {
    return this.referrals.state();
  }

  /**
   * «Invitar»: manda el enlace de la empresa por correo a las direcciones que
   * escribe el administrador. Como mucho diez por envío; los topes por día y
   * por dirección los lleva el servicio.
   */
  @Post("invites")
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: "Invitar por correo con el enlace de la empresa" })
  invite(@Body(new ZodValidationPipe(referralInviteSchema)) body: ReferralInviteInput, @CurrentUser() user: AccessTokenClaims): Promise<ReferralInviteResultDto> {
    return this.referrals.invite(body, user.sub);
  }

  /**
   * De quién es un enlace de referido. Pública: la usa la web para la franja
   * «Te recomienda…» de quien llega con el enlace. Solo el nombre de la empresa
   * y la bienvenida que se ofrece hoy. Con el programa apagado no hay nadie.
   */
  @Get("code/:code")
  @ApiOperation({ summary: "La empresa que recomienda con un código y la bienvenida que se ofrece" })
  async byCode(@Param("code") code: string, @Req() req?: Request): Promise<{ name: string; welcomeCents: number; currency: string }> {
    // Con códigos a elección («PIERRE») se pueden adivinar: quien prueba muchos
    // que no existen desde una misma dirección tiene que esperar. Los aciertos
    // no cuentan, así que la web (que pregunta por los de sus visitas) no se frena.
    const who = req?.ip ?? "?";
    const now = Date.now();
    const recent = (this.misses.get(who) ?? []).filter((t) => now - t < MISSES_WINDOW_MS);
    if (recent.length >= MISSES_MAX) throw new HttpException("Demasiados intentos. Espera unos minutos.", HttpStatus.TOO_MANY_REQUESTS);
    const found = await this.referrals.offer(code);
    if (!found) {
      recent.push(now);
      this.misses.set(who, recent);
      if (this.misses.size > 5000) for (const [k, v] of this.misses) if (!v.some((t) => now - t < MISSES_WINDOW_MS)) this.misses.delete(k);
      throw new NotFoundException("Código de referido desconocido");
    }
    return found;
  }
}
