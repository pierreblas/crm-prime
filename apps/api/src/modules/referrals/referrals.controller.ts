import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, UseGuards } from "@nestjs/common";
import { ApiOperation } from "@nestjs/swagger";
import { Role, referralInviteSchema, type AccessTokenClaims, type ReferralInviteInput, type ReferralInviteResultDto, type ReferralStateDto } from "@crm/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { ReferralsService } from "./referrals.service";

@Controller("referrals")
export class ReferralsController {
  constructor(private readonly referrals: ReferralsService) {}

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
  async byCode(@Param("code") code: string): Promise<{ name: string; welcomeCents: number; currency: string }> {
    const found = await this.referrals.offer(code);
    if (!found) throw new NotFoundException("Código de referido desconocido");
    return found;
  }
}
