import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  createDealSchema,
  createPipelineSchema,
  createStageAutomationSchema,
  createStageSchema,
  discardDealSchema,
  moveDealSchema,
  reorderPipelinesSchema,
  reorderStagesSchema,
  updateDealSchema,
  updatePipelineSchema,
  updateStageAutomationSchema,
  updateStageSchema,
  bulkDealsSchema,
  saveLossReasonsSchema,
  type BulkDealsInput,
  type SaveLossReasonsInput,
  type CreateDealInput,
  type CreatePipelineInput,
  type CreateStageAutomationInput,
  type CreateStageInput,
  type DiscardDealInput,
  type MoveDealInput,
  type ReorderPipelinesInput,
  type ReorderStagesInput,
  type UpdateDealInput,
  type UpdatePipelineInput,
  type UpdateStageAutomationInput,
  type UpdateStageInput,
} from "@crm/shared";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import type { AccessTokenClaims } from "@crm/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PipelineService } from "./pipeline.service";

@Controller()
@UseGuards(JwtAuthGuard)
export class PipelineController {
  constructor(private readonly pipeline: PipelineService) {}

  // Tablero de un embudo (por defecto, el predeterminado). `view=discarded`
  // devuelve las oportunidades descartadas en vez de las abiertas.
  @Get("pipeline")
  getPipeline(@CurrentUser() user: AccessTokenClaims, @Query("id") id?: string, @Query("view") view?: string) {
    return this.pipeline.getPipeline(id || undefined, view === "discarded" ? "discarded" : "open", user.sub);
  }

  // ── Embudos ────────────────────────────────────────────────
  @Get("pipelines")
  listPipelines() {
    return this.pipeline.listPipelines();
  }

  @Post("pipelines")
  createPipeline(
    @Body(new ZodValidationPipe(createPipelineSchema)) body: CreatePipelineInput,
  ) {
    return this.pipeline.createPipeline(body);
  }

  @Patch("pipelines/reorder")
  reorderPipelines(
    @Body(new ZodValidationPipe(reorderPipelinesSchema)) body: ReorderPipelinesInput,
  ) {
    return this.pipeline.reorderPipelines(body.ids);
  }

  @Patch("pipelines/:id")
  updatePipeline(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(updatePipelineSchema)) body: UpdatePipelineInput,
  ) {
    return this.pipeline.updatePipeline(id, body);
  }

  @Delete("pipelines/:id")
  deletePipeline(@Param("id") id: string) {
    return this.pipeline.deletePipeline(id);
  }

  // Etapas de todos los embudos, con el nombre de cada embudo: para los
  // selectores que no están en el tablero (la bandeja).
  @Get("stages")
  listStages() {
    return this.pipeline.listStagesAll();
  }

  // ── Oportunidades ──────────────────────────────────────────
  // Las abiertas de un contacto (la bandeja las enseña junto al chat).
  @Get("deals")
  listDeals(@Query("contactId") contactId?: string) {
    return this.pipeline.dealsForContact(contactId ?? "");
  }

  @Post("deals")
  createDeal(
    @Body(new ZodValidationPipe(createDealSchema)) body: CreateDealInput,
  ) {
    return this.pipeline.createDeal(body);
  }

  /** Varias a la vez: mover, cambiar vendedor, etiquetar o descartar. */
  @Post("deals/bulk")
  bulkDeals(@CurrentUser() user: AccessTokenClaims, @Body(new ZodValidationPipe(bulkDealsSchema)) body: BulkDealsInput) {
    return this.pipeline.bulk(body, user.sub);
  }

  /** Quién la movió, cuándo y por qué. */
  @Get("deals/:id/events")
  dealEvents(@Param("id") id: string) {
    return this.pipeline.dealEvents(id);
  }

  @Get("loss-reasons")
  lossReasons() {
    return this.pipeline.lossReasons();
  }

  @Put("loss-reasons")
  saveLossReasons(@Body(new ZodValidationPipe(saveLossReasonsSchema)) body: SaveLossReasonsInput) {
    return this.pipeline.saveLossReasons(body.names);
  }

  @Patch("deals/:id/stage")
  moveDeal(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(moveDealSchema)) body: MoveDealInput,
  ) {
    return this.pipeline.moveDeal(id, body);
  }

  @Post("deals/:id/discard")
  discardDeal(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(discardDealSchema)) body: DiscardDealInput,
  ) {
    return this.pipeline.discardDeal(id, body);
  }

  @Post("deals/:id/restore")
  restoreDeal(@Param("id") id: string) {
    return this.pipeline.restoreDeal(id);
  }

  @Patch("deals/:id")
  updateDeal(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(updateDealSchema)) body: UpdateDealInput,
  ) {
    return this.pipeline.updateDeal(id, body);
  }

  @Delete("deals/:id")
  deleteDeal(@CurrentUser() user: AccessTokenClaims, @Param("id") id: string) {
    return this.pipeline.deleteDeal(id, user.sub);
  }

  // ── Etapas ─────────────────────────────────────────────────
  @Post("stages")
  createStage(
    @Body(new ZodValidationPipe(createStageSchema)) body: CreateStageInput,
  ) {
    return this.pipeline.createStage(body);
  }

  @Patch("stages/reorder")
  reorderStages(
    @Body(new ZodValidationPipe(reorderStagesSchema)) body: ReorderStagesInput,
  ) {
    return this.pipeline.reorderStages(body);
  }

  @Patch("stages/:id")
  updateStage(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(updateStageSchema)) body: UpdateStageInput,
  ) {
    return this.pipeline.updateStage(id, body);
  }

  @Delete("stages/:id")
  deleteStage(@Param("id") id: string) {
    return this.pipeline.deleteStage(id);
  }

  // ── Automatizaciones de etapa ──────────────────────────────
  @Post("stages/:id/automations")
  createStageAutomation(
    @Param("id") stageId: string,
    @Body(new ZodValidationPipe(createStageAutomationSchema)) body: CreateStageAutomationInput,
  ) {
    return this.pipeline.createStageAutomation(stageId, body);
  }

  @Patch("stage-automations/:id")
  updateStageAutomation(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(updateStageAutomationSchema)) body: UpdateStageAutomationInput,
  ) {
    return this.pipeline.updateStageAutomation(id, body);
  }

  @Delete("stage-automations/:id")
  deleteStageAutomation(@Param("id") id: string) {
    return this.pipeline.deleteStageAutomation(id);
  }
}
