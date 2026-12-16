import { Body, Controller, Get, Param, Post, Put, Query, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import {
  replyFeedbackSchema,
  supportSettingsSchema,
  type PlatformFeedback,
  type PlatformOpinionSummary,
  type PlatformSupportOverview,
  type ReplyFeedbackInput,
  type SupportSettings,
} from "@crm/shared";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { PlatformAdminGuard, type PlatformClaims } from "../platform/platform-admin.guard";
import { SupportService } from "./support.service";

/** La consola: el soporte (cifras, hilos, cuenta que atiende) y responder opiniones. */
@Controller("platform")
@UseGuards(PlatformAdminGuard)
export class PlatformSupportController {
  constructor(private readonly support: SupportService) {}

  private actor(req: Request): string {
    return (req as unknown as { platformClaims?: PlatformClaims }).platformClaims?.email ?? "?";
  }

  @Get("support")
  overview(@Query("orgId") orgId?: string): Promise<PlatformSupportOverview> {
    return this.support.overview({ orgId: orgId?.trim() || undefined });
  }

  @Put("support/settings")
  settings(
    @Body(new ZodValidationPipe(supportSettingsSchema)) body: SupportSettings,
    @Req() req: Request,
  ): Promise<PlatformSupportOverview> {
    return this.support.saveSettings(body, this.actor(req));
  }

  @Get("opinions/summary")
  opinions(@Query("days") days?: string): Promise<PlatformOpinionSummary> {
    const n = Math.min(365, Math.max(1, Math.round(Number(days)) || 30));
    return this.support.opinionSummary(n);
  }

  @Post("feedback/:id/reply")
  reply(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(replyFeedbackSchema)) body: ReplyFeedbackInput,
    @Req() req: Request,
  ): Promise<Pick<PlatformFeedback, "id" | "status" | "reply" | "repliedAt">> {
    return this.support.replyToFeedback(id, body.text, this.actor(req));
  }
}
