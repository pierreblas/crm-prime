import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from "@nestjs/common";
import { ApiOperation } from "@nestjs/swagger";
import { MARKETING_DAYS, marketingRequestSchema, type MarketingDays, type MarketingReport, type MarketingRequestInput } from "@crm/shared";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { PlatformAdminGuard } from "../platform/platform-admin.guard";
import { MarketingService } from "./marketing.service";

@Controller()
export class MarketingController {
  constructor(private readonly marketing: MarketingService) {}

  /**
   * El formulario de la landing de anuncios (driony.com/empieza) y el de la
   * página de diagnóstico (driony.com/diagnostico). Público, como el alta: lo
   * llama la web desde su servidor, con el anuncio de la cookie.
   */
  @Post("marketing/requests")
  @HttpCode(200)
  @ApiOperation({ summary: "Solicitud de implementación, de reunión o de diagnóstico desde la web pública" })
  async request(@Body(new ZodValidationPipe(marketingRequestSchema)) body: MarketingRequestInput): Promise<{ id: string }> {
    const r = await this.marketing.createRequest(body);
    return { id: r.id };
  }

  /** La pestaña «Publicidad» de la consola: solo la cuenta maestra. */
  @Get("platform/marketing")
  @UseGuards(PlatformAdminGuard)
  report(@Query("days") days?: string): Promise<MarketingReport> {
    const n = Number(days);
    const valid = (MARKETING_DAYS as readonly number[]).includes(n) ? (n as MarketingDays) : 30;
    return this.marketing.report(valid);
  }
}
