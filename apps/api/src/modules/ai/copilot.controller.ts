import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post, Query, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  adminCopilotRequestSchema,
  copilotAskSchema,
  copilotRewriteSchema,
  copilotRunActionSchema,
  copilotSpeakSchema,
  copilotUndoSchema,
  COPILOT_VOICE_MAX_BYTES,
  type AccessTokenClaims,
  type AdminCopilotReply,
  type AdminCopilotRequest,
  type AiStatus,
  type ContactMemory,
  type CopilotActionResult,
  type CopilotAskInput,
  type CopilotAskResult,
  type CopilotRunActionInput,
  type CopilotSpeakInput,
  type CopilotSpeech,
  type CopilotTranscript,
  type CopilotUndoInput,
  type CopilotRewriteInput,
  type CopilotRewriteResult,
  type CopilotSummary,
} from "@crm/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { AdminCopilotService } from "./admin-copilot.service";
import { CopilotService } from "./copilot.service";

/** Copiloto del equipo. Lo usa cualquier usuario que atiende conversaciones. */
@Controller("ai")
@UseGuards(JwtAuthGuard)
export class CopilotController {
  constructor(
    private readonly copilot: CopilotService,
    private readonly adminCopilot: AdminCopilotService,
  ) {}

  /** ¿Hay IA con clave para esta empresa? Sin claves ni datos sensibles. */
  @Get("status")
  status(): Promise<AiStatus> {
    return this.copilot.status();
  }

  /**
   * El copiloto de la cabecera: ventas y ayuda, para todo el equipo. Consulta
   * y propone; a cada uno le enseña lo que puede ver (el servicio acota por sus
   * permisos). La ruta conserva el nombre de cuando era solo del administrador.
   */
  @Post("admin-copilot")
  @HttpCode(200)
  askAdmin(
    @Body(new ZodValidationPipe(adminCopilotRequestSchema)) body: AdminCopilotRequest,
    @CurrentUser() user: AccessTokenClaims,
  ): Promise<AdminCopilotReply> {
    return this.adminCopilot.ask(body, user.sub);
  }

  /**
   * La persona confirmó en la tarjeta una acción que el copiloto propuso. Se
   * comprueba de nuevo con sus permisos y se hace como si la hubiera hecho a
   * mano. Una por llamada: la tarjeta las va marcando según terminan.
   */
  @Post("admin-copilot/actions")
  @HttpCode(200)
  runAction(
    @Body(new ZodValidationPipe(copilotRunActionSchema)) body: CopilotRunActionInput,
    @CurrentUser() user: AccessTokenClaims,
  ): Promise<CopilotActionResult> {
    return this.adminCopilot.runAction(body.action, user.sub);
  }

  /** «Deshacer» de una acción recién confirmada: vale un par de minutos y solo para quien la hizo. */
  @Post("admin-copilot/actions/undo")
  @HttpCode(200)
  undoAction(
    @Body(new ZodValidationPipe(copilotUndoSchema)) body: CopilotUndoInput,
    @CurrentUser() user: AccessTokenClaims,
  ): Promise<{ ok: true }> {
    return this.adminCopilot.undoAction(body.token, user.sub);
  }

  /**
   * Hablarle al copiloto: el audio del micrófono se pasa a texto y vuelve para
   * preguntarlo como siempre. Para todo el equipo. El audio no se guarda.
   * `?aloud=1`: la respuesta se dirá en voz alta, y la voz se va conectando ya.
   */
  @Post("admin-copilot/transcribe")
  @HttpCode(200)
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: COPILOT_VOICE_MAX_BYTES } }))
  transcribe(
    @CurrentUser() user: AccessTokenClaims,
    @UploadedFile() file?: Express.Multer.File,
    @Query("aloud") aloud?: string,
  ): Promise<CopilotTranscript> {
    if (!file?.size) throw new BadRequestException("No llegó ningún audio. Prueba otra vez.");
    if (!/^(audio|video)\//.test(file.mimetype)) throw new BadRequestException("Eso no es un audio.");
    return this.adminCopilot.transcribe(
      { buffer: file.buffer, mimeType: file.mimetype, size: file.size, fileName: file.originalname },
      user.sub,
      { aloud: aloud === "1" },
    );
  }

  /** Lo que el copiloto dice en voz alta cuando le preguntaron hablando: un audio corto. */
  @Post("admin-copilot/speak")
  @HttpCode(200)
  speak(
    @Body(new ZodValidationPipe(copilotSpeakSchema)) body: CopilotSpeakInput,
    @CurrentUser() user: AccessTokenClaims,
  ): Promise<CopilotSpeech> {
    return this.adminCopilot.speak(body.text, user.sub);
  }

  @Post("conversations/:id/rewrite")
  @HttpCode(200)
  rewrite(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(copilotRewriteSchema)) body: CopilotRewriteInput,
  ): Promise<CopilotRewriteResult> {
    return this.copilot.rewrite(id, body);
  }

  @Post("conversations/:id/summary")
  @HttpCode(200)
  summary(@Param("id") id: string): Promise<CopilotSummary> {
    return this.copilot.summary(id);
  }

  @Post("conversations/:id/ask")
  @HttpCode(200)
  ask(
    @Param("id") id: string,
    @Body(new ZodValidationPipe(copilotAskSchema)) body: CopilotAskInput,
  ): Promise<CopilotAskResult> {
    return this.copilot.ask(id, body);
  }

  @Get("conversations/:id/memory")
  memory(@Param("id") id: string): Promise<ContactMemory> {
    return this.copilot.memoryFor(id);
  }

  @Post("conversations/:id/memory")
  @HttpCode(200)
  refreshMemory(@Param("id") id: string): Promise<ContactMemory> {
    return this.copilot.refreshMemory(id);
  }
}
