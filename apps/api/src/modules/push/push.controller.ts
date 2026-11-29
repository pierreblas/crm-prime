import { Body, Controller, Get, HttpCode, Post, Put, UseGuards } from "@nestjs/common";
import {
  registerPushDeviceSchema,
  unregisterPushDeviceSchema,
  updatePushPrefsSchema,
  type AccessTokenClaims,
  type PushState,
  type PushTestResult,
  type RegisterPushDeviceInput,
  type UnregisterPushDeviceInput,
  type UpdatePushPrefsInput,
} from "@crm/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { PushService } from "./push.service";

// Avisos al celular. Todo es de quien llama: sus celulares y sus preferencias.
@Controller("push")
@UseGuards(JwtAuthGuard)
export class PushController {
  constructor(private readonly push: PushService) {}

  @Get()
  state(@CurrentUser() user: AccessTokenClaims): Promise<PushState> {
    return this.push.state(user.sub);
  }

  @Put("preferences")
  updatePrefs(
    @CurrentUser() user: AccessTokenClaims,
    @Body(new ZodValidationPipe(updatePushPrefsSchema)) body: UpdatePushPrefsInput,
  ): Promise<PushState> {
    return this.push.updatePrefs(user.sub, body);
  }

  /** La app lo llama cada vez que arranca con la sesión iniciada. */
  @Post("devices")
  @HttpCode(200)
  async register(
    @CurrentUser() user: AccessTokenClaims,
    @Body(new ZodValidationPipe(registerPushDeviceSchema)) body: RegisterPushDeviceInput,
  ): Promise<{ ok: true }> {
    await this.push.register(user.sub, user.sid, body);
    return { ok: true };
  }

  /** Antes de cerrar sesión en el celular. */
  @Post("devices/unregister")
  @HttpCode(200)
  async unregister(
    @CurrentUser() user: AccessTokenClaims,
    @Body(new ZodValidationPipe(unregisterPushDeviceSchema)) body: UnregisterPushDeviceInput,
  ): Promise<{ ok: true }> {
    await this.push.unregister(user.sub, body.token);
    return { ok: true };
  }

  @Post("test")
  @HttpCode(200)
  test(@CurrentUser() user: AccessTokenClaims): Promise<PushTestResult> {
    return this.push.sendTest(user.sub);
  }
}
