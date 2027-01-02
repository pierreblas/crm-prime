"use client";

import type {
  EmailAccountDto,
  EmailAccountPayload,
  EmailComposeContext,
  EmailDto,
  EmailTemplateDto,
  EmailTemplatePayload,
  EmailUnsubscribeDto,
  SendEmailPayload,
  SimulateTurnPayload,
  SimulateTurnReply,
  SimulateReviewPayload,
  SimulationReview,
  ChatReviewOverview,
  UpdateEmailAccountPayload,
} from "@crm/shared";
import { stripMediaName } from "@crm/shared";
import { uploadWithProgress, type UploadProgress } from "./upload";
import type { PushState, PushTestResult, RegisterPushDeviceInput, UpdatePushPrefsInput } from "@crm/shared";
import type { MarketingApiStatus } from "@crm/shared";
import type {
  BookingDto,
  BookingServiceDto,
  BookingServiceInput,
  BookingSettingsDto,
  CreateBookingInput,
  SlotDto,
  StaffScheduleDto,
  StaffScheduleInput,
  UpdateBookingInput,
  UpdateBookingServiceInput,
  UpdateBookingSettingsInput,
  BusinessSetupInput,
  BusinessSetupState,
  SetupAgentResult,
  SetupKnowledgeResult,
  SetupProfileResult,
  CreateProductFieldInput,
  ProductFieldDto,
  UpdateProductFieldInput,
  DashboardDto,
  FollowUpPreview,
  PaymentMethodDto,
  CreatePaymentMethodInput,
  UpdatePaymentMethodInput,
  AdSalesReport,
  DashboardPeriod,
  AiUsagePeriod,
  AiUsageReport,
  AcceptKnowledgeSuggestionInput,
  AiStatus,
  AnalyzeKnowledgeResult,
  ContactMemory,
  AdminCopilotReply,
  AdminCopilotRequest,
  CopilotAction,
  CopilotActionResult,
  CopilotSpeech,
  CopilotTranscript,
  BillingPaymentDto,
  CheckoutResultDto,
  StartCheckoutInput,
  CopilotAskInput,
  CopilotAskResult,
  CopilotRewriteInput,
  CopilotRewriteResult,
  CopilotSummary,
  ImportUrlInput,
  ImportUrlResult,
  KnowledgeIndexStatus,
  KnowledgeSuggestionDto,
  MyPlanDto,
  PlatformOrg,
  PlatformOverview,
  PlatformAuditEntry,
  PlatformHealth,
  PlatformLoginAsResult,
  PlatformOrgDetail,
  UpdatePlatformOrgInput,
  GrantAiPackInput,
  OnboardingDto,
  OnboardingStepKey,
  TourKey,
  AgentDto,
  AiMode,
  AiRunTrace,
  AiSuggestion,
  SessionDto,
  IngestKnowledgeInput,
  KnowledgeDocDto,
  KnowledgeHit,
  ContactDto,
  ConversationDto,
  EarlierConversation,
  ConversationFilter,
  ReplyFilter,
  ConversationStatus,
  CreateDealInput,
  UpdateDealInput,
  CreateStageInput,
  UpdateStageInput,
  CreatePipelineInput,
  UpdatePipelineInput,
  PipelineSummaryDto,
  PipelineView,
  StageDto,
  StageAutomationDto,
  CreateStageAutomationInput,
  UpdateStageAutomationInput,
  DealDto,
  MessageDto,
  NoteDto,
  ReplyDraftDto,
  PipelineDto,
  SendMessageInput,
  ConnectWhatsappInput,
  WhatsappChannel,
  ChannelTestResult,
  BotsResponse,
  BotDto,
  CreateBotInput,
  UpdateBotInput,
  FlowsResponse,
  FlowDto,
  FlowAdRef,
  FlowRunDto,
  CreateFlowInput,
  UpdateFlowInput,
  FlowAssistantRequest,
  FlowAssistantReply,
  PromptAssistantRequest,
  PromptAssistantReply,
  AssistantTranscript,
  AiSettingEventDto,
  AiSettingsDto,
  UpdateAiSettingsInput,
  AiConnectionTest,
  ApiKeyActivity,
  ApiKeyDto,
  WebhookSubscriptionDto,
  CreateWebhookInput,
  CreatedWebhook,
  UpdateWebhookInput,
  WebhookTestResult,
  CreateApiKeyInput,
  CreatedApiKey,
  UpdateApiKeyInput,
  IntegrationSettingsDto,
  UpdateIntegrationSettingsInput,
  IntegrationTestResult,
  PlaygroundRequest,
  PlaygroundReply,
  ResolveActionsResult,
  TemplateDto,
  CreateTemplateInput,
  UpdateTemplateInput,
  CampaignDto,
  CampaignMeta,
  CreateCampaignInput,
  UpdateCampaignInput,
  AudiencePreview,
  SourceDto,
  CreateSourceInput,
  UpdateSourceInput,
  SellersResponse,
  SellerDto,
  CreateUserInput,
  UpdateUserInput,
  TagDto,
  CreateTagInput,
  UpdateTagInput,
  PublicUser,
  UpdateProfileInput,
  ChangePasswordInput,
  ProductDto,
  ProductPage,
  CatalogGap,
  ProductBulkInput,
  ProductBulkResult,
  CreateProductInput,
  UpdateProductInput,
  ImportProductsInput,
  ProductSourceDto,
  ConnectProductSourceInput,
  UpdateProductSourceInput,
  TestProductSourceResult,
  SyncProductSourceResult,
  RemoveProductSourceMode,
  MercadoLibreConfig,
  MercadoLibreConnectStart,
  StartMercadoLibreConnectInput,
  ImportProductsResult,
  MetaPageDto,
  MetaLeadFormsResult,
  MetaPagesAvailableResult,
  ConnectMetaPagesInput,
  UpdateMetaPageInput,
  MetaLeadDto,
  MetaLeadStatusValue,
  ContactDirectoryPage,
  ContactListItem,
  ContactTagsDto,
  UpdateChannelInput,
  StageRef,
  UpdateContactInput,
  CreateContactInput,
  CustomFieldDto,
  CreateCustomFieldInput,
  UpdateCustomFieldInput,
  QuickReplyDto,
  CreateQuickReplyInput,
  UpdateQuickReplyInput,
  SyncTemplatesResult,
  SendInteractiveInput,
  SendTemplateMessageInput,
  ConnectTicketResult,
  UnreadCount,
  CallDto,
  CallToken,
  CallsConfig,
  CreateManualCallInput,
  UpdateCallInput,
  TwilioProvisionResult,
  ImplementationAssessment,
  ImplementationAssessmentRow,
  CrmLinkInput,
  CrmPipeline,
  CrmSearchResult,
  ImplementationQuote,
  CreateAssessmentInput,
  UpdateAssessmentInput,
  UpdateQuoteInput,
  QuoteAction,
  QuoteActionBody,
  PricingSettings,
  PricingSettingsDto,
  ImplementationActualInput,
  AgentCorrection,
  AgentTestCase,
  CaseDraft,
  ImproveOverview,
  ImproveResult,
  ImproveRun,
  SaveAgentTestCaseInput,
  StartImproveRunPayload,
  UpdateAgentTestCaseInput,
} from "@crm/shared";

// Fetchers del lado del cliente: llaman al BFF (mismo origen, cookie httpOnly).

let redirectingToLogin = false;

/**
 * fetch al BFF que cierra la sesión en el navegador cuando el servidor dice
 * que terminó: pasa por /auth/expired (borra la cookie) y vuelve aquí tras el
 * login. Mientras navega, la promesa no se resuelve para no disparar toasts de
 * error en todas las consultas a la vez.
 */
async function bffFetch(input: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, init);
  if (res.status !== 401) return res;
  const body = (await res.clone().json().catch(() => null)) as { code?: string } | null;
  if (!sessionExpired(res.status, body)) return res;
  return new Promise<Response>(() => {});
}

/** La sesión terminó: manda a entrar otra vez (una sola vez) y devuelve true. */
function sessionExpired(status: number, body: { code?: string } | null): boolean {
  if (status !== 401 || body?.code !== "SESSION_EXPIRED") return false;
  if (!redirectingToLogin) {
    redirectingToLogin = true;
    const back = window.location.pathname + window.location.search;
    window.location.assign(`/auth/expired?callbackUrl=${encodeURIComponent(back)}`);
  }
  return true;
}

// Extrae el mensaje de error del backend (NestJS responde { message }) para
// mostrar algo útil en vez de un genérico. Cae al fallback si no hay cuerpo.
async function errorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    const msg = (data as { message?: string | string[] }).message;
    if (Array.isArray(msg)) return msg.join(", ");
    if (typeof msg === "string" && msg) return msg;
  } catch {
    /* sin cuerpo JSON */
  }
  return fallback;
}

export type ConversationListParams = {
  filter?: ConversationFilter;
  status?: ConversationStatus;
  reply?: ReplyFilter;
  /** Nombres de etiqueta que debe tener el contacto (FILTER_NONE = ninguna). */
  tags?: string[];
  sourceId?: string;
  agentId?: string;
  channelId?: string;
  /** Último mensaje entre estas fechas (ISO). */
  from?: string;
  to?: string;
  /** Nombre o teléfono del contacto. */
  q?: string;
  /** Etapa del embudo de una oportunidad en curso del contacto (FILTER_NONE = sin ninguna). */
  stageId?: string;
  /** La tanda siguiente: los chats después de este (conversationCursor). */
  before?: string;
};

export async function fetchConversations(params: ConversationListParams = {}): Promise<ConversationDto[]> {
  const sp = new URLSearchParams({ filter: params.filter ?? "all" });
  if (params.reply && params.reply !== "all") sp.set("reply", params.reply);
  if (params.status) sp.set("status", params.status);
  if (params.tags?.length) sp.set("tags", params.tags.join(","));
  for (const k of ["sourceId", "agentId", "channelId", "from", "to", "q", "stageId", "before"] as const) {
    if (params[k]) sp.set(k, params[k]!);
  }
  const res = await bffFetch(`/api/bff/conversations?${sp.toString()}`);
  if (!res.ok) throw new Error("No se pudieron cargar las conversaciones");
  return res.json();
}

export async function assignConversation(
  conversationId: string,
  agentId: string | null,
): Promise<ConversationDto> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/assign`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agentId }),
  });
  if (!res.ok) throw new Error("No se pudo asignar");
  return res.json();
}

/** Al abrir el chat: pone a cero los mensajes sin leer de la conversación. */
export async function markConversationRead(conversationId: string): Promise<void> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/read`, { method: "PATCH" });
  if (!res.ok) throw new Error("No se pudo marcar como leída");
}

export async function setConversationStatus(
  conversationId: string,
  status: ConversationStatus,
  /** `keepalive`: que la petición termine aunque se cierre o se cambie la página. */
  opts: { keepalive?: boolean } = {},
): Promise<ConversationDto> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/status`, {
    method: "PATCH",
    ...(opts.keepalive ? { keepalive: true } : {}),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
  if (!res.ok) throw new Error("No se pudo cambiar el estado");
  return res.json();
}

/**
 * Las conversaciones anteriores del mismo cliente. Sin `full`, solo el resumen
 * (cuántas y de cuándo); con `full`, también sus mensajes.
 */
export async function fetchEarlierConversations(conversationId: string, full: boolean): Promise<EarlierConversation[]> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/earlier${full ? "?full=1" : ""}`);
  if (!res.ok) throw new Error("No se pudieron cargar las conversaciones anteriores");
  return res.json();
}

/** El próximo seguimiento automático del chat: qué toque es, cuándo sale y qué va a decir. null si no hay. */
export async function fetchFollowUpPreview(conversationId: string): Promise<FollowUpPreview | null> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/follow-up`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar el seguimiento"));
  // Sin seguimiento, la API responde vacío.
  const body = await res.text();
  return body ? (JSON.parse(body) as FollowUpPreview | null) : null;
}

/** Un borrador de lo que redactaría la IA ahora para el próximo seguimiento. No se envía. */
export async function draftFollowUp(conversationId: string): Promise<{ text: string }> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/follow-up/draft`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo redactar el borrador"));
  return res.json();
}

/** Activa el seguimiento en el chat, aunque lo lleve una persona, hasta que se cancele. */
export async function activateFollowUp(conversationId: string): Promise<{ followUpDueAt: string | null }> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/follow-up`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo activar el seguimiento"));
  return res.json();
}

/** Cancela el seguimiento automático programado en el chat (hasta que el cliente vuelva a escribir). */
export async function cancelFollowUp(conversationId: string): Promise<ConversationDto> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/follow-up`, { method: "DELETE" });
  if (!res.ok) throw new Error("No se pudo cancelar el seguimiento");
  return res.json();
}

export async function setAiMode(
  conversationId: string,
  mode: AiMode,
): Promise<ConversationDto> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/ai-mode`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });
  if (!res.ok) throw new Error("No se pudo cambiar el modo IA");
  return res.json();
}

/** El borrador de respuesta que dejó un asistente de IA en el chat, o null. */
export async function fetchReplyDraft(conversationId: string): Promise<ReplyDraftDto | null> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/draft`);
  if (!res.ok) throw new Error("No se pudo cargar el borrador");
  return ((await res.json()) as { draft: ReplyDraftDto | null }).draft;
}

/** El borrador se usó o se descartó: deja de mostrarse. */
export async function discardReplyDraft(conversationId: string): Promise<void> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/draft`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo quitar el borrador"));
}

export async function fetchNotes(conversationId: string): Promise<NoteDto[]> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/notes`);
  if (!res.ok) throw new Error("No se pudieron cargar las notas");
  return res.json();
}

export async function addNote(
  conversationId: string,
  body: string,
): Promise<NoteDto> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body }),
  });
  if (!res.ok) throw new Error("No se pudo agregar la nota");
  return res.json();
}

export async function fetchAgents(): Promise<AgentDto[]> {
  const res = await bffFetch("/api/bff/agents");
  if (!res.ok) throw new Error("No se pudieron cargar los agentes");
  return res.json();
}

// ── Sesiones / dispositivos ──────────────────────────────────
export async function fetchSessions(): Promise<SessionDto[]> {
  const res = await bffFetch("/api/bff/auth/sessions");
  if (!res.ok) throw new Error("No se pudieron cargar las sesiones");
  return res.json();
}

export async function revokeSession(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/auth/sessions/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error("No se pudo cerrar la sesión");
}

// ── Configuración del agente IA ──────────────────────────────
// ── Conexión de WhatsApp ─────────────────────────────────────
/** Alias, embudo de entrada y agente de IA de un número. Devuelve la lista actualizada. */
export async function updateWhatsappChannel(id: string, input: UpdateChannelInput): Promise<WhatsappChannel[]> {
  const res = await bffFetch(`/api/bff/whatsapp/connection/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await bffError(res, "No se pudo guardar el número"));
  const data = (await res.json()) as { channels: WhatsappChannel[] };
  return data.channels ?? [];
}

export async function fetchWhatsappChannels(): Promise<WhatsappChannel[]> {
  const res = await bffFetch("/api/bff/whatsapp/connection");
  if (!res.ok) throw new Error("No se pudo obtener el estado de WhatsApp");
  const data = (await res.json()) as { channels: WhatsappChannel[] };
  return data.channels ?? [];
}

export async function connectWhatsapp(
  input: ConnectWhatsappInput,
): Promise<WhatsappChannel[]> {
  const res = await bffFetch("/api/bff/whatsapp/connection", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo conectar WhatsApp");
  }
  const data = (await res.json()) as { channels: WhatsappChannel[] };
  return data.channels ?? [];
}

/**
 * Pase para conectar WhatsApp desde el conector en dominio fijo. En una
 * instalación de una sola empresa devuelve `connectUrl: null`: el SDK de Meta
 * carga en la propia página, como siempre.
 */
export async function requestWhatsappConnectTicket(
  /** Lo elegido en el panel: el número del celular (coexistencia) o uno nuevo (API). */
  mode: "coexistence" | "api" = "coexistence",
): Promise<ConnectTicketResult> {
  const res = await bffFetch("/api/bff/whatsapp/connect/ticket", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo iniciar la conexión");
  }
  return (await res.json()) as ConnectTicketResult;
}

/** Cuántos chats esperan a una persona: la IA los pasó y nadie del equipo respondió. */
export async function fetchHandoffCount(): Promise<{ count: number }> {
  const res = await bffFetch("/api/bff/conversations/handoff-count");
  if (!res.ok) throw new Error("No se pudo contar los chats que esperan a una persona");
  return res.json();
}

export async function fetchUnreadCount(): Promise<UnreadCount> {
  const res = await bffFetch("/api/bff/conversations/unread-count");
  if (!res.ok) throw new Error("No se pudo contar lo pendiente");
  return res.json();
}

export async function disconnectWhatsapp(
  phoneNumberId: string,
): Promise<WhatsappChannel[]> {
  const res = await bffFetch("/api/bff/whatsapp/connection/disconnect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phoneNumberId }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo desconectar"));
  const data = (await res.json()) as { channels: WhatsappChannel[] };
  return data.channels ?? [];
}

/** Borra un número ya desconectado. */
export async function removeWhatsappChannel(id: string): Promise<WhatsappChannel[]> {
  const res = await bffFetch(`/api/bff/whatsapp/connection/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo eliminar el número"));
  const data = (await res.json()) as { channels: WhatsappChannel[] };
  return data.channels ?? [];
}

/** Pasa el número del .env al CRM, donde se puede configurar y quitar. */
export async function importEnvWhatsapp(): Promise<WhatsappChannel[]> {
  const res = await bffFetch("/api/bff/whatsapp/connection/import-env", { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo pasar el número al CRM"));
  const data = (await res.json()) as { channels: WhatsappChannel[] };
  return data.channels ?? [];
}

// ── Bots (agentes IA) ────────────────────────────────────────
export async function fetchBots(): Promise<BotsResponse> {
  const res = await bffFetch("/api/bff/bots");
  if (!res.ok) throw new Error("No se pudieron cargar los bots");
  return res.json();
}

export async function createBot(input: CreateBotInput): Promise<BotDto> {
  const res = await bffFetch("/api/bff/bots", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo crear el agente"));
  return res.json();
}

export async function updateBot(
  id: string,
  input: UpdateBotInput,
): Promise<BotDto> {
  const res = await bffFetch(`/api/bff/bots/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar el agente"));
  return res.json();
}

export async function deleteBot(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/bots/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo eliminar el bot");
  }
}

// Playground: probar el agente IA sin enviar nada por WhatsApp.
export async function testAgent(
  input: PlaygroundRequest,
): Promise<PlaygroundReply> {
  const res = await bffFetch("/api/bff/bots/playground", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo probar el agente"));
  return res.json();
}

// Aplica o descarta las acciones que la IA dejó pendientes en un run.
export async function resolveAiActions(
  conversationId: string,
  runId: string,
  approve: boolean,
): Promise<ResolveActionsResult> {
  const res = await bffFetch(
    `/api/bff/conversations/${conversationId}/ai/runs/${runId}/actions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approve }),
    },
  );
  if (!res.ok) {
    throw new Error(await errorMessage(res, "No se pudieron aplicar las acciones"));
  }
  return res.json();
}

/** Comprueba contra Meta que el token de un canal sigue valiendo. */
export async function testWhatsappChannel(
  phoneNumberId: string,
): Promise<ChannelTestResult> {
  const res = await bffFetch("/api/bff/whatsapp/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phoneNumberId }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo probar el canal"));
  return res.json();
}

/**
 * Qué cuentas de WhatsApp aceptaron ya la API de mensajes de marketing de Meta.
 * `fresh` lo pregunta a Meta en el momento, sin la respuesta guardada.
 */
export async function fetchMarketingApi(fresh = false): Promise<MarketingApiStatus> {
  const res = await bffFetch(`/api/bff/whatsapp/marketing-api${fresh ? "?fresh=1" : ""}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo consultar a Meta"));
  return res.json();
}

// ── Claves de API (integraciones entrantes) ──────────────────
export async function fetchApiKeys(): Promise<ApiKeyDto[]> {
  const res = await bffFetch("/api/bff/api-keys");
  if (!res.ok) throw new Error("No se pudieron cargar las claves de API");
  return res.json();
}

// Única llamada que devuelve el secreto completo: hay que mostrarlo al vuelo.
export async function createApiKey(
  input: CreateApiKeyInput,
): Promise<CreatedApiKey> {
  const res = await bffFetch("/api/bff/api-keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo crear la clave"));
  return res.json();
}

export async function updateApiKey(
  id: string,
  input: UpdateApiKeyInput,
): Promise<ApiKeyDto> {
  const res = await bffFetch(`/api/bff/api-keys/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar la clave"));
  return res.json();
}

export async function revokeApiKey(id: string): Promise<ApiKeyDto> {
  const res = await bffFetch(`/api/bff/api-keys/${id}/revoke`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo revocar la clave"));
  return res.json();
}

/** Lo último que hizo una clave por el servidor MCP y sus cifras de la semana. */
export async function fetchApiKeyActivity(id: string): Promise<ApiKeyActivity> {
  const res = await bffFetch(`/api/bff/api-keys/${id}/activity`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar la actividad"));
  return res.json();
}

export async function deleteApiKey(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/api-keys/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo eliminar la clave"));
}

// ── Webhooks salientes (el CRM avisa a otros sistemas) ───────
export async function fetchWebhooksOut(): Promise<WebhookSubscriptionDto[]> {
  const res = await bffFetch("/api/bff/webhooks-out");
  if (!res.ok) throw new Error("No se pudieron cargar los webhooks");
  return res.json();
}

export async function createWebhookOut(
  input: CreateWebhookInput,
): Promise<CreatedWebhook> {
  const res = await bffFetch("/api/bff/webhooks-out", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo crear el webhook"));
  return res.json();
}

export async function updateWebhookOut(
  id: string,
  input: UpdateWebhookInput,
): Promise<WebhookSubscriptionDto> {
  const res = await bffFetch(`/api/bff/webhooks-out/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar"));
  return res.json();
}

export async function deleteWebhookOut(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/webhooks-out/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo eliminar"));
}

export async function testWebhookOut(id: string): Promise<WebhookTestResult> {
  const res = await bffFetch(`/api/bff/webhooks-out/${id}/test`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo probar"));
  return res.json();
}

// ── Llamadas telefónicas ─────────────────────────────────────
export async function fetchCallsConfig(): Promise<CallsConfig> {
  const res = await bffFetch("/api/bff/calls/config");
  if (!res.ok) throw new Error("No se pudo saber si hay llamadas configuradas");
  return res.json();
}

export async function fetchCallToken(): Promise<CallToken> {
  const res = await bffFetch("/api/bff/calls/token", { method: "POST" });
  if (!res.ok) throw new Error(await bffError(res, "No se pudo iniciar el teléfono"));
  return res.json();
}

export async function fetchCalls(filter: { conversationId?: string; contactId?: string }): Promise<CallDto[]> {
  const sp = new URLSearchParams();
  if (filter.conversationId) sp.set("conversationId", filter.conversationId);
  if (filter.contactId) sp.set("contactId", filter.contactId);
  const res = await bffFetch(`/api/bff/calls?${sp.toString()}`);
  if (!res.ok) throw new Error("No se pudieron cargar las llamadas");
  return res.json();
}

export async function logManualCall(input: CreateManualCallInput): Promise<CallDto> {
  const res = await bffFetch("/api/bff/calls", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await bffError(res, "No se pudo registrar la llamada"));
  return res.json();
}

export async function updateCall(idOrSid: string, input: UpdateCallInput): Promise<CallDto> {
  const res = await bffFetch(`/api/bff/calls/${encodeURIComponent(idOrSid)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await bffError(res, "No se pudo guardar la llamada"));
  return res.json();
}

export async function provisionTwilio(): Promise<TwilioProvisionResult> {
  const res = await bffFetch("/api/bff/calls/provision", { method: "POST" });
  if (!res.ok) throw new Error(await bffError(res, "No se pudo activar Twilio"));
  return res.json();
}

// ── Integraciones (credenciales que consume el CRM) ──────────
export async function fetchIntegrationSettings(): Promise<IntegrationSettingsDto> {
  const res = await bffFetch("/api/bff/integrations");
  if (!res.ok) throw new Error("No se pudieron cargar las integraciones");
  return res.json();
}

export async function updateIntegrationSettings(
  input: UpdateIntegrationSettingsInput,
): Promise<IntegrationSettingsDto> {
  const res = await bffFetch("/api/bff/integrations", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(await errorMessage(res, "No se pudieron guardar las integraciones"));
  }
  return res.json();
}

export async function testIntegration(): Promise<IntegrationTestResult> {
  const res = await bffFetch("/api/bff/integrations/test", { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo probar"));
  return res.json();
}

// ── Medios del inbox (imágenes y documentos) ─────────────────
export interface UploadedMedia {
  mediaUrl: string; // referencia interna, es lo que se manda en sendMessage
  previewUrl: string;
  kind: "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT";
  mimeType: string;
  size: number;
  fileName: string;
}

/**
 * La subida de archivos (/api/bff/media) no pasa por el middleware, que es
 * quien renueva la sesión (ver middleware.ts): se renueva antes con una
 * llamada que sí pasa. Sin sesión, bffFetch manda a entrar y esto no vuelve.
 */
async function renewSessionForUpload(): Promise<void> {
  const res = await bffFetch("/api/bff/session");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo subir el archivo"));
}

export async function uploadMedia(file: File): Promise<UploadedMedia> {
  await renewSessionForUpload();
  const form = new FormData();
  form.append("file", file);
  // Sin Content-Type a mano: el navegador pone el boundary del multipart.
  const res = await bffFetch("/api/bff/media", { method: "POST", body: form });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo subir el archivo"));
  return res.json();
}

/**
 * Como uploadMedia, pero avisando de cuánto lleva (la bandeja enseña «Subiendo…
 * 45 %») y con la posibilidad de cancelarla. Cancelar termina con un error de
 * nombre «AbortError», que no es para enseñarlo.
 */
export async function uploadMediaWithProgress(
  file: File,
  opts: { onProgress?: (p: UploadProgress) => void; signal?: AbortSignal } = {},
): Promise<UploadedMedia> {
  await renewSessionForUpload();
  const form = new FormData();
  form.append("file", file);
  const res = await uploadWithProgress("/api/bff/media", form, opts);
  let body: unknown = null;
  try {
    body = JSON.parse(res.text);
  } catch {
    /* sin cuerpo JSON */
  }
  if (sessionExpired(res.status, body as { code?: string } | null)) return new Promise<UploadedMedia>(() => {});
  if (res.status < 200 || res.status >= 300) {
    throw new Error(await errorMessage(new Response(res.text, { status: res.status }), "No se pudo subir el archivo"));
  }
  return body as UploadedMedia;
}

/** URL para pintar un medio en el CRM a partir de su referencia interna. */
export function mediaSrc(mediaUrl: string | null): string | null {
  if (!mediaUrl) return null;
  if (mediaUrl.startsWith("storage://")) {
    // Sin el nombre del archivo, que va pegado a la referencia («#nombre=…»).
    return `/api/bff/media/${stripMediaName(mediaUrl).slice("storage://".length)}`;
  }
  // URL externa (o un medio antiguo previo al almacenamiento propio).
  return mediaUrl.startsWith("http") ? stripMediaName(mediaUrl) : null;
}

// ── Flujos (constructor visual) ──────────────────────────────
export async function fetchFlows(): Promise<FlowsResponse> {
  const res = await bffFetch("/api/bff/flows");
  if (!res.ok) throw new Error("No se pudieron cargar los flujos");
  return res.json();
}

export async function fetchFlow(id: string): Promise<FlowDto> {
  const res = await bffFetch(`/api/bff/flows/${id}`);
  if (!res.ok) throw new Error("No se pudo cargar el flujo");
  return res.json();
}

/** Registro del flujo: sus últimos arranques y cómo terminaron. */
/** Los anuncios de Meta que trajeron chats (últimos 6 meses), del más reciente al más antiguo. */
export async function fetchFlowAds(): Promise<FlowAdRef[]> {
  const res = await bffFetch("/api/bff/flows/ads");
  if (!res.ok) throw new Error("No se pudieron cargar los anuncios");
  return res.json();
}

export async function fetchFlowRuns(id: string): Promise<FlowRunDto[]> {
  const res = await bffFetch(`/api/bff/flows/${id}/runs`);
  if (!res.ok) throw new Error("No se pudo cargar el registro del flujo");
  return res.json();
}

export async function createFlow(input: CreateFlowInput): Promise<FlowDto> {
  const res = await bffFetch("/api/bff/flows", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo crear el flujo");
  }
  return res.json();
}

export async function updateFlow(
  id: string,
  input: UpdateFlowInput,
): Promise<FlowDto> {
  const res = await bffFetch(`/api/bff/flows/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo guardar el flujo");
  }
  return res.json();
}

export async function deleteFlow(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/flows/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error("No se pudo eliminar el flujo");
}

// Asistente IA del constructor: propone un grafo, no lo guarda.
export async function askFlowAssistant(
  input: FlowAssistantRequest,
): Promise<FlowAssistantReply> {
  const res = await bffFetch("/api/bff/flows/assistant", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(await errorMessage(res, "El asistente no pudo responder"));
  }
  return res.json();
}

// Asistente de redacción: propone instrucciones o mensajes para un agente.
/** Una nota de voz de quien arma el agente, en texto. */
export async function transcribeAssistantAudio(audio: Blob, fileName: string): Promise<string> {
  const form = new FormData();
  form.append("file", audio, fileName);
  const res = await bffFetch("/api/bff/bots/transcribe", { method: "POST", body: form });
  if (!res.ok) throw new Error(await errorMessage(res, "No pudimos pasar el audio a texto. Inténtalo de nuevo."));
  return ((await res.json()) as AssistantTranscript).text;
}

export async function askPromptAssistant(
  input: PromptAssistantRequest,
): Promise<PromptAssistantReply> {
  const res = await bffFetch("/api/bff/bots/prompt-assistant", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(await errorMessage(res, "El asistente no pudo responder"));
  }
  return res.json();
}

// ── Ajustes de IA (proveedor + API key) ──────────────────────
export async function fetchAiSettings(): Promise<AiSettingsDto> {
  const res = await bffFetch("/api/bff/ai-settings");
  if (!res.ok) throw new Error("No se pudieron cargar los ajustes de IA");
  return res.json();
}

export async function updateAiSettings(
  input: UpdateAiSettingsInput,
): Promise<AiSettingsDto> {
  const res = await bffFetch("/api/bff/ai-settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(await errorMessage(res, "No se pudieron guardar los ajustes"));
  }
  return res.json();
}

export async function testAiConnection(): Promise<AiConnectionTest> {
  const res = await bffFetch("/api/bff/ai-settings/test", { method: "POST" });
  if (!res.ok) {
    throw new Error(await errorMessage(res, "No se pudo probar la conexión"));
  }
  return res.json();
}

/** Quién cambió qué en los ajustes de IA (claves, modalidad, pruebas), lo último primero. */
export async function fetchAiSettingEvents(): Promise<AiSettingEventDto[]> {
  const res = await bffFetch("/api/bff/ai-settings/events");
  if (!res.ok) throw new Error("No se pudo cargar el historial de la IA");
  return res.json();
}

// ── Plantillas ───────────────────────────────────────────────
export async function fetchTemplates(): Promise<TemplateDto[]> {
  const res = await bffFetch("/api/bff/templates");
  if (!res.ok) throw new Error("No se pudieron cargar las plantillas");
  return res.json();
}

export async function createTemplate(
  input: CreateTemplateInput,
): Promise<TemplateDto> {
  const res = await bffFetch("/api/bff/templates", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo crear la plantilla");
  }
  return res.json();
}

export async function updateTemplate(
  id: string,
  input: UpdateTemplateInput,
): Promise<TemplateDto> {
  const res = await bffFetch(`/api/bff/templates/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("No se pudo guardar la plantilla");
  return res.json();
}

/** Trae del panel de Meta las plantillas ya creadas y sus estados. */
/** El archivo del encabezado que sale si el envío no elige otro. No cambia nada en Meta. */
/** Manda a Meta un borrador de plantilla (uno que se guardó sin enviar). */
export async function submitTemplate(id: string): Promise<TemplateDto> {
  const res = await bffFetch(`/api/bff/templates/${id}/submit`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo mandar a Meta"));
  return res.json();
}

export async function setTemplateHeaderMedia(id: string, mediaUrl: string): Promise<TemplateDto> {
  const res = await bffFetch(`/api/bff/templates/${id}/header-media`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mediaUrl }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar el archivo"));
  return res.json();
}

/** La plantilla con el archivo de su encabezado, traído de Meta si Driony no lo tenía. */
export async function recoverTemplateHeaderMedia(id: string): Promise<TemplateDto> {
  const res = await bffFetch(`/api/bff/templates/${id}/header-media/recover`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo traer el archivo de Meta"));
  return res.json();
}

export async function syncTemplates(): Promise<SyncTemplatesResult> {
  const res = await bffFetch("/api/bff/templates/sync", { method: "POST" });
  if (!res.ok) {
    throw new Error(await errorMessage(res, "No se pudo sincronizar con Meta"));
  }
  return res.json();
}

// ── Respuestas rápidas del agente ────────────────────────────
// ── Métodos de pago ──
export async function fetchPaymentMethods(): Promise<PaymentMethodDto[]> {
  const res = await bffFetch("/api/bff/payment-methods");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar los métodos de pago"));
  return res.json();
}

export async function createPaymentMethod(input: CreatePaymentMethodInput): Promise<PaymentMethodDto> {
  const res = await bffFetch("/api/bff/payment-methods", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo crear el método de pago"));
  return res.json();
}

export async function updatePaymentMethod(id: string, input: UpdatePaymentMethodInput): Promise<PaymentMethodDto> {
  const res = await bffFetch(`/api/bff/payment-methods/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar el método de pago"));
  return res.json();
}

export async function deletePaymentMethod(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/payment-methods/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo eliminar el método de pago"));
}

export async function reorderPaymentMethods(ids: string[]): Promise<PaymentMethodDto[]> {
  const res = await bffFetch("/api/bff/payment-methods/reorder", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cambiar el orden"));
  return res.json();
}

export async function fetchQuickReplies(): Promise<QuickReplyDto[]> {
  const res = await bffFetch("/api/bff/quick-replies");
  if (!res.ok) throw new Error("No se pudieron cargar las respuestas rápidas");
  return res.json();
}

export async function createQuickReply(
  input: CreateQuickReplyInput,
): Promise<QuickReplyDto> {
  const res = await bffFetch("/api/bff/quick-replies", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo crear"));
  return res.json();
}

export async function updateQuickReply(
  id: string,
  input: UpdateQuickReplyInput,
): Promise<QuickReplyDto> {
  const res = await bffFetch(`/api/bff/quick-replies/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar"));
  return res.json();
}

export async function deleteQuickReply(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/quick-replies/${id}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo eliminar"));
}

// ── Formularios de Meta (Lead Ads) ───────────────────────────
export async function fetchMetaPages(): Promise<MetaPageDto[]> {
  const res = await bffFetch("/api/bff/meta/pages");
  if (!res.ok) throw new Error("No se pudieron cargar las páginas");
  return res.json();
}

/** Paso 1: qué páginas administra el usuario que acaba de entrar con Facebook. */
export async function fetchAvailableMetaPages(
  input: { accessToken?: string; code?: string },
): Promise<MetaPagesAvailableResult> {
  const res = await bffFetch("/api/bff/meta/pages/available", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(await errorMessage(res, "No se pudo leer tus páginas"));
  }
  return res.json();
}

/** Entre el 1 y el 2: los formularios de las páginas elegidas, para marcar cuáles entran. */
export async function fetchMetaSessionForms(
  input: import("@crm/shared").MetaSessionFormsInput,
): Promise<import("@crm/shared").MetaSessionFormsResult> {
  const res = await bffFetch("/api/bff/meta/pages/available/forms", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron leer los formularios"));
  return res.json();
}

/** Paso 2: conectar y suscribir las elegidas. */
export async function connectMetaPages(
  input: ConnectMetaPagesInput,
): Promise<MetaPageDto[]> {
  const res = await bffFetch("/api/bff/meta/pages/connect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(await errorMessage(res, "No se pudieron conectar las páginas"));
  }
  return res.json();
}

export async function updateMetaPage(
  id: string,
  input: UpdateMetaPageInput,
): Promise<MetaPageDto[]> {
  const res = await bffFetch(`/api/bff/meta/pages/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar"));
  return res.json();
}

/** Formularios de una página con su regla: si se importan y a qué etapa van. */
export async function fetchMetaPageForms(id: string): Promise<MetaLeadFormsResult> {
  const res = await bffFetch(`/api/bff/meta/pages/${id}/forms`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar los formularios"));
  return res.json();
}

export async function fetchMetaFormQuestions(
  pageId: string,
  formId: string,
): Promise<import("@crm/shared").MetaFormQuestionsResult> {
  const res = await bffFetch(`/api/bff/meta/pages/${pageId}/forms/${encodeURIComponent(formId)}/questions`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar las preguntas"));
  return res.json();
}

/** Trae los leads anteriores de un formulario (los que Meta aún guarda, 90 días). */
export async function importMetaFormLeads(
  pageId: string,
  formId: string,
): Promise<import("@crm/shared").ImportMetaFormLeadsResult> {
  const res = await bffFetch(`/api/bff/meta/pages/${pageId}/forms/${encodeURIComponent(formId)}/import`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron importar los leads"));
  return res.json();
}

export async function resubscribeMetaPage(id: string): Promise<MetaPageDto[]> {
  const res = await bffFetch(`/api/bff/meta/pages/${id}/resubscribe`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo suscribir"));
  return res.json();
}

export async function disconnectMetaPage(id: string): Promise<MetaPageDto[]> {
  const res = await bffFetch(`/api/bff/meta/pages/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo desconectar"));
  return res.json();
}

export async function fetchMetaLeads(
  filter?: MetaLeadStatusValue | { status?: MetaLeadStatusValue; pageId?: string; formId?: string },
): Promise<MetaLeadDto[]> {
  const f = typeof filter === "string" ? { status: filter } : (filter ?? {});
  const qs = new URLSearchParams();
  if (f.status) qs.set("status", f.status);
  if (f.pageId) qs.set("pageId", f.pageId);
  if (f.formId) qs.set("formId", f.formId);
  const query = qs.toString();
  const res = await bffFetch(`/api/bff/meta/leads${query ? `?${query}` : ""}`);
  if (!res.ok) throw new Error("No se pudieron cargar los leads");
  return res.json();
}

/** Vuelve a pasar un lead con la configuración actual de su formulario. */
export async function reprocessMetaLead(id: string): Promise<MetaLeadDto> {
  const res = await bffFetch(`/api/bff/meta/leads/${id}/reprocess`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo reprocesar el lead"));
  return res.json();
}

export async function convertMetaLead(
  id: string,
  phone: string,
): Promise<{ contactId: string }> {
  const res = await bffFetch(`/api/bff/meta/leads/${id}/convert`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo convertir"));
  return res.json();
}

export async function discardMetaLead(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/meta/leads/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo descartar"));
}

// ── Envíos especiales desde el chat ──────────────────────────
/** Mensaje con botones (sin plantilla; solo dentro de las 24h). */
export async function sendInteractive(
  input: SendInteractiveInput,
): Promise<MessageDto> {
  const res = await bffFetch("/api/bff/messages/interactive", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(await errorMessage(res, "No se pudo enviar el mensaje"));
  }
  return res.json();
}

/** Plantilla aprobada: también funciona fuera de la ventana de 24h. */
export async function sendTemplateMessage(
  input: SendTemplateMessageInput,
): Promise<MessageDto> {
  const res = await bffFetch("/api/bff/messages/template", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(await errorMessage(res, "No se pudo enviar la plantilla"));
  }
  return res.json();
}

export async function deleteTemplate(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/templates/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo eliminar la plantilla");
  }
}

// ── Difusiones ───────────────────────────────────────────────
export async function fetchCampaigns(): Promise<CampaignDto[]> {
  const res = await bffFetch("/api/bff/campaigns");
  if (!res.ok) throw new Error("No se pudieron cargar las difusiones");
  return res.json();
}

export async function fetchCampaignMeta(): Promise<CampaignMeta> {
  const res = await bffFetch("/api/bff/campaigns/meta");
  if (!res.ok) throw new Error("No se pudieron cargar los datos de la difusión");
  return res.json();
}

export async function fetchAudiencePreview(
  tagIds: string[],
): Promise<AudiencePreview> {
  const res = await bffFetch(
    `/api/bff/campaigns/audience?tagIds=${encodeURIComponent(tagIds.join(","))}`,
  );
  if (!res.ok) throw new Error("No se pudo calcular la audiencia");
  return res.json();
}

export async function createCampaign(
  input: CreateCampaignInput,
): Promise<CampaignDto> {
  const res = await bffFetch("/api/bff/campaigns", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo crear la difusión");
  }
  return res.json();
}

export async function updateCampaign(
  id: string,
  input: UpdateCampaignInput,
): Promise<CampaignDto> {
  const res = await bffFetch(`/api/bff/campaigns/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("No se pudo guardar la campaña");
  return res.json();
}

/** Recuento de la audiencia con todos sus filtros. */
export async function fetchAudienceCount(audience: import("@crm/shared").CampaignAudience): Promise<import("@crm/shared").AudienceCount> {
  const res = await bffFetch("/api/bff/campaigns/audience-count", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(audience),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo calcular la audiencia"));
  return res.json();
}

/** La plantilla a un número cualquiera (el tuyo), antes de lanzar. */
export async function sendCampaignTest(input: import("@crm/shared").CampaignTestInput): Promise<void> {
  const res = await bffFetch("/api/bff/campaigns/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo enviar la prueba"));
}

export async function fetchCampaignRecipients(id: string): Promise<import("@crm/shared").CampaignRecipient[]> {
  const res = await bffFetch(`/api/bff/campaigns/${id}/recipients`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar los destinatarios"));
  return res.json();
}

export async function retryFailedCampaign(id: string): Promise<{ queued: number }> {
  const res = await bffFetch(`/api/bff/campaigns/${id}/retry-failed`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo reintentar"));
  return res.json();
}

export async function tagCampaignResponders(id: string, tag: string): Promise<{ tagged: number }> {
  const res = await bffFetch(`/api/bff/campaigns/${id}/tag-responders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tag }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo etiquetar"));
  return res.json();
}

export async function duplicateCampaign(id: string): Promise<CampaignDto> {
  const res = await bffFetch(`/api/bff/campaigns/${id}/duplicate`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo duplicar"));
  return res.json();
}

export async function launchCampaign(id: string): Promise<CampaignDto> {
  const res = await bffFetch(`/api/bff/campaigns/${id}/launch`, { method: "POST" });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo lanzar la campaña");
  }
  return res.json();
}

export async function cancelCampaign(id: string): Promise<CampaignDto> {
  const res = await bffFetch(`/api/bff/campaigns/${id}/cancel`, { method: "POST" });
  if (!res.ok) throw new Error("No se pudo cancelar la campaña");
  return res.json();
}

export async function deleteCampaign(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/campaigns/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo eliminar la campaña");
  }
}

// ── Base de conocimiento (RAG) ───────────────────────────────
export async function fetchKnowledge(): Promise<KnowledgeDocDto[]> {
  const res = await bffFetch("/api/bff/knowledge");
  if (!res.ok) throw new Error("No se pudo cargar la base de conocimiento");
  return res.json();
}

export async function ingestKnowledge(
  input: IngestKnowledgeInput,
): Promise<KnowledgeDocDto> {
  const res = await bffFetch("/api/bff/knowledge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo guardar el documento");
  }
  return res.json();
}

export async function deleteKnowledge(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/knowledge/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error("No se pudo eliminar el documento");
}

export async function searchKnowledge(q: string): Promise<KnowledgeHit[]> {
  const res = await bffFetch(`/api/bff/knowledge/search?q=${encodeURIComponent(q)}`);
  if (!res.ok) throw new Error("La búsqueda falló");
  return res.json();
}

// ── IA (copilot) ─────────────────────────────────────────────
export async function suggestReply(
  conversationId: string,
): Promise<AiSuggestion> {
  const res = await bffFetch(
    `/api/bff/conversations/${conversationId}/ai/suggest`,
    { method: "POST" },
  );
  if (!res.ok) throw new Error("La IA no pudo generar una sugerencia");
  return res.json();
}

/** «¿Por qué respondió esto?»: lo que hizo la IA para escribir una respuesta real. */
export async function fetchAiRunTrace(conversationId: string, runId: string): Promise<AiRunTrace> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/ai/runs/${encodeURIComponent(runId)}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar lo que hizo la IA"));
  return res.json();
}

export async function fetchMessages(
  conversationId: string,
): Promise<MessageDto[]> {
  const res = await bffFetch(`/api/bff/conversations/${conversationId}/messages`);
  if (!res.ok) throw new Error("No se pudieron cargar los mensajes");
  return res.json();
}

export async function sendMessage(input: SendMessageInput): Promise<MessageDto> {
  const res = await bffFetch("/api/bff/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as
      | { message?: string | string[] }
      | null;
    const msg = Array.isArray(body?.message)
      ? body?.message.join(", ")
      : body?.message;
    throw new Error(msg ?? "No se pudo enviar el mensaje");
  }
  return res.json();
}

export async function reactToMessage(
  messageId: string,
  emoji: string,
): Promise<MessageDto> {
  const res = await bffFetch("/api/bff/messages/react", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messageId, emoji }),
  });
  if (!res.ok) throw new Error("No se pudo reaccionar");
  return res.json();
}

// ── Fuentes y vendedores ─────────────────────────────────────
export async function fetchSources(): Promise<SourceDto[]> {
  const res = await bffFetch("/api/bff/sources");
  if (!res.ok) throw new Error("No se pudieron cargar las fuentes");
  return res.json();
}

export async function createSource(input: CreateSourceInput): Promise<SourceDto> {
  const res = await bffFetch("/api/bff/sources", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo crear la fuente");
  }
  return res.json();
}

export async function updateSource(
  id: string,
  input: UpdateSourceInput,
): Promise<SourceDto> {
  const res = await bffFetch(`/api/bff/sources/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("No se pudo guardar la fuente");
  return res.json();
}

export async function deleteSource(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/sources/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error("No se pudo eliminar la fuente");
}

export async function fetchSellers(): Promise<SellersResponse> {
  const res = await bffFetch("/api/bff/sellers");
  if (!res.ok) throw new Error("No se pudieron cargar los vendedores");
  return res.json();
}

export async function assignSellerSources(
  sellerId: string,
  sourceIds: string[],
): Promise<void> {
  const res = await bffFetch(`/api/bff/sellers/${sellerId}/sources`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sourceIds }),
  });
  if (!res.ok) throw new Error("No se pudo asignar");
}

// ── Etiquetas ────────────────────────────────────────────────
export async function fetchTags(): Promise<TagDto[]> {
  const res = await bffFetch("/api/bff/tags");
  if (!res.ok) throw new Error("No se pudieron cargar las etiquetas");
  return res.json();
}

export async function createTag(input: CreateTagInput): Promise<TagDto> {
  const res = await bffFetch("/api/bff/tags", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo crear la etiqueta"));
  return res.json();
}

export async function updateTag(
  id: string,
  input: UpdateTagInput,
): Promise<TagDto> {
  const res = await bffFetch(`/api/bff/tags/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar la etiqueta"));
  return res.json();
}

export async function deleteTag(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/tags/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error("No se pudo eliminar la etiqueta");
}

// ── Gestión de usuarios del equipo (admin) ───────────────────
export async function createUser(input: CreateUserInput): Promise<SellerDto> {
  const res = await bffFetch("/api/bff/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo crear el usuario"));
  return res.json();
}

export async function updateUser(
  id: string,
  input: UpdateUserInput,
): Promise<SellerDto> {
  const res = await bffFetch(`/api/bff/users/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo actualizar el usuario"));
  return res.json();
}

/** Enlace de 24 h para que alguien del equipo elija contraseña nueva (solo administradores). */
export async function createPasswordResetLink(userId: string): Promise<import("@crm/shared").PasswordResetLink> {
  const res = await bffFetch(`/api/bff/users/${encodeURIComponent(userId)}/password-reset-link`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo generar el enlace"));
  return res.json();
}

// ── Perfil / cuenta ──────────────────────────────────────────
export async function fetchMe(): Promise<PublicUser> {
  const res = await bffFetch("/api/bff/auth/me");
  if (!res.ok) throw new Error("No se pudo cargar tu perfil");
  return res.json();
}

export async function updateProfile(
  input: UpdateProfileInput,
): Promise<PublicUser> {
  const res = await bffFetch("/api/bff/auth/me", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar el perfil"));
  return res.json();
}

export async function changePassword(
  input: ChangePasswordInput,
): Promise<void> {
  const res = await bffFetch("/api/bff/auth/change-password", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok)
    throw new Error(await errorMessage(res, "No se pudo cambiar la contraseña"));
}

export async function revokeOtherSessions(): Promise<void> {
  const res = await bffFetch("/api/bff/auth/sessions", { method: "DELETE" });
  if (!res.ok) throw new Error("No se pudieron cerrar las otras sesiones");
}

export async function setContactSource(
  contactId: string,
  sourceId: string | null,
): Promise<void> {
  const res = await bffFetch("/api/bff/contacts/source", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contactId, sourceId }),
  });
  if (!res.ok) throw new Error("No se pudo cambiar la fuente");
}

// ── Contactos (directorio) ───────────────────────────────────
/** Cuánto se iría al eliminar estos contactos (chats, oportunidades, citas, correos). */
export async function previewContactDeletion(ids: string[]): Promise<import("@crm/shared").ContactDeleteImpact> {
  const res = await bffFetch("/api/bff/contacts/delete/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo revisar qué se eliminaría"));
  return res.json();
}

export async function deleteContacts(ids: string[]): Promise<import("@crm/shared").DeleteContactsResult> {
  const res = await bffFetch("/api/bff/contacts/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron eliminar los contactos"));
  return res.json();
}

export async function fetchContactDirectory(
  params: { search?: string; page?: number; pageSize?: number } = {},
): Promise<ContactDirectoryPage> {
  const sp = new URLSearchParams();
  if (params.search) sp.set("search", params.search);
  if (params.page && params.page > 1) sp.set("page", String(params.page));
  if (params.pageSize) sp.set("pageSize", String(params.pageSize));
  const qs = sp.toString();
  const res = await bffFetch(`/api/bff/contacts/directory${qs ? `?${qs}` : ""}`);
  if (!res.ok) throw new Error("No se pudieron cargar los contactos");
  return res.json();
}

/** Un tramo de la exportación de contactos (solo administradores). */
export async function fetchContactExportPage(
  params: { search?: string; after?: string | null },
  signal?: AbortSignal,
): Promise<import("@crm/shared").ContactExportPage> {
  const sp = new URLSearchParams();
  if (params.search) sp.set("search", params.search);
  if (params.after) sp.set("after", params.after);
  const qs = sp.toString();
  const res = await bffFetch(`/api/bff/contacts/export${qs ? `?${qs}` : ""}`, { signal });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron leer los contactos"));
  return res.json();
}

/** Copia de datos: cuánto hay de cada cosa (solo administradores). */
export async function fetchAccountExportSummary(): Promise<import("@crm/shared").AccountExportSummary> {
  const res = await bffFetch("/api/bff/export/summary");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo leer qué hay para copiar"));
  return res.json();
}

/** Copia de datos: un tramo de una de las listas (solo administradores). */
export async function fetchAccountExportPage<T>(
  kind: import("@crm/shared").AccountExportKind,
  after: string | null,
  signal?: AbortSignal,
): Promise<import("@crm/shared").AccountExportPage<T>> {
  const qs = after ? `?after=${encodeURIComponent(after)}` : "";
  const res = await bffFetch(`/api/bff/export/${kind}${qs}`, { signal });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo leer una parte de los datos"));
  return res.json();
}

/** Ficha de un contacto (lo mismo que una fila del directorio). */
export async function fetchContact(id: string): Promise<ContactListItem> {
  const res = await bffFetch(`/api/bff/contacts/${id}`);
  if (!res.ok) throw new Error("No se pudo cargar el contacto");
  return res.json();
}

/** Etiquetas del contacto como conjunto final (las nuevas se crean). */
export async function setContactTags(id: string, tags: string[]): Promise<ContactTagsDto> {
  const res = await bffFetch(`/api/bff/contacts/${id}/tags`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tags }),
  });
  if (!res.ok) throw new Error(await bffError(res, "No se pudieron guardar las etiquetas"));
  return res.json();
}

export async function updateContact(
  id: string,
  input: UpdateContactInput,
): Promise<void> {
  const res = await bffFetch(`/api/bff/contacts/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("No se pudo guardar el contacto");
}

export async function createContact(
  input: CreateContactInput,
): Promise<{ id: string }> {
  const res = await bffFetch("/api/bff/contacts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo crear el contacto");
  }
  return res.json();
}

// ── Campos personalizados ────────────────────────────────────
export async function fetchCustomFields(): Promise<CustomFieldDto[]> {
  const res = await bffFetch("/api/bff/custom-fields");
  if (!res.ok) throw new Error("No se pudieron cargar los campos");
  return res.json();
}

export async function createCustomField(
  input: CreateCustomFieldInput,
): Promise<CustomFieldDto> {
  const res = await bffFetch("/api/bff/custom-fields", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo crear el campo"));
  return res.json();
}

/** Datos que llegan en los contactos con una clave sin campo definido. */
/** Pasa un dato de los contactos al lead: crea el campo del lead y mueve lo que ya había. */
export async function moveFieldToLead(key: string): Promise<{ field: CustomFieldDto; moved: number; kept: number }> {
  const res = await bffFetch("/api/bff/custom-fields/move-to-lead", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo pasar el dato al lead"));
  return res.json();
}

export async function fetchUnmappedFields(): Promise<import("@crm/shared").UnmappedField[]> {
  const res = await bffFetch("/api/bff/custom-fields/unmapped");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar los datos sin campo"));
  return res.json();
}

/** Importa contactos desde un archivo ya leído y validado en el navegador. */
export async function importContacts(input: import("@crm/shared").ImportContactsInput): Promise<import("@crm/shared").ImportContactsResult> {
  const res = await bffFetch("/api/bff/contacts/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo importar"));
  return res.json();
}

export async function updateCustomField(
  id: string,
  input: UpdateCustomFieldInput,
): Promise<CustomFieldDto> {
  const res = await bffFetch(`/api/bff/custom-fields/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar el campo"));
  return res.json();
}

export async function deleteCustomField(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/custom-fields/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error("No se pudo eliminar el campo");
}

// ── Campos personalizados del catálogo ───────────────────────
export async function fetchProductFields(): Promise<ProductFieldDto[]> {
  const res = await bffFetch("/api/bff/product-fields");
  if (!res.ok) throw new Error("No se pudieron cargar los campos");
  return res.json();
}

export async function createProductField(input: CreateProductFieldInput): Promise<ProductFieldDto> {
  const res = await bffFetch("/api/bff/product-fields", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo crear el campo"));
  return res.json();
}

export async function updateProductField(id: string, input: UpdateProductFieldInput): Promise<ProductFieldDto> {
  const res = await bffFetch(`/api/bff/product-fields/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar el campo"));
  return res.json();
}

export async function reorderProductFields(ids: string[]): Promise<ProductFieldDto[]> {
  const res = await bffFetch("/api/bff/product-fields/order", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) throw new Error("No se pudo cambiar el orden");
  return res.json();
}

export async function deleteProductField(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/product-fields/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error("No se pudo eliminar el campo");
}

// ── Productos ────────────────────────────────────────────────
/** Una página del catálogo. `query` es la cadena de la URL de la pantalla (filtros, orden, página). */
/** Lo que los clientes pidieron a la IA y el producto no tiene. */
export async function fetchCatalogGaps(): Promise<CatalogGap[]> {
  const res = await bffFetch("/api/bff/products/gaps");
  if (!res.ok) throw new Error("No se pudo cargar lo que falta en el catálogo");
  return res.json();
}

export async function fetchProductPage(query: string): Promise<ProductPage> {
  const res = await bffFetch(`/api/bff/products${query ? `?${query}` : ""}`);
  if (!res.ok) throw new Error("No se pudieron cargar los productos");
  return res.json();
}

/** Activar, desactivar o borrar varios: los elegidos o todos los que cumplen los filtros. */
export async function bulkProducts(input: ProductBulkInput): Promise<ProductBulkResult> {
  const res = await bffFetch("/api/bff/products/bulk", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo completar la acción"));
  return res.json();
}

export async function createProduct(
  input: CreateProductInput,
): Promise<ProductDto> {
  const res = await bffFetch("/api/bff/products", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo crear el producto");
  }
  return res.json();
}

export async function updateProduct(
  id: string,
  input: UpdateProductInput,
): Promise<ProductDto> {
  const res = await bffFetch(`/api/bff/products/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("No se pudo guardar el producto");
  return res.json();
}

/** Importación masiva: las filas ya vienen leídas y normalizadas del CSV. */
export async function importProducts(
  input: ImportProductsInput,
): Promise<ImportProductsResult> {
  const res = await bffFetch("/api/bff/products/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(await errorMessage(res, "No se pudo importar el archivo"));
  }
  return res.json();
}

export async function deleteProduct(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/products/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error("No se pudo eliminar el producto");
}

// ── Tiendas conectadas (catálogo) ────────────────────────────
export async function fetchProductSources(): Promise<ProductSourceDto[]> {
  const res = await bffFetch("/api/bff/products/sources");
  if (!res.ok) throw new Error("No se pudieron cargar las tiendas conectadas");
  return res.json();
}

/** Prueba las credenciales sin guardar nada: nombre de la tienda, moneda y una muestra. */
export async function testProductSource(input: ConnectProductSourceInput): Promise<TestProductSourceResult> {
  const res = await bffFetch("/api/bff/products/sources/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo conectar con la tienda"));
  return res.json();
}

export async function createProductSource(input: ConnectProductSourceInput): Promise<ProductSourceDto> {
  const res = await bffFetch("/api/bff/products/sources", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo conectar la tienda"));
  return res.json();
}

export async function updateProductSource(id: string, input: UpdateProductSourceInput): Promise<ProductSourceDto> {
  const res = await bffFetch(`/api/bff/products/sources/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar la conexión"));
  return res.json();
}

export async function syncProductSource(id: string): Promise<SyncProductSourceResult> {
  const res = await bffFetch(`/api/bff/products/sources/${id}/sync`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo iniciar la lectura"));
  return res.json();
}

/** Vuelve a intentar que la tienda registre los webhooks de producto. */
export async function registerProductSourceWebhooks(id: string): Promise<ProductSourceDto> {
  const res = await bffFetch(`/api/bff/products/sources/${id}/webhooks/register`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron registrar los webhooks"));
  return res.json();
}

/** `mode`: los productos de la conexión se quedan (keep) o se borran con ella (delete). */
export async function deleteProductSource(id: string, mode: RemoveProductSourceMode): Promise<void> {
  const res = await bffFetch(`/api/bff/products/sources/${id}?products=${mode}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo quitar la conexión"));
}

/** Mercado Libre: si el servidor tiene la app configurada y las URLs que hay que registrar en ella. */
export async function fetchMercadoLibreConfig(): Promise<MercadoLibreConfig> {
  const res = await bffFetch("/api/bff/products/sources/mercadolibre/config");
  if (!res.ok) throw new Error("No se pudo consultar la configuración de Mercado Libre");
  return res.json();
}

/** Empieza la autorización: devuelve la URL de Mercado Libre a la que mandar al navegador. */
export async function startMercadoLibreConnect(input: StartMercadoLibreConnectInput): Promise<MercadoLibreConnectStart> {
  const res = await bffFetch("/api/bff/products/sources/mercadolibre/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo iniciar la conexión con Mercado Libre"));
  return res.json();
}

// ── Pipeline ─────────────────────────────────────────────────
/** Tablero de un embudo (sin id: el predeterminado). `view` = abiertas o descartadas. */
export async function fetchPipeline(
  pipelineId?: string,
  view: PipelineView = "open",
): Promise<PipelineDto> {
  const q = new URLSearchParams();
  if (pipelineId) q.set("id", pipelineId);
  if (view !== "open") q.set("view", view);
  const qs = q.toString();
  const res = await bffFetch(`/api/bff/pipeline${qs ? `?${qs}` : ""}`);
  if (!res.ok) throw new Error("No se pudo cargar el pipeline");
  return res.json();
}

// ── Embudos ──────────────────────────────────────────────────
export async function createPipeline(input: CreatePipelineInput): Promise<PipelineSummaryDto> {
  const res = await bffFetch("/api/bff/pipelines", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await bffError(res, "No se pudo crear el embudo"));
  return res.json();
}

export async function updatePipeline(
  id: string,
  input: UpdatePipelineInput,
): Promise<PipelineSummaryDto> {
  const res = await bffFetch(`/api/bff/pipelines/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await bffError(res, "No se pudo guardar el embudo"));
  return res.json();
}

export async function deletePipeline(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/pipelines/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await bffError(res, "No se pudo eliminar el embudo"));
}

export async function reorderPipelines(ids: string[]): Promise<void> {
  const res = await bffFetch("/api/bff/pipelines/reorder", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) throw new Error("No se pudo reordenar los embudos");
}

export async function discardDeal(dealId: string, reason?: string): Promise<DealDto> {
  const res = await bffFetch(`/api/bff/deals/${dealId}/discard`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) throw new Error("No se pudo descartar la oportunidad");
  return res.json();
}

export async function restoreDeal(dealId: string): Promise<DealDto> {
  const res = await bffFetch(`/api/bff/deals/${dealId}/restore`, { method: "POST" });
  if (!res.ok) throw new Error("No se pudo restaurar la oportunidad");
  return res.json();
}

/** Mensaje de error de la API si lo hay; si no, el de respaldo. */
async function bffError(res: Response, fallback: string): Promise<string> {
  const b = (await res.json().catch(() => null)) as { message?: string | string[] } | null;
  const m = Array.isArray(b?.message) ? b?.message[0] : b?.message;
  return m ?? fallback;
}

/** Oportunidades abiertas de un contacto, la más reciente primero. */
export async function fetchContactDeals(contactId: string): Promise<DealDto[]> {
  const res = await bffFetch(`/api/bff/deals?contactId=${encodeURIComponent(contactId)}`);
  if (!res.ok) throw new Error("No se pudieron cargar las oportunidades");
  return res.json();
}

/** Etapas de todos los embudos; el predeterminado va primero. */
export async function fetchStages(): Promise<StageRef[]> {
  const res = await bffFetch("/api/bff/stages");
  if (!res.ok) throw new Error("No se pudieron cargar las etapas");
  return res.json();
}

export async function createDeal(input: CreateDealInput): Promise<DealDto> {
  const res = await bffFetch("/api/bff/deals", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("No se pudo crear el deal");
  return res.json();
}

export async function moveDeal(
  dealId: string,
  stageId: string,
  lostReason?: string | null,
): Promise<DealDto> {
  const res = await bffFetch(`/api/bff/deals/${dealId}/stage`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(lostReason === undefined ? { stageId } : { stageId, lostReason }),
  });
  if (!res.ok) throw new Error("No se pudo mover el deal");
  return res.json();
}

/** Historial de una oportunidad: quién la movió, cuándo y por qué. */
export async function fetchDealEvents(dealId: string): Promise<import("@crm/shared").DealEventDto[]> {
  const res = await bffFetch(`/api/bff/deals/${dealId}/events`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar el historial"));
  return res.json();
}

export async function fetchLossReasons(): Promise<import("@crm/shared").LossReasonDto[]> {
  const res = await bffFetch("/api/bff/loss-reasons");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar los motivos"));
  return res.json();
}

export async function saveLossReasons(names: string[]): Promise<import("@crm/shared").LossReasonDto[]> {
  const res = await bffFetch("/api/bff/loss-reasons", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ names }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron guardar los motivos"));
  return res.json();
}

/** Varias oportunidades a la vez: mover, vendedor, etiqueta o descartar. */
export async function bulkDeals(input: import("@crm/shared").BulkDealsInput): Promise<import("@crm/shared").BulkDealsResult> {
  const res = await bffFetch("/api/bff/deals/bulk", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo aplicar a las seleccionadas"));
  return res.json();
}

/** Lanza un flujo a los contactos de varias oportunidades (escalonado). */
export async function bulkFlow(ids: string[], flowId: string): Promise<import("@crm/shared").BulkFlowResult> {
  const res = await bffFetch("/api/bff/deals/bulk-flow", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, flowId }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo lanzar el flujo"));
  return res.json();
}

export async function updateDeal(
  dealId: string,
  input: UpdateDealInput,
): Promise<DealDto> {
  const res = await bffFetch(`/api/bff/deals/${dealId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("No se pudo guardar el deal");
  return res.json();
}

export async function deleteDeal(dealId: string): Promise<void> {
  const res = await bffFetch(`/api/bff/deals/${dealId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo eliminar la oportunidad"));
}

// ── Etapas del pipeline ──────────────────────────────────────
export async function createStage(input: CreateStageInput): Promise<StageDto> {
  const res = await bffFetch("/api/bff/stages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("No se pudo crear la etapa");
  return res.json();
}

export async function updateStage(
  id: string,
  input: UpdateStageInput,
): Promise<StageDto> {
  const res = await bffFetch(`/api/bff/stages/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("No se pudo guardar la etapa");
  return res.json();
}

// ── Automatizaciones de etapa ──
export async function createStageAutomation(
  stageId: string,
  input: CreateStageAutomationInput,
): Promise<StageAutomationDto> {
  const res = await bffFetch(`/api/bff/stages/${stageId}/automations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo crear la automatización");
  }
  return res.json();
}

export async function updateStageAutomation(
  id: string,
  input: UpdateStageAutomationInput,
): Promise<StageAutomationDto> {
  const res = await bffFetch(`/api/bff/stage-automations/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo guardar la automatización");
  }
  return res.json();
}

/** A cuántas oportunidades que ya están en la etapa afectaría la automatización. */
export async function previewStageAutomationExisting(id: string): Promise<import("@crm/shared").StageAutomationExisting> {
  const res = await bffFetch(`/api/bff/stage-automations/${id}/existing`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo consultar la etapa"));
  return res.json();
}

/** Lanza la automatización para las oportunidades que ya estaban en la etapa (escalonado). */
export async function applyStageAutomationExisting(id: string): Promise<import("@crm/shared").StageAutomationApplyResult> {
  const res = await bffFetch(`/api/bff/stage-automations/${id}/apply-existing`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo aplicar"));
  return res.json();
}

export async function deleteStageAutomation(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/stage-automations/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error("No se pudo eliminar la automatización");
}

export async function deleteStage(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/stages/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const b = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(b?.message ?? "No se pudo eliminar la etapa");
  }
}

export async function reorderStages(ids: string[]): Promise<void> {
  const res = await bffFetch("/api/bff/stages/reorder", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) throw new Error("No se pudo reordenar");
}

export async function fetchContacts(search = ""): Promise<ContactDto[]> {
  const qs = search ? `?search=${encodeURIComponent(search)}` : "";
  const res = await bffFetch(`/api/bff/contacts${qs}`);
  if (!res.ok) throw new Error("No se pudieron cargar los contactos");
  return res.json();
}

export async function fetchRealtimeToken(): Promise<string> {
  const res = await bffFetch("/api/bff/realtime-token");
  if (!res.ok) throw new Error("No se pudo obtener el token de realtime");
  const data = (await res.json()) as { token: string };
  return data.token;
}

// ── Primeros pasos (onboarding con seguimiento) ────────────

export async function fetchOnboarding(): Promise<OnboardingDto> {
  const res = await bffFetch("/api/bff/onboarding");
  if (!res.ok) throw new Error("No se pudo cargar Primeros pasos");
  return res.json();
}

export async function skipOnboardingStep(key: OnboardingStepKey, skipped: boolean): Promise<void> {
  const res = await bffFetch(`/api/bff/onboarding/steps/${key}/skip`, {
    method: skipped ? "POST" : "DELETE",
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo actualizar el paso"));
}

export async function dismissOnboarding(dismissed: boolean): Promise<void> {
  const res = await bffFetch("/api/bff/onboarding/dismiss", {
    method: dismissed ? "POST" : "DELETE",
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar la preferencia"));
}

// ── Asistente de bienvenida ────────────────────────────────

export async function fetchBusinessSetup(): Promise<BusinessSetupState> {
  const res = await bffFetch("/api/bff/onboarding/setup");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar el asistente"));
  return res.json();
}

/** Fase 1: guarda lo que contó, adapta el embudo y crea respuestas rápidas. */
export async function saveBusinessProfile(input: BusinessSetupInput): Promise<SetupProfileResult> {
  const res = await bffFetch("/api/bff/onboarding/setup/profile", {
    method: "POST",
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar tu negocio"));
  return res.json();
}

/** Fase 2: base de conocimiento con sus respuestas y su web. */
export async function buildBusinessKnowledge(): Promise<SetupKnowledgeResult> {
  const res = await bffFetch("/api/bff/onboarding/setup/knowledge", { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo armar tu base de conocimiento"));
  return res.json();
}

/** Fase 3: instrucciones y configuración del agente. */
export async function buildBusinessAgent(): Promise<SetupAgentResult> {
  const res = await bffFetch("/api/bff/onboarding/setup/agent", { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo configurar tu agente"));
  return res.json();
}

/** Un tour visto: si falla, no pasa nada grave (volverá a salir). */
export async function markTourSeen(key: TourKey): Promise<void> {
  await bffFetch(`/api/bff/onboarding/tours/${key}`, { method: "POST" }).catch(() => undefined);
}

// ── Planes y consola de plataforma ─────────────────────────

export async function fetchMyPlan(): Promise<MyPlanDto> {
  const res = await bffFetch("/api/bff/plans/me");
  if (!res.ok) throw new Error("No se pudo cargar tu plan");
  return res.json();
}

// ── Cobro del plan (Ajustes › Plan) ────────────────────────

export async function startBillingCheckout(input: StartCheckoutInput): Promise<CheckoutResultDto> {
  const res = await bffFetch("/api/bff/billing/checkout", json(input));
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo iniciar el pago"));
  return res.json();
}

/** La cifra antes de cobrar: precio, saldo de referidos y lo que queda por pagar. No cambia nada. */
export async function fetchBillingQuote(input: StartCheckoutInput): Promise<import("@crm/shared").BillingQuoteDto> {
  const res = await bffFetch("/api/bff/billing/quote", json(input));
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo calcular el importe"));
  return res.json();
}

/** El bloque «Recomienda Driony»: el enlace, el saldo y los referidos de la empresa. */
export async function fetchReferralState(): Promise<import("@crm/shared").ReferralStateDto> {
  const res = await bffFetch("/api/bff/referrals");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar tus referidos"));
  return res.json();
}

/** Elegir el código de referido de la empresa («PIERRE»). Devuelve el bloque entero, ya con el código nuevo. */
export async function setReferralCode(code: string): Promise<import("@crm/shared").ReferralStateDto> {
  const res = await bffFetch("/api/bff/referrals/code", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar el código. Inténtalo de nuevo."));
  return res.json();
}

/** Mientras se escribe: si ese código de referido está libre. */
export async function checkReferralCode(code: string): Promise<import("@crm/shared").ReferralCodeCheckDto> {
  const res = await bffFetch(`/api/bff/referrals/code-check?code=${encodeURIComponent(code)}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo comprobar el código"));
  return res.json();
}

/** «Invitar»: Driony manda el enlace de la empresa por correo a esas direcciones. */
export async function sendReferralInvites(input: import("@crm/shared").ReferralInviteInput): Promise<import("@crm/shared").ReferralInviteResultDto> {
  const res = await bffFetch("/api/bff/referrals/invites", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron enviar las invitaciones. Inténtalo de nuevo."));
  return res.json();
}

export async function fetchBillingPayment(id: string): Promise<BillingPaymentDto> {
  const res = await bffFetch(`/api/bff/billing/payments/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo consultar el pago"));
  return res.json();
}

/** Guardar o cambiar la tarjeta: devuelve la página de la pasarela adonde ir. */
export async function startCardRegistration(): Promise<{ url: string }> {
  const res = await bffFetch("/api/bff/billing/card", json({}));
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo abrir el registro de la tarjeta"));
  return res.json();
}

export async function removeBillingCard(): Promise<void> {
  const res = await bffFetch("/api/bff/billing/card", { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo quitar la tarjeta"));
}

export async function setBillingRenewal(on: boolean): Promise<void> {
  const res = await bffFetch(`/api/bff/billing/${on ? "reactivate" : "cancel"}`, json({}));
  if (!res.ok) throw new Error(await errorMessage(res, on ? "No se pudo reactivar la renovación" : "No se pudo cancelar la renovación"));
}

export async function fetchPlatformOverview(): Promise<PlatformOverview> {
  const res = await bffFetch("/api/bff/platform/overview");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar las cifras"));
  return res.json();
}

export async function fetchPlatformOrgs(search = ""): Promise<PlatformOrg[]> {
  const qs = search ? `?search=${encodeURIComponent(search)}` : "";
  const res = await bffFetch(`/api/bff/platform/orgs${qs}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar las empresas"));
  return res.json();
}

export async function fetchPlatformOrgDetail(id: string): Promise<PlatformOrgDetail> {
  const res = await bffFetch(`/api/bff/platform/orgs/${id}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar la ficha"));
  return res.json();
}

export async function fetchPlatformHealth(): Promise<PlatformHealth> {
  const res = await bffFetch("/api/bff/platform/health");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar la salud de la plataforma"));
  return res.json();
}

export async function fetchPlatformAudit(limit = 100): Promise<PlatformAuditEntry[]> {
  const res = await bffFetch(`/api/bff/platform/audit?limit=${limit}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar el diario"));
  return res.json();
}

/** Pase para entrar en el panel de la empresa como su administrador. */
export async function platformLoginAs(id: string): Promise<PlatformLoginAsResult> {
  const res = await bffFetch(`/api/bff/platform/orgs/${id}/login-as`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo generar el pase"));
  return res.json();
}

/** Enlace de 24 h para que alguien de una empresa elija contraseña nueva. Queda en el diario. */
export async function platformPasswordResetLink(orgId: string, userId: string): Promise<import("@crm/shared").PasswordResetLink> {
  const res = await bffFetch(
    `/api/bff/platform/orgs/${encodeURIComponent(orgId)}/users/${encodeURIComponent(userId)}/password-reset-link`,
    { method: "POST" },
  );
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo generar el enlace"));
  return res.json();
}

/** Consola › Publicidad: cuentas y solicitudes de cada anuncio en los últimos 7, 30 o 90 días. */
export async function fetchPlatformMarketing(days: import("@crm/shared").MarketingDays): Promise<import("@crm/shared").MarketingReport> {
  const res = await bffFetch(`/api/bff/platform/marketing?days=${days}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar la publicidad"));
  return res.json();
}

export async function fetchPlatformFeedback(f: { kind?: string; status?: string }): Promise<import("@crm/shared").PlatformFeedbackList> {
  const q = new URLSearchParams();
  if (f.kind) q.set("kind", f.kind);
  if (f.status) q.set("status", f.status);
  const res = await bffFetch(`/api/bff/platform/feedback?${q.toString()}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar el feedback"));
  return res.json();
}

export async function updatePlatformFeedback(id: string, input: import("@crm/shared").UpdatePlatformFeedbackInput): Promise<import("@crm/shared").PlatformFeedback> {
  const res = await bffFetch(`/api/bff/platform/feedback/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo actualizar"));
  return res.json();
}

// ── Chat de soporte de la app (2026-12-16) ──────────────────
/** El chat de soporte de quien tiene la sesión; `before` = id del mensaje más antiguo que ya se ve. */
export async function fetchSupportThread(before?: string): Promise<import("@crm/shared").SupportThreadDto> {
  const res = await bffFetch(`/api/bff/support/messages${before ? `?before=${encodeURIComponent(before)}` : ""}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar el chat de soporte"));
  return res.json();
}

export async function sendSupportMessage(text: string): Promise<import("@crm/shared").SupportMessageDto> {
  const res = await bffFetch("/api/bff/support/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo enviar. Inténtalo de nuevo."));
  return res.json();
}

export async function fetchSupportUnread(): Promise<import("@crm/shared").SupportUnreadDto> {
  const res = await bffFetch("/api/bff/support/unread");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo consultar el soporte"));
  return res.json();
}

export async function markSupportRead(): Promise<import("@crm/shared").SupportUnreadDto> {
  const res = await bffFetch("/api/bff/support/read", { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo marcar como leído"));
  return res.json();
}

export async function fetchPlatformSupport(orgId?: string): Promise<import("@crm/shared").PlatformSupportOverview> {
  const res = await bffFetch(`/api/bff/platform/support${orgId ? `?orgId=${encodeURIComponent(orgId)}` : ""}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar el soporte"));
  return res.json();
}

export async function savePlatformSupportSettings(input: import("@crm/shared").SupportSettings): Promise<import("@crm/shared").PlatformSupportOverview> {
  const res = await bffFetch("/api/bff/platform/support/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar"));
  return res.json();
}

export async function fetchPlatformOpinionSummary(days: number): Promise<import("@crm/shared").PlatformOpinionSummary> {
  const res = await bffFetch(`/api/bff/platform/opinions/summary?days=${days}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar el resumen de opiniones"));
  return res.json();
}

export async function replyPlatformFeedback(id: string, text: string): Promise<Pick<import("@crm/shared").PlatformFeedback, "id" | "status" | "reply" | "repliedAt">> {
  const res = await bffFetch(`/api/bff/platform/feedback/${encodeURIComponent(id)}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo responder"));
  return res.json();
}

/** Un error, una sugerencia o la opinión de quien usa el panel. */
export async function sendFeedback(input: import("@crm/shared").CreateFeedbackInput): Promise<import("@crm/shared").FeedbackCreated> {
  const res = await bffFetch("/api/bff/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo enviar. Inténtalo de nuevo."));
  return res.json();
}

export async function updatePlatformOrg(id: string, input: UpdatePlatformOrgInput): Promise<PlatformOrg> {
  const res = await bffFetch(`/api/bff/platform/orgs/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar"));
  return res.json();
}

// ── Referidos en la consola ────────────────────────────────

export async function fetchPlatformReferrals(): Promise<import("@crm/shared").ReferralReportDto> {
  const res = await bffFetch("/api/bff/platform/referrals");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar los referidos"));
  return res.json();
}

/** Consola › Pagos: los pagos de todas las empresas entre dos instantes (ISO). */
export async function fetchPlatformPayments(from: string, to: string): Promise<import("@crm/shared").PlatformPaymentsDto> {
  const res = await bffFetch(`/api/bff/platform/payments?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar los pagos"));
  return res.json();
}

/** Consola › Pruebas: las pruebas en curso y las recién terminadas, con los correos que salieron. */
export async function fetchPlatformTrials(): Promise<import("@crm/shared").PlatformTrialsDto> {
  const res = await bffFetch("/api/bff/platform/trials");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar las pruebas"));
  return res.json();
}

/** Consola › Correos: los avisos por correo del periodo, con sus filtros y de página en página. */
export async function fetchPlatformEmails(p: { days: number; status?: string; group?: string; q?: string; cursor?: string; limit?: number }): Promise<import("@crm/shared").PlatformEmailsDto> {
  const qs = new URLSearchParams({ days: String(p.days) });
  if (p.status && p.status !== "all") qs.set("status", p.status);
  if (p.group && p.group !== "all") qs.set("group", p.group);
  if (p.q) qs.set("q", p.q);
  if (p.cursor) qs.set("cursor", p.cursor);
  if (p.limit) qs.set("limit", String(p.limit));
  const res = await bffFetch(`/api/bff/platform/emails?${qs.toString()}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar los correos"));
  return res.json();
}

/** «Ajustes del programa» de referidos: encendido y los dos importes. Queda en el diario. */
export async function savePlatformReferralSettings(input: import("@crm/shared").ReferralSettings): Promise<import("@crm/shared").ReferralProgramDto> {
  const res = await bffFetch("/api/bff/platform/referrals/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron guardar los ajustes"));
  return res.json();
}

export async function fetchPlatformOrgReferral(id: string): Promise<import("@crm/shared").PlatformReferralDto> {
  const res = await bffFetch(`/api/bff/platform/orgs/${encodeURIComponent(id)}/referral`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar sus referidos"));
  return res.json();
}

/** Poner (o con null, quitar) a quien recomendó a una empresa. Queda en el diario. */
export async function setPlatformReferrer(id: string, referrerOrgId: string | null): Promise<import("@crm/shared").PlatformReferralDto> {
  const res = await bffFetch(`/api/bff/platform/orgs/${encodeURIComponent(id)}/referrer`, json({ referrerOrgId }));
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar quién la recomendó"));
  return res.json();
}

/** «Ajustar saldo»: centavos con signo y una nota. Queda en el diario. */
export async function adjustPlatformCredit(id: string, input: import("@crm/shared").AdjustCreditInput): Promise<import("@crm/shared").PlatformReferralDto> {
  const res = await bffFetch(`/api/bff/platform/orgs/${encodeURIComponent(id)}/credit`, json(input));
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo ajustar el saldo"));
  return res.json();
}

/** El operador pone el código de referido de una empresa (el que tenía sigue valiendo). Queda en el diario. */
export async function setPlatformReferralCode(id: string, code: string): Promise<import("@crm/shared").PlatformReferralDto> {
  const res = await bffFetch(`/api/bff/platform/orgs/${encodeURIComponent(id)}/referral-code`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cambiar el código"));
  return res.json();
}

/** Retirar un código de referido de una empresa (deja de valer) o, con `retired: false`, devolvérselo. Queda en el diario. */
export async function retirePlatformReferralCode(id: string, code: string, retired: boolean): Promise<import("@crm/shared").PlatformReferralDto> {
  const res = await bffFetch(`/api/bff/platform/orgs/${encodeURIComponent(id)}/referral-codes/${encodeURIComponent(code)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ retired }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, retired ? "No se pudo retirar el código" : "No se pudo devolver el código"));
  return res.json();
}

/** Añadir tokens extra a una empresa (al recibir el pago, o de regalo). */
export async function grantPlatformAiPack(id: string, input: GrantAiPackInput): Promise<PlatformOrgDetail> {
  const res = await bffFetch(`/api/bff/platform/orgs/${id}/ai-packs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo añadir el paquete"));
  return res.json();
}

/** Cancelar la renovación de una empresa que paga en línea: sigue hasta lo pagado. */
export async function cancelPlatformBilling(id: string): Promise<PlatformOrgDetail> {
  const res = await bffFetch(`/api/bff/platform/orgs/${id}/billing/cancel`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cancelar la renovación"));
  return res.json();
}

/** Quitar un paquete: vence ya, lo gastado se queda. */
export async function removePlatformAiPack(id: string, packId: string): Promise<PlatformOrgDetail> {
  const res = await bffFetch(`/api/bff/platform/orgs/${id}/ai-packs/${packId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo quitar el paquete"));
  return res.json();
}

// ── Cotizador interno de implementaciones (consola) ─────────

export async function fetchImplementations(search = "", archived = false): Promise<ImplementationAssessmentRow[]> {
  const q = new URLSearchParams();
  if (search) q.set("search", search);
  if (archived) q.set("archived", "1");
  const qs = q.toString();
  const res = await bffFetch(`/api/bff/platform/implementations${qs ? `?${qs}` : ""}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar los diagnósticos"));
  return res.json();
}

export async function fetchPricingSettings(): Promise<PricingSettingsDto> {
  const res = await bffFetch("/api/bff/platform/implementations/settings");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar los ajustes"));
  return res.json();
}

export async function updatePricingSettings(input: PricingSettings): Promise<PricingSettingsDto> {
  const res = await bffFetch("/api/bff/platform/implementations/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron guardar los ajustes"));
  return res.json();
}

// CRM propio: la oportunidad de Driony para cada diagnóstico.

export async function fetchCrmPipelines(orgId: string): Promise<CrmPipeline[]> {
  const res = await bffFetch(`/api/bff/platform/implementations/crm/pipelines?orgId=${encodeURIComponent(orgId)}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar los embudos de la empresa propia"));
  return res.json();
}

export async function searchCrm(q: string): Promise<CrmSearchResult> {
  const res = await bffFetch(`/api/bff/platform/implementations/crm/search?q=${encodeURIComponent(q)}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo buscar en el CRM propio"));
  return res.json();
}

export async function linkImplementationCrm(id: string, input: CrmLinkInput): Promise<ImplementationAssessment> {
  const res = await bffFetch(`/api/bff/platform/implementations/${id}/crm-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo enlazar con el CRM"));
  return res.json();
}

export async function unlinkImplementationCrm(id: string): Promise<ImplementationAssessment> {
  const res = await bffFetch(`/api/bff/platform/implementations/${id}/crm-link`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo desvincular"));
  return res.json();
}

export async function archiveImplementation(id: string, archived: boolean): Promise<ImplementationAssessment> {
  const res = await bffFetch(`/api/bff/platform/implementations/${id}/archive`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ archived }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, archived ? "No se pudo archivar" : "No se pudo restaurar"));
  return res.json();
}

export async function addImplementationActual(quoteId: string, input: ImplementationActualInput): Promise<ImplementationQuote> {
  const res = await bffFetch(`/api/bff/platform/quotes/${quoteId}/actuals`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo registrar"));
  return res.json();
}

export async function removeImplementationActual(quoteId: string, actualId: string): Promise<ImplementationQuote> {
  const res = await bffFetch(`/api/bff/platform/quotes/${quoteId}/actuals/${actualId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo quitar el registro"));
  return res.json();
}

export async function fetchImplementation(id: string): Promise<ImplementationAssessment> {
  const res = await bffFetch(`/api/bff/platform/implementations/${id}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar el diagnóstico"));
  return res.json();
}

export async function createImplementation(input: CreateAssessmentInput): Promise<ImplementationAssessment> {
  const res = await bffFetch("/api/bff/platform/implementations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar el diagnóstico"));
  return res.json();
}

export async function updateImplementation(id: string, input: UpdateAssessmentInput): Promise<ImplementationAssessment> {
  const res = await bffFetch(`/api/bff/platform/implementations/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar el diagnóstico"));
  return res.json();
}

/** Primera versión de la cotización de un diagnóstico. */
export async function createImplementationQuote(assessmentId: string): Promise<ImplementationQuote> {
  const res = await bffFetch(`/api/bff/platform/implementations/${assessmentId}/quotes`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo crear la cotización"));
  return res.json();
}

export async function fetchImplementationQuote(id: string): Promise<ImplementationQuote> {
  const res = await bffFetch(`/api/bff/platform/quotes/${id}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar la cotización"));
  return res.json();
}

export async function updateImplementationQuote(id: string, input: UpdateQuoteInput): Promise<ImplementationQuote> {
  const res = await bffFetch(`/api/bff/platform/quotes/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar la cotización"));
  return res.json();
}

/** submit | reopen | approve | send | accept | reject | cancel | revise */
export async function actOnImplementationQuote(id: string, action: QuoteAction, body: QuoteActionBody = {}): Promise<ImplementationQuote> {
  const res = await bffFetch(`/api/bff/platform/quotes/${id}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo completar la acción"));
  return res.json();
}

// ── Copiloto (con la clave de IA de la empresa) ────────────

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export async function fetchAiStatus(): Promise<AiStatus> {
  const res = await bffFetch("/api/bff/ai/status");
  if (!res.ok) throw new Error("No se pudo comprobar la IA");
  return res.json();
}

export async function copilotRewrite(conversationId: string, input: CopilotRewriteInput): Promise<CopilotRewriteResult> {
  const res = await bffFetch(`/api/bff/ai/conversations/${conversationId}/rewrite`, json(input));
  if (!res.ok) throw new Error(await errorMessage(res, "La IA no pudo reescribir el mensaje"));
  return res.json();
}

export async function copilotSummary(conversationId: string): Promise<CopilotSummary> {
  const res = await bffFetch(`/api/bff/ai/conversations/${conversationId}/summary`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "La IA no pudo resumir la conversación"));
  return res.json();
}

/** El Copiloto de la cabecera (todo el equipo): pregunta con el hilo entero. */
export async function askAdminCopilot(input: AdminCopilotRequest): Promise<AdminCopilotReply> {
  const res = await bffFetch("/api/bff/ai/admin-copilot", json(input));
  if (!res.ok) throw new Error(await errorMessage(res, "El copiloto no pudo responder"));
  return res.json();
}

/** La persona confirmó una acción que el Copiloto propuso: el servidor la comprueba de nuevo y la hace. */
export async function runCopilotAction(action: CopilotAction): Promise<CopilotActionResult> {
  const res = await bffFetch("/api/bff/ai/admin-copilot/actions", json({ action }));
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo hacer"));
  return res.json();
}

/** «Deshacer» de una acción recién confirmada. */
export async function undoCopilotAction(token: string): Promise<void> {
  const res = await bffFetch("/api/bff/ai/admin-copilot/actions/undo", json({ token }));
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo deshacer"));
}

/**
 * Hablarle al Copiloto: el audio del micrófono, pasado a texto. `aloud`: va a
 * responder hablando, así que el servidor aprovecha para ir conectando la voz.
 */
export async function transcribeCopilotAudio(audio: Blob, fileName: string, aloud = false): Promise<string> {
  const form = new FormData();
  form.append("file", audio, fileName);
  const res = await bffFetch(`/api/bff/ai/admin-copilot/transcribe${aloud ? "?aloud=1" : ""}`, { method: "POST", body: form });
  if (!res.ok) throw new Error(await errorMessage(res, "No pudimos entender el audio. Inténtalo de nuevo o escríbelo."));
  return ((await res.json()) as CopilotTranscript).text;
}

/** La respuesta del Copiloto en voz alta: un audio corto. Si falla, quien llama usa la voz del aparato. */
export async function speakCopilot(text: string): Promise<CopilotSpeech> {
  const res = await bffFetch("/api/bff/ai/admin-copilot/speak", json({ text }));
  if (!res.ok) throw new Error(await errorMessage(res, "La voz no está disponible"));
  return res.json();
}

export async function copilotAsk(conversationId: string, input: CopilotAskInput): Promise<CopilotAskResult> {
  const res = await bffFetch(`/api/bff/ai/conversations/${conversationId}/ask`, json(input));
  if (!res.ok) throw new Error(await errorMessage(res, "La IA no pudo responder"));
  return res.json();
}

export async function fetchContactMemory(conversationId: string): Promise<ContactMemory> {
  const res = await bffFetch(`/api/bff/ai/conversations/${conversationId}/memory`);
  if (!res.ok) throw new Error("No se pudo cargar la memoria del cliente");
  return res.json();
}

export async function refreshContactMemory(conversationId: string): Promise<ContactMemory> {
  const res = await bffFetch(`/api/bff/ai/conversations/${conversationId}/memory`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo actualizar la memoria"));
  return res.json();
}

// ── Conocimiento: índice, web y preguntas sin respuesta ────

export async function fetchKnowledgeStatus(): Promise<KnowledgeIndexStatus> {
  const res = await bffFetch("/api/bff/knowledge/status");
  if (!res.ok) throw new Error("No se pudo cargar el estado del conocimiento");
  return res.json();
}

export async function reindexKnowledge(): Promise<{ docs: number; chunks: number }> {
  const res = await bffFetch("/api/bff/knowledge/reindex", { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo reindexar"));
  return res.json();
}

export async function importKnowledgeUrl(input: ImportUrlInput): Promise<ImportUrlResult> {
  const res = await bffFetch("/api/bff/knowledge/import-url", json(input));
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo importar la página"));
  return res.json();
}

export async function fetchKnowledgeSuggestions(): Promise<KnowledgeSuggestionDto[]> {
  const res = await bffFetch("/api/bff/knowledge/suggestions");
  if (!res.ok) throw new Error("No se pudieron cargar las preguntas sin respuesta");
  return res.json();
}

export async function analyzeKnowledge(): Promise<AnalyzeKnowledgeResult> {
  const res = await bffFetch("/api/bff/knowledge/suggestions/analyze", { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron analizar las conversaciones"));
  return res.json();
}

export async function acceptKnowledgeSuggestion(id: string, input: AcceptKnowledgeSuggestionInput): Promise<void> {
  const res = await bffFetch(`/api/bff/knowledge/suggestions/${id}/accept`, json(input));
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo añadir al conocimiento"));
}

export async function dismissKnowledgeSuggestion(id: string): Promise<void> {
  const res = await bffFetch(`/api/bff/knowledge/suggestions/${id}/dismiss`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo descartar"));
}

export async function fetchAiUsage(period: AiUsagePeriod): Promise<AiUsageReport> {
  const res = await bffFetch(`/api/bff/ai/usage?period=${period}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar el consumo de IA"));
  return res.json();
}

export async function fetchDashboard(period: DashboardPeriod, tz: string, pipelineId?: string): Promise<DashboardDto> {
  const qs = new URLSearchParams({ period, tz });
  if (pipelineId) qs.set("pipelineId", pipelineId);
  const res = await bffFetch(`/api/bff/dashboard?${qs.toString()}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar el panel"));
  return res.json();
}

/** Ventas por anuncio: chats, potenciales y ventas de cada anuncio de Meta. */
export async function fetchAdSales(period: DashboardPeriod): Promise<AdSalesReport> {
  const res = await bffFetch(`/api/bff/dashboard/ads?period=${period}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar ventas por anuncio"));
  return res.json();
}

// ── Conversiones de anuncios (Meta) ──
export async function fetchConversions(): Promise<import("@crm/shared").ConversionsOverview> {
  const res = await bffFetch("/api/bff/conversions");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar las conversiones"));
  return res.json();
}

export async function enableConversions(channelId: string): Promise<import("@crm/shared").ConversionsOverview> {
  const res = await bffFetch(`/api/bff/conversions/channels/${channelId}/enable`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron activar las conversiones"));
  return res.json();
}

export async function disableConversions(channelId: string): Promise<import("@crm/shared").ConversionsOverview> {
  const res = await bffFetch(`/api/bff/conversions/channels/${channelId}/disable`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron desactivar las conversiones"));
  return res.json();
}

/** Conecta (o cambia) el conjunto de datos de Meta de una página, para los leads de sus formularios. */
export async function enableFormConversions(
  pageId: string,
  input: import("@crm/shared").EnableFormConversionsInput,
): Promise<import("@crm/shared").ConversionsOverview> {
  const res = await bffFetch(`/api/bff/conversions/forms/${pageId}/enable`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron activar las conversiones de formularios"));
  return res.json();
}

export async function disableFormConversions(pageId: string): Promise<import("@crm/shared").ConversionsOverview> {
  const res = await bffFetch(`/api/bff/conversions/forms/${pageId}/disable`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron desactivar las conversiones"));
  return res.json();
}

export async function retryConversion(eventId: string): Promise<import("@crm/shared").ConversionsOverview> {
  const res = await bffFetch(`/api/bff/conversions/events/${eventId}/retry`, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo reintentar"));
  return res.json();
}

// ── Agenda ──────────────────────────────────────────────────
async function bookingsJson<T>(path: string, init: RequestInit | undefined, fallback: string): Promise<T> {
  const res = await bffFetch(`/api/bff/bookings${path}`, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  if (!res.ok) throw new Error(await errorMessage(res, fallback));
  return res.json();
}

export function fetchBookingSettings(): Promise<BookingSettingsDto> {
  return bookingsJson("/settings", undefined, "No se pudieron cargar las reglas de la agenda");
}
export function saveBookingSettings(input: UpdateBookingSettingsInput): Promise<BookingSettingsDto> {
  return bookingsJson("/settings", { method: "PUT", body: JSON.stringify(input) }, "No se pudieron guardar las reglas");
}

export function fetchBookingServices(): Promise<BookingServiceDto[]> {
  return bookingsJson("/services", undefined, "No se pudieron cargar los servicios");
}
export function createBookingService(input: BookingServiceInput): Promise<BookingServiceDto> {
  return bookingsJson("/services", { method: "POST", body: JSON.stringify(input) }, "No se pudo crear el servicio");
}
export function updateBookingService(id: string, input: UpdateBookingServiceInput): Promise<BookingServiceDto> {
  return bookingsJson(`/services/${id}`, { method: "PATCH", body: JSON.stringify(input) }, "No se pudo guardar el servicio");
}
export function deleteBookingService(id: string): Promise<{ deleted: boolean; archived: boolean }> {
  return bookingsJson(`/services/${id}`, { method: "DELETE" }, "No se pudo eliminar el servicio");
}

export function fetchStaffSchedules(): Promise<StaffScheduleDto[]> {
  return bookingsJson("/schedules", undefined, "No se pudieron cargar los horarios");
}
export function saveStaffSchedule(userId: string, input: StaffScheduleInput): Promise<StaffScheduleDto> {
  return bookingsJson(`/schedules/${userId}`, { method: "PUT", body: JSON.stringify(input) }, "No se pudo guardar el horario");
}

export function fetchBookingSlots(q: { serviceId: string; userId?: string; from?: string; days?: number; excludeBookingId?: string }): Promise<SlotDto[]> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") qs.set(k, String(v));
  return bookingsJson(`/slots?${qs}`, undefined, "No se pudieron cargar las horas libres");
}

export function fetchBookings(q: { from: string; to: string; userId?: string }): Promise<BookingDto[]> {
  const qs = new URLSearchParams({ from: q.from, to: q.to, ...(q.userId ? { userId: q.userId } : {}) });
  return bookingsJson(`?${qs}`, undefined, "No se pudieron cargar las citas");
}
export function fetchContactBookings(contactId: string): Promise<BookingDto[]> {
  return bookingsJson(`/contact/${contactId}`, undefined, "No se pudieron cargar las citas del contacto");
}
export function createBooking(input: CreateBookingInput): Promise<BookingDto> {
  return bookingsJson("", { method: "POST", body: JSON.stringify(input) }, "No se pudo reservar la cita");
}
export function updateBooking(id: string, input: UpdateBookingInput): Promise<BookingDto> {
  return bookingsJson(`/${id}`, { method: "PATCH", body: JSON.stringify(input) }, "No se pudo cambiar la cita");
}
export function cancelBooking(id: string, reason: string | null): Promise<BookingDto> {
  return bookingsJson(`/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) }, "No se pudo cancelar la cita");
}

// ── TikTok (Business Messaging) ──────────────────────────────
export async function fetchTikTokAccounts(): Promise<import("@crm/shared").TikTokAccountsResponse> {
  const res = await bffFetch("/api/bff/tiktok/accounts");
  if (!res.ok) throw new Error("No se pudieron cargar las cuentas de TikTok");
  return res.json();
}

/** Pide la URL de TikTok a la que mandar al administrador para autorizar su cuenta. */
export async function startTikTokConnect(): Promise<import("@crm/shared").TikTokConnectStart> {
  const res = await bffFetch("/api/bff/tiktok/connect/start", { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo iniciar la conexión con TikTok"));
  return res.json();
}

export async function updateTikTokAccount(
  id: string,
  input: import("@crm/shared").UpdateTikTokAccountInput,
): Promise<import("@crm/shared").TikTokAccountsResponse> {
  const res = await bffFetch(`/api/bff/tiktok/accounts/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar"));
  return res.json();
}

export async function deleteTikTokAccount(id: string): Promise<import("@crm/shared").TikTokAccountsResponse> {
  const res = await bffFetch(`/api/bff/tiktok/accounts/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo desconectar"));
  return res.json();
}

// ── Correo (buzones propios, plantillas y envíos) ────────────
async function emailJson<T>(path: string, fallback: string, init?: RequestInit): Promise<T> {
  const res = await bffFetch(`/api/bff/email/${path}`, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  if (!res.ok) throw new Error(await errorMessage(res, fallback));
  return res.json();
}

export function fetchEmailAccounts(): Promise<EmailAccountDto[]> {
  return emailJson("accounts", "No se pudieron cargar los buzones");
}

export function createEmailAccount(input: EmailAccountPayload): Promise<EmailAccountDto> {
  return emailJson("accounts", "No se pudo conectar el buzón", { method: "POST", body: JSON.stringify(input) });
}

export function updateEmailAccount(id: string, input: UpdateEmailAccountPayload): Promise<EmailAccountDto> {
  return emailJson(`accounts/${id}`, "No se pudo guardar el buzón", { method: "PATCH", body: JSON.stringify(input) });
}

export function deleteEmailAccount(id: string): Promise<{ ok: true }> {
  return emailJson(`accounts/${id}`, "No se pudo desconectar el buzón", { method: "DELETE" });
}

/** Manda un correo de prueba al propio buzón. */
export function testEmailAccount(id: string): Promise<{ ok: true; to: string }> {
  return emailJson(`accounts/${id}/test`, "No se pudo enviar la prueba", { method: "POST" });
}

export function fetchEmailTemplates(): Promise<EmailTemplateDto[]> {
  return emailJson("templates", "No se pudieron cargar las plantillas de correo");
}

export function createEmailTemplate(input: EmailTemplatePayload): Promise<EmailTemplateDto> {
  return emailJson("templates", "No se pudo crear la plantilla", { method: "POST", body: JSON.stringify(input) });
}

export function updateEmailTemplate(id: string, input: Partial<EmailTemplatePayload>): Promise<EmailTemplateDto> {
  return emailJson(`templates/${id}`, "No se pudo guardar la plantilla", { method: "PATCH", body: JSON.stringify(input) });
}

export function deleteEmailTemplate(id: string): Promise<{ ok: true }> {
  return emailJson(`templates/${id}`, "No se pudo eliminar la plantilla", { method: "DELETE" });
}

/** Lo que hace falta para escribirle a un contacto: su correo, las variables y los buzones. */
export function fetchEmailCompose(contactId: string): Promise<EmailComposeContext> {
  return emailJson(`contacts/${contactId}/compose`, "No se pudo preparar el correo");
}

export function fetchContactEmails(contactId: string): Promise<EmailDto[]> {
  return emailJson(`contacts/${contactId}`, "No se pudieron cargar los correos");
}

export function sendEmail(input: SendEmailPayload): Promise<EmailDto> {
  return emailJson("send", "No se pudo enviar el correo", { method: "POST", body: JSON.stringify(input) });
}

export function fetchEmailUnsubscribes(): Promise<EmailUnsubscribeDto[]> {
  return emailJson("unsubscribes", "No se pudo cargar la lista de bajas");
}

export function deleteEmailUnsubscribe(id: string): Promise<{ ok: true }> {
  return emailJson(`unsubscribes/${id}`, "No se pudo quitar de la lista de bajas", { method: "DELETE" });
}

// ── Simulador de conversaciones (una IA hace de cliente) ─────
/** Un paso: el siguiente mensaje del cliente simulado y la respuesta del agente. */
/** Revisión de chats reales: lo revisado y si la pasada diaria está activa. */
export async function fetchChatReviews(status: "open" | "all"): Promise<ChatReviewOverview> {
  const res = await bffFetch(`/api/bff/chat-reviews?status=${status}`);
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo cargar la revisión de chats"));
  return res.json();
}

/** «Revisar ahora»: corre en segundo plano. */
export async function runChatReviews(days: number): Promise<{ started: boolean }> {
  const res = await bffFetch("/api/bff/chat-reviews/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ days }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo empezar la revisión"));
  return res.json();
}

export async function setChatReviewDaily(enabled: boolean): Promise<{ ok: true }> {
  const res = await bffFetch("/api/bff/chat-reviews/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar"));
  return res.json();
}

export async function updateChatReview(id: string, status: "open" | "done"): Promise<{ ok: true }> {
  const res = await bffFetch(`/api/bff/chat-reviews/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar"));
  return res.json();
}

/** La revisión de una conversación del simulador ya terminada. */
export async function reviewSimulation(input: SimulateReviewPayload): Promise<SimulationReview> {
  const res = await bffFetch("/api/bff/bots/simulate/review", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo revisar la conversación"));
  return res.json();
}

export async function simulateAgentTurn(input: SimulateTurnPayload): Promise<SimulateTurnReply> {
  const res = await bffFetch("/api/bff/bots/simulate/turn", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo simular la conversación"));
  return res.json();
}

// ── «Mejorar agente» ──────────────────────────────────────────
// La batería de casos de un agente, sus mediciones (corren en el servidor) y
// las versiones anteriores de sus instrucciones.

/** Un error del servidor con su código, para distinguir el aviso de «el agente cambió» (409) de un fallo. */
export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function improveCall<T>(botId: string, path: string, fallback: string, init?: { method: string; body?: unknown }): Promise<T> {
  const res = await bffFetch(`/api/bff/bots/${botId}/improve${path}`, {
    ...(init
      ? { method: init.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body ?? {}) }
      : {}),
  });
  if (!res.ok) throw new HttpError(await errorMessage(res, fallback), res.status);
  return res.json();
}

// ── Corregir al agente con los chats revisados ─────────────
async function correctionCall<T>(botId: string, path: string, fallback: string, init?: { method: string; body?: unknown }): Promise<T> {
  const res = await bffFetch(`/api/bff/bots/${botId}/corrections${path}`, {
    ...(init ? { method: init.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body ?? {}) } : {}),
  });
  if (!res.ok) throw new HttpError(await errorMessage(res, fallback), res.status);
  return res.json();
}
export const startCorrection = (botId: string, input: { reviewIds: string[]; note: string }) =>
  correctionCall<AgentCorrection>(botId, "", "No se pudo empezar la corrección", { method: "POST", body: input });
export const fetchCorrection = (botId: string, id: string) => correctionCall<AgentCorrection>(botId, `/${id}`, "No se pudo cargar la corrección");
export const applyCorrection = (botId: string, id: string, force = false) =>
  correctionCall<AgentCorrection>(botId, `/${id}/apply`, "No se pudo aplicar la corrección", { method: "POST", body: { force } });
export const discardCorrection = (botId: string, id: string) => correctionCall<AgentCorrection>(botId, `/${id}/discard`, "No se pudo descartar", { method: "POST" });
export const measureCorrection = (botId: string, id: string, repetitions: number) =>
  correctionCall<ImproveRun>(botId, `/${id}/measure`, "No se pudo empezar la medición", { method: "POST", body: { repetitions } });

export const fetchImprove = (botId: string) => improveCall<ImproveOverview>(botId, "", "No se pudo cargar «Mejorar agente»");

export const createTestCase = (botId: string, input: SaveAgentTestCaseInput) =>
  improveCall<AgentTestCase>(botId, "/cases", "No se pudo guardar el caso", { method: "POST", body: input });

export const updateTestCase = (botId: string, caseId: string, input: UpdateAgentTestCaseInput) =>
  improveCall<AgentTestCase>(botId, `/cases/${caseId}`, "No se pudo guardar el caso", { method: "PATCH", body: input });

export const deleteTestCase = (botId: string, caseId: string) =>
  improveCall<{ ok: true }>(botId, `/cases/${caseId}`, "No se pudo borrar el caso", { method: "DELETE" });

/** El borrador de un caso a partir de un chat real: lo redacta la IA y no se guarda hasta que el dueño lo acepta. */
export const draftTestCaseFromChat = (botId: string, conversationId: string) =>
  improveCall<CaseDraft>(botId, "/cases/draft", "No se pudo redactar el caso", { method: "POST", body: { conversationId } });

export const startImproveRun = (botId: string, input: StartImproveRunPayload) =>
  improveCall<ImproveRun>(botId, "/runs", "No se pudo empezar la medición", { method: "POST", body: input });

export const fetchImproveRun = (botId: string, runId: string) => improveCall<ImproveRun>(botId, `/runs/${runId}`, "No se pudo cargar la medición");

export const fetchImproveResults = (botId: string, runId: string, variant: number, caseId: string) =>
  improveCall<ImproveResult[]>(botId, `/runs/${runId}/results?variant=${variant}&caseId=${encodeURIComponent(caseId)}`, "No se pudieron cargar las conversaciones");

export const cancelImproveRun = (botId: string, runId: string) =>
  improveCall<ImproveRun>(botId, `/runs/${runId}/cancel`, "No se pudo detener la medición", { method: "POST" });

export const applyImprovement = (botId: string, runId: string, variant: number, force = false) =>
  improveCall<ImproveRun>(botId, `/runs/${runId}/apply`, "No se pudo aplicar la propuesta", { method: "POST", body: { variant, force } });

export const restorePromptVersion = (botId: string, versionId: string) =>
  improveCall<ImproveOverview>(botId, `/versions/${versionId}/restore`, "No se pudo restaurar esa versión", { method: "POST" });

// ── Avisos al celular (la app) ──
export async function fetchPushState(): Promise<PushState> {
  const res = await bffFetch("/api/bff/push");
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudieron cargar los avisos"));
  return res.json();
}

export async function updatePushPrefs(input: UpdatePushPrefsInput): Promise<PushState> {
  const res = await bffFetch("/api/bff/push/preferences", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo guardar"));
  return res.json();
}

/** La app del celular se apunta a los avisos. */
export async function registerPushDevice(input: RegisterPushDeviceInput): Promise<void> {
  const res = await bffFetch("/api/bff/push/devices", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo apuntar este celular a los avisos"));
}

export async function sendPushTest(): Promise<PushTestResult> {
  const res = await bffFetch("/api/bff/push/test", { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res, "No se pudo enviar el aviso de prueba"));
  return res.json();
}
