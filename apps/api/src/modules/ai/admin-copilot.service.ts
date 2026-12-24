import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import type {
  AdminCopilotReply,
  AdminCopilotRequest,
  CopilotAction,
  CopilotActionResult,
  CopilotChoice,
  CopilotProposal,
  CopilotSpeech,
  CopilotTranscript,
} from "@crm/shared";
import { PrismaService } from "../../infra/prisma/prisma.service";
import type { ReadFile } from "../../infra/storage/storage.provider";
import { TenantService } from "../../infra/tenant/tenant.service";
import { tenancyMode } from "../../infra/tenant/tenant.context";
import { safeTimeZone } from "../dashboard/dashboard.service";
import { PermissionsService } from "../permissions/permissions.service";
import { AiSettingsService } from "./ai-settings.service";
import { AdminCopilotTools } from "./admin-copilot.tools";
import { docsIndex } from "./admin-copilot.docs";
import { copilotContext, copilotSystem, type CopilotRole } from "./admin-copilot.prompt";
import { CopilotActionsService, type ProposeContext } from "./copilot-actions.service";
import { choicesFromReply, claimFix, claimsDone, endsAsking } from "./copilot-claims";
import { draftFix, withFigureWarning } from "./copilot-drafts";
import { speechOf } from "./copilot-speech";
import { CopilotVoiceService } from "./copilot-voice.service";
import { localTime, type CopilotViewer } from "./copilot-viewer";
import { LLM_PROVIDER, type LLMProvider } from "./llm.provider";
import type { LlmAnyBlock, LlmMessage, LlmToolResultBlock, LlmToolUseBlock } from "./llm.types";

/**
 * Rondas por pregunta: de sobra para diagnosticar y para preparar un cambio
 * (consultar, leer los chats, proponer y responder), y un tope al gasto.
 */
export const MAX_STEPS = 8;
/** Turnos del hilo que se mandan al modelo: los últimos. */
const HISTORY_TURNS = 20;

const FINAL_NUDGE =
  "Ya no puedes hacer más consultas. Responde ahora con lo que tienes; si algo no pudiste comprobar, dilo.";
const NO_ANSWER = "No llegué a una respuesta con lo que pude consultar. ¿Me das algún dato más concreto?";

/**
 * El copiloto: el chat de toda la app (botón «Copiloto» de la cabecera), para
 * administradores y vendedores. Ayuda a vender (a quién atender, qué
 * responder, cómo va el embudo) y a usar Driony (con su documentación y, para
 * el administrador, la configuración de la cuenta). Consulta (AdminCopilotTools
 * y CopilotSalesTools) y PROPONE cambios (CopilotActionsService): nada cambia
 * hasta que la persona lo confirma en la tarjeta que le enseña la app, y eso
 * llega por `runAction`. Nunca enseña ni toca más de lo que quien pregunta
 * puede ver y hacer en Driony.
 *
 * Gasta la IA de la empresa desde la primera pregunta, como el copiloto del
 * chat: sus tokens del plan o su clave. Con los tokens gastados se detiene.
 * (Hasta noviembre de 2026 las primeras 200 preguntas del mes las pagaba
 * Driony; ya no.) El consumo aparece como «Copiloto» en Ajustes › Consumo de IA.
 */
@Injectable()
export class AdminCopilotService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: AiSettingsService,
    private readonly tenant: TenantService,
    private readonly tools: AdminCopilotTools,
    private readonly actions: CopilotActionsService,
    private readonly voice: CopilotVoiceService,
    private readonly perms: PermissionsService,
    @Inject(LLM_PROVIDER) private readonly llm: LLMProvider,
  ) {}

  async ask(input: AdminCopilotRequest, userId: string): Promise<AdminCopilotReply> {
    await this.assertReady();
    return this.answer(input, userId);
  }

  /** La persona confirmó una acción de la tarjeta: se comprueba de nuevo y se hace. No gasta IA. */
  async runAction(action: CopilotAction, userId: string): Promise<CopilotActionResult> {
    return this.actions.run(action, await this.viewerOf(userId, undefined));
  }

  /**
   * Lo que alguien le pide hablando, pasado a texto para preguntarlo como
   * siempre. Gasta la IA de la empresa, así que pide lo mismo que preguntar.
   */
  async transcribe(file: ReadFile, userId: string, opts: { aloud?: boolean } = {}): Promise<CopilotTranscript> {
    await this.assertReady();
    return this.voice.transcribe(file, await this.viewerOf(userId, undefined), opts);
  }

  /** La respuesta, dicha en voz alta (solo lo corto que ya venía en `speech`). */
  async speak(text: string, userId: string): Promise<CopilotSpeech> {
    await this.assertReady();
    return this.voice.speak(text, userId);
  }

  /** «Deshacer» de una acción recién confirmada. */
  async undoAction(token: string, userId: string): Promise<{ ok: true }> {
    return this.actions.undo(token, await this.viewerOf(userId, undefined));
  }

  /** Quien pregunta, con lo que puede ver: de aquí sale qué consultas tiene y cómo se acotan. */
  private async viewerOf(userId: string, timeZone: string | undefined): Promise<CopilotViewer> {
    const [access, conversationWhere, contactWhere] = await Promise.all([
      this.perms.forUser(userId),
      this.perms.conversationWhere(userId),
      this.perms.contactWhere(userId),
    ]);
    return {
      userId,
      isAdmin: access.role === "ADMIN",
      perms: access.perms,
      conversationWhere,
      contactWhere,
      timeZone: safeTimeZone(timeZone),
    };
  }

  private async answer(input: AdminCopilotRequest, userId: string): Promise<AdminCopilotReply> {
    const [org, me, viewer] = await Promise.all([
      this.prisma.organization.findUnique({ where: { id: this.tenant.orgId() }, select: { name: true } }),
      this.prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } }),
      this.viewerOf(userId, input.timeZone),
    ]);
    const role: CopilotRole = viewer.isAdmin ? "admin" : "seller";

    const system = copilotSystem(role, docsIndex(this.tools.docs()));
    const systemDynamic = copilotContext({
      orgName: org?.name ?? "",
      userName: me?.name ?? me?.email ?? "",
      role,
      path: input.path ?? null,
      conversationId: input.conversationId ?? null,
      localNow: localTime(new Date(), viewer.timeZone),
      timeZone: viewer.timeZone,
    });
    const tools = [...this.tools.definitions(viewer), ...this.actions.definitions(viewer)];
    const messages = toLlmHistory(input.messages);
    const consulted: string[] = [];
    const seen = new Set<string>();
    // Lo que respalda una cifra en un mensaje para el cliente: lo que se consulte
    // en esta pregunta y lo que escribió la propia persona (ver copilot-drafts).
    const evidence: string[] = input.messages.filter((m) => m.role === "user").map((m) => m.content);
    let readChat = false;
    let corrected = false;
    let claimFixed = false;
    let model = "";
    // Lo que va preparando para que la persona lo confirme, y las opciones si duda.
    const proposals: CopilotProposal[] = [];
    const proposedKeys = new Set<string>();
    let choices: CopilotChoice[] = [];
    const propose: ProposeContext = { readChats: new Set<string>(), evidence, proposed: 0 };
    const finish = (reply: string): AdminCopilotReply => {
      // Opciones para elegir con un toque: solo si no preparó nada y termina preguntando.
      // Las que dio una herramienta al dudar (etapas, personas, horas); si no, los
      // clientes que la propia respuesta nombra con su chat.
      const options = proposals.length || !endsAsking(reply) ? [] : choices.length ? choices : choicesFromReply(reply);
      return {
        reply: withFigureWarning(reply, evidence),
        consulted,
        provider: this.llm.name,
        model,
        ...(proposals.length ? { actions: proposals } : options.length ? { choices: options } : {}),
        // Preguntó hablando: va también lo que hay que decirle en voz alta.
        ...(input.spoken ? { speech: speechOf(reply) } : {}),
      };
    };

    for (let step = 0; step < MAX_STEPS; step++) {
      const res = await this.llm.generate({
        system,
        systemDynamic,
        // El prompt fijo cambia con el rol: cada uno, su caché.
        cacheKey: `copilot:${role}`,
        messages,
        tools,
        maxTokens: 1500,
        effort: "medium",
        feature: "admin_copilot",
      });
      model = res.model;
      const text = res.content
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join("")
        .trim();
      const toolUses = res.content.filter((b): b is LlmToolUseBlock => b.type === "tool_use");

      if (!toolUses.length || step === MAX_STEPS - 1) {
        const reply = text || NO_ANSWER;
        // Un mensaje propuesto sin leer el chat, o con un precio que no salió de
        // ninguna consulta, vuelve al modelo una vez; si insiste, sale con aviso.
        const fix =
          !corrected && step < MAX_STEPS - 1
            ? draftFix(reply, { openChatId: input.conversationId ?? null, readChat, evidence })
            : null;
        if (fix) {
          corrected = true;
          messages.push({ role: "assistant", content: res.content }, { role: "user", content: fix });
          continue;
        }
        // «Listo, lo moví»: no movió nada, lo dejó preparado (o ni eso). Vuelve una vez.
        if (!claimFixed && step < MAX_STEPS - 1 && claimsDone(reply)) {
          claimFixed = true;
          messages.push({ role: "assistant", content: res.content }, { role: "user", content: claimFix(proposals.length) });
          continue;
        }
        return finish(reply);
      }

      messages.push({ role: "assistant", content: res.content });
      const byId = new Map<string, string>();
      // Primero las consultas (a la vez): proponer un borrador necesita el chat ya leído.
      await Promise.all(
        toolUses
          .filter((tu) => !this.actions.has(tu.name))
          .map(async (tu) => {
            // Repetir una consulta no aporta nada: se le avisa en vez de repetirla.
            const key = `${tu.name}:${JSON.stringify(tu.input ?? {})}`;
            if (seen.has(key)) {
              byId.set(tu.id, "Ya lo consultaste: usa ese resultado.");
              return;
            }
            seen.add(key);
            const label = this.tools.label(tu.name, tu.input ?? {});
            if (!consulted.includes(label)) consulted.push(label);
            const output = await this.tools.run(tu.name, tu.input ?? {}, viewer);
            evidence.push(output);
            if (tu.name === "read_conversation") {
              readChat = true;
              // Solo cuenta como leído si de verdad lo pudo leer.
              if (output.startsWith("{")) propose.readChats.add(String(tu.input?.conversationId ?? "").trim());
            }
            byId.set(tu.id, output);
          }),
      );
      // Después lo que propone, en su orden: así sale en la tarjeta como lo pidió la persona.
      for (const tu of toolUses.filter((t) => this.actions.has(t.name))) {
        // Repetir lo ya preparado no; reintentar lo que no se pudo (leyó el chat, quitó la cifra) sí.
        const key = `${tu.name}:${JSON.stringify(tu.input ?? {})}`;
        if (seen.has(key)) {
          byId.set(tu.id, "Eso ya lo preparaste en esta pregunta: no lo repitas.");
          continue;
        }
        const out = await this.actions.propose(tu.name, tu.input ?? {}, viewer, propose);
        if (out.proposals.length) seen.add(key);
        for (const p of out.proposals) {
          const k = JSON.stringify(p.action);
          if (proposedKeys.has(k)) continue;
          proposedKeys.add(k);
          proposals.push(p);
        }
        propose.proposed = proposals.length;
        if (out.choices.length) choices = out.choices;
        // Lo que devuelve proponer repite lo que escribió el modelo: no respalda ninguna cifra.
        byId.set(tu.id, out.text);
      }
      const results: LlmAnyBlock[] = toolUses.map(
        (tu): LlmToolResultBlock => ({ type: "tool_result", tool_use_id: tu.id, content: byId.get(tu.id) ?? "Sin resultado." }),
      );
      if (step === MAX_STEPS - 2) results.push({ type: "text", text: FINAL_NUDGE });
      messages.push({ role: "user", content: results });
    }
    return finish(NO_ANSWER);
  }

  /**
   * La IA de la empresa tiene que estar lista, igual que para el copiloto del
   * chat: con los tokens del mes gastados se detiene (el margen de gracia es
   * para que el agente termine lo empezado, no para el copiloto) y sin IA, un
   * error claro. En desarrollo local sin IA se deja pasar al simulado. El
   * aviso sirve a cualquiera del equipo: quien lo arregla es un administrador.
   */
  private async assertReady(): Promise<void> {
    const s = await this.settings.status();
    const onPlan = s.source === "included" || s.source === "none";
    if (onPlan && s.included && (s.included.full || s.included.exhausted)) {
      throw new BadRequestException({
        statusCode: 400,
        code: "AI_NOT_CONFIGURED",
        message:
          "Los tokens de IA de este mes se gastaron. Un administrador puede sumar tokens extra en Ajustes › Plan o conectar una clave propia en Ajustes › Inteligencia Artificial; el cupo vuelve el día 1.",
      });
    }
    if (s.ready) return;
    if (tenancyMode !== "multi" && process.env.NODE_ENV !== "production") return;
    throw new BadRequestException({
      statusCode: 400,
      code: "AI_NOT_CONFIGURED",
      message:
        "El Copiloto necesita IA y esta empresa no la tiene configurada. Un administrador puede conectar una clave de OpenAI o Anthropic en Ajustes › Inteligencia Artificial.",
    });
  }
}

/**
 * El hilo que manda el navegador, listo para el modelo: los últimos turnos,
 * empezando por una pregunta (los proveedores no aceptan que empiece el
 * asistente) y sin dos turnos seguidos del mismo rol.
 */
export function toLlmHistory(turns: AdminCopilotRequest["messages"]): LlmMessage[] {
  const out: LlmMessage[] = [];
  for (const t of turns.slice(-HISTORY_TURNS)) {
    const prev = out[out.length - 1];
    if (!prev && t.role === "assistant") continue;
    if (prev && prev.role === t.role) prev.content = `${prev.content as string}\n\n${t.content}`;
    else out.push({ role: t.role, content: t.content });
  }
  return out;
}
