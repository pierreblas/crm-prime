import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from "@nestjs/common";
import {
  sendSupportMessageSchema,
  type AccessTokenClaims,
  type SendSupportMessageInput,
  type SupportMessageDto,
  type SupportThreadDto,
  type SupportUnreadDto,
} from "@crm/shared";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { SupportService } from "./support.service";

/** El chat de soporte de cada persona: cualquiera del equipo puede escribirnos. */
@Controller("support")
@UseGuards(JwtAuthGuard)
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get("messages")
  thread(@CurrentUser() user: AccessTokenClaims, @Query("before") before?: string): Promise<SupportThreadDto> {
    return this.support.thread(user.sub, before?.trim() || undefined);
  }

  @Post("messages")
  @HttpCode(201)
  send(
    @CurrentUser() user: AccessTokenClaims,
    @Body(new ZodValidationPipe(sendSupportMessageSchema)) body: SendSupportMessageInput,
  ): Promise<SupportMessageDto> {
    return this.support.send(user.sub, body.text);
  }

  @Get("unread")
  unread(@CurrentUser() user: AccessTokenClaims): Promise<SupportUnreadDto> {
    return this.support.unread(user.sub);
  }

  @Post("read")
  @HttpCode(200)
  read(@CurrentUser() user: AccessTokenClaims): Promise<SupportUnreadDto> {
    return this.support.markRead(user.sub);
  }
}
