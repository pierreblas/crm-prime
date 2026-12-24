"use client";

import { emptyMessageLabel } from "./emptyMessage";
import { readableInk } from "@/lib/readable-ink";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AiMode,
  chatOrigin,
  cleanReplyOptions,
  ConversationStatus,
  FOLLOW_UP_STOPPED,
  interactiveFromOptions,
  MessageDirection,
  optionsAsButtons,
  MessageType,
  humanAgentOpen,
  supportsHumanAgent,
  isDialable,
  phoneLabel,
  type AiSuggestion,
  type ConversationDto,
} from "@crm/shared";
import {
  assignConversation,
  fetchAgents,
  fetchMessages,
  fetchNotes,
  fetchReplyDraft,
  discardReplyDraft,
  fetchCalls,
  fetchSources,
  markConversationRead,
  reactToMessage,
  sendMessage,
  sendInteractive,
  setAiMode,
  setConversationStatus,
  cancelFollowUp,
  activateFollowUp,
  fetchEarlierConversations,
  fetchBots,
  setContactSource,
  resolveAiActions,
  suggestReply,
  uploadMediaWithProgress,
  mediaSrc,
  type UploadedMedia,
} from "@/lib/bff";
import { toast } from "@/lib/toast";
import { MessageText } from "./MessageText";
import { SendTemplateDialog } from "./SendTemplateDialog";
import { SendButtonsDialog } from "./SendButtonsDialog";
import { MediaBubble } from "./MediaBubble";
import { AdReferralCard } from "./AdReferralCard";
import { AiModeSwitch } from "./AiModeSwitch";
import { Composer, type ComposerUpload } from "./Composer";
import { draggingFiles, pickAttachment, uploadStatus } from "./attachFiles";
import { ContactPanel, type ContactPanelTab } from "./ContactPanel";
import { COPILOT_DRAFT_EVENT } from "@/features/copilot/draftEvent";
import { useAiStatus } from "@/features/copilot/useAiStatus";
import { copilotRewrite } from "@/lib/bff";
import type { RewriteMode } from "@crm/shared";
import {
  AiTypingBubble,
  DaySeparator,
  FailedReason,
  MessageStatus,
  MessagesSkeleton,
  isNewDay,
} from "./ChatBits";
import { NavIcon } from "@/components/NavIcons";
import Link from "next/link";
import { useLocale, useT } from "@/i18n/I18nProvider";
import { FollowUpChip } from "./FollowUpChip";
import { OriginBadge, originLabel } from "./OriginMark";
import { useAiTyping } from "./aiTyping";
import { AiWhy, sentimentLabel } from "./AiWhy";
import { CallEntry } from "@/features/calls/CallEntry";
import { useCalls } from "@/features/calls/CallProvider";
import type { CallDto } from "@crm/shared";
import type { Translator } from "@/i18n/translate";
import type { MessageDto, ReplyDraftDto } from "@crm/shared";

/**
 * Cuánto queda de la ventana de 24 h de WhatsApp. Devuelve null si ya cerró:
 * el dato estaba en la API desde siempre y no se enseñaba en ningún sitio, así
 * que el vendedor solo se enteraba cuando ya era tarde para escribir libre.
 */
function windowLeft(iso: string | null): string | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return null;
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  return hours > 0 ? `${hours} h` : `${minutes} min`;
}

/** «3 dic» (con el año si no es el actual): para situar una conversación anterior. */
function shortDay(iso: string, locale: string): string {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(locale, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}

/** Cuánto falta para el siguiente seguimiento automático, en una palabra. */
function followUpIn(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 60_000) return "<1 min";
  const days = Math.floor(ms / 86_400_000);
  if (days >= 1) return `${days} d`;
  const hours = Math.floor(ms / 3_600_000);
  return hours > 0 ? `${hours} h` : `${Math.floor(ms / 60_000)} min`;
}

export function ChatWindow({
  conversation,
  onBack,
  onCloseAndNext,
}: {
  conversation: ConversationDto;
  /** Móvil: volver a la lista. */
  onBack?: () => void;
  /** Cerrar esta conversación y abrir la siguiente de la lista. */
  onCloseAndNext?: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const queryClient = useQueryClient();
  // Por dónde llegó: el mismo símbolo que lleva su fila en la lista.
  const origin = chatOrigin(conversation);
  const [text, setText] = useState("");
  // Panel lateral (contacto / copiloto); null = cerrado.
  const [panel, setPanel] = useState<ContactPanelTab | null>(null);
  // Archivo ya subido y pendiente de enviar (se manda al pulsar Enviar).
  const [attachment, setAttachment] = useState<UploadedMedia | null>(null);
  // Archivo que se está subiendo: se enseña en cuanto se suelta, pega o elige,
  // con su avance, porque subirlo tarda y antes no se veía nada.
  const [upload, setUpload] = useState<{ file: File; loaded: number; total: number } | null>(null);
  const uploadAbort = useRef<AbortController | null>(null);
  // Miniatura local de la foto que se sube: se ve al soltarla y la conserva el
  // adjunto, así no hay hueco ni se vuelve a descargar la foto entera para
  // pintar un cuadrito. Se libera al cambiarla o al salir del chat.
  const [localPreview, setLocalPreview] = useState<string | null>(null);
  useEffect(
    () => () => {
      if (localPreview) URL.revokeObjectURL(localPreview);
    },
    [localPreview],
  );
  /** Sin adjunto (enviado o quitado): fuera también su miniatura local. */
  const clearAttachment = () => {
    setAttachment(null);
    setLocalPreview(null);
  };
  // Mensaje citado en la respuesta que se está redactando.
  const [replyTo, setReplyTo] = useState<MessageDto | null>(null);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [buttonsOpen, setButtonsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [ai, setAi] = useState<AiSuggestion | null>(null);
  // Los botones que propuso la IA: van con la respuesta salvo los que se quiten.
  const [aiOptions, setAiOptions] = useState<string[]>([]);
  // Borrador antes de que el copiloto lo reescribiera (para Deshacer).
  const [beforeRewrite, setBeforeRewrite] = useState<string | null>(null);
  const { data: aiStatus } = useAiStatus();
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // Un mensaje que propuso el copiloto de la cabecera llega al cuadro de
  // mensaje como cualquier reescritura: se puede deshacer, y enviarlo es cosa
  // de quien atiende.
  useEffect(() => {
    function onDraft(e: Event) {
      const draft = (e as CustomEvent<{ text?: unknown }>).detail?.text;
      if (typeof draft !== "string" || !draft.trim()) return;
      setBeforeRewrite(text || null);
      setText(draft);
    }
    window.addEventListener(COPILOT_DRAFT_EVENT, onDraft);
    return () => window.removeEventListener(COPILOT_DRAFT_EVENT, onDraft);
  }, [text]);

  // La cuenta atrás de la ventana se recalcula cada minuto; si no, un "quedan
  // 3 h" se queda congelado toda la tarde en la pantalla de quien no recarga.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!conversation.windowOpen) return;
    const id = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, [conversation.windowOpen]);

  /**
   * Adjunta un archivo que ya está guardado (el de una respuesta rápida), sin
   * volver a subirlo. El tamaño real no lo sabemos aquí y no hace falta: solo
   * se usa para el envío.
   */
  function attachSaved(mediaUrl: string, kind: "IMAGE" | "DOCUMENT") {
    setLocalPreview(null);
    setAttachment({
      mediaUrl,
      previewUrl: mediaSrc(mediaUrl) ?? "",
      kind,
      mimeType: kind === "IMAGE" ? "image/jpeg" : "application/octet-stream",
      size: 0,
      fileName: t("inbox.quickReplyFile"),
    });
  }

  const suggestMut = useMutation({
    mutationFn: () => suggestReply(conversation.id),
    onSuccess: (s) => {
      setAi(s);
      setAiOptions(s.options ?? []);
      if (s.suggestion) setText(s.suggestion);
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const rewriteMut = useMutation({
    mutationFn: ({ mode, language }: { mode: RewriteMode; language?: string }) =>
      copilotRewrite(conversation.id, { text, mode, language }),
    onSuccess: (r) => {
      setBeforeRewrite(text);
      setText(r.text);
    },
  });

  const { data: messages = [], isLoading } = useQuery({
    queryKey: ["messages", conversation.id],
    queryFn: () => fetchMessages(conversation.id),
  });

  const { data: agents = [] } = useQuery({
    queryKey: ["agents"],
    queryFn: fetchAgents,
  });

  // Las notas se piden siempre, no solo al abrir el panel: es lo que permite
  // que el botón lleve el número y que se vean sin tener que ir a buscarlas.
  // El borrador que dejó un asistente de IA por MCP. La clave cuelga de la de los
  // mensajes del chat, así se refresca sola con el aviso en vivo de la bandeja.
  const draftKey = ["messages", conversation.id, "reply-draft"] as const;
  const { data: replyDraft = null } = useQuery({ queryKey: draftKey, queryFn: () => fetchReplyDraft(conversation.id) });
  const dropDraft = useMutation({
    mutationFn: () => discardReplyDraft(conversation.id),
    onSuccess: () => {
      queryClient.setQueryData(draftKey, null);
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const { data: notes = [], isLoading: notesLoading } = useQuery({
    queryKey: ["notes", conversation.id],
    queryFn: () => fetchNotes(conversation.id),
  });

  // Las llamadas van en el hilo, entre los mensajes, por fecha.
  const { data: calls = [] } = useQuery({
    queryKey: ["calls", conversation.id],
    queryFn: () => fetchCalls({ conversationId: conversation.id }),
  });
  const phone = useCalls();
  // Su número, o «@usuario» si escribe con usuario de WhatsApp sin compartirlo.
  const contactPhone = phoneLabel(conversation.contact.phone, conversation.contact.waUsername);

  // Filtro del buscador: se aplica sobre lo ya cargado, sin ir al servidor.
  const searching = searchOpen && search.trim().length > 0;
  const visible = useMemo(() => {
    if (!searching) return messages;
    const q = search.trim().toLowerCase();
    return messages.filter((m) => (m.content ?? "").toLowerCase().includes(q));
  }, [messages, search, searching]);

  type TimelineItem = { kind: "msg"; m: MessageDto; at: string } | { kind: "call"; c: CallDto; at: string };
  const timeline = useMemo<TimelineItem[]>(() => {
    const items: TimelineItem[] = visible.map((m) => ({ kind: "msg", m, at: m.createdAt }));
    // Al buscar texto, el hilo deja de ser continuo: las llamadas no entran.
    if (!searching) for (const c of calls) items.push({ kind: "call", c, at: c.createdAt });
    return items.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  }, [visible, calls, searching]);
  // Una respuesta de la IA en varios mensajes cortos lleva «¿Por qué?» solo en el último.
  const lastOfRun = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of messages) if (m.aiRunId) map.set(m.aiRunId, m.id);
    return map;
  }, [messages]);

  // La IA está redactando: o la pediste tú (copilot), o el servidor avisa de
  // que el autopilot está escribiendo. Antes se adivinaba («el último mensaje
  // es del contacto») y se quedaba encendido cuando la IA decidía no contestar.
  const serverTyping = useAiTyping(conversation.id);
  const aiThinking = suggestMut.isPending || serverTyping;

  const invalidateConvs = () =>
    queryClient.invalidateQueries({ queryKey: ["conversations"] });

  // Abrir el chat (o recibir mensajes con él abierto) lo marca como leído.
  useEffect(() => {
    if ((conversation.unreadCount ?? 0) === 0) return;
    void markConversationRead(conversation.id)
      .then(invalidateConvs)
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id, conversation.unreadCount]);

  const sendMut = useMutation({
    mutationFn: async () => {
      // Con los botones de la sugerencia (2 o más), sale como mensaje con botones o lista.
      const buttons = !attachment ? cleanReplyOptions(aiOptions) : [];
      if (buttons.length) {
        await sendInteractive({ conversationId: conversation.id, body: text.trim(), ...interactiveFromOptions(buttons) });
      } else await sendMessage({
        conversationId: conversation.id,
        // Con adjunto va como IMAGE/DOCUMENT y el texto viaja de pie de foto.
        ...(replyTo ? { replyToId: replyTo.id } : {}),
        ...(attachment
          ? {
              type:
                attachment.kind === "IMAGE"
                  ? MessageType.IMAGE
                  : MessageType.DOCUMENT,
              mediaUrl: attachment.mediaUrl,
              caption: text.trim() || undefined,
            }
          : { type: MessageType.TEXT, text: text.trim() }),
      });
      // Enviar la respuesta es la aprobación: se aplican las acciones que la
      // IA dejó pendientes (etiquetar, mover de etapa…).
      if (ai?.runId && ai.pendingActions.length) {
        return resolveAiActions(conversation.id, ai.runId, true);
      }
      return null;
    },
    onSuccess: (result) => {
      setText("");
      clearAttachment();
      setReplyTo(null);
      setAi(null);
      setAiOptions([]);
      if (result?.executed.length) {
        toast.success(
          t("inbox.actionsApplied", { count: result.executed.length }),
        );
        // Las acciones tocan contacto, etiquetas y pipeline.
        queryClient.invalidateQueries({ queryKey: ["contacts"] });
        queryClient.invalidateQueries({ queryKey: ["pipeline"] });
      }
      for (const err of result?.errors ?? []) toast.error(err);
      queryClient.invalidateQueries({ queryKey: ["messages", conversation.id] });
      invalidateConvs();
    },
  });

  // Descartar la sugerencia rechaza también sus acciones pendientes.
  const discardAi = () => {
    const current = ai;
    setAi(null);
    setAiOptions([]);
    if (current?.runId && current.pendingActions.length) {
      void resolveAiActions(conversation.id, current.runId, false).catch(
        () => undefined,
      );
    }
  };

  const uploadMut = useMutation({
    mutationFn: (file: File) => {
      const ctrl = new AbortController();
      uploadAbort.current = ctrl;
      return uploadMediaWithProgress(file, {
        signal: ctrl.signal,
        onProgress: (p) => setUpload((u) => (u && u.file === file ? { ...u, loaded: p.loaded, total: p.total || u.total } : u)),
      });
    },
    onSuccess: setAttachment,
    onError: (e) => {
      setLocalPreview(null);
      // Cancelarla no es un error.
      if ((e as Error).name !== "AbortError") toast.error((e as Error).message);
    },
    onSettled: () => {
      uploadAbort.current = null;
      setUpload(null);
    },
  });

  // Al cambiar de chat, la subida a medias se cancela.
  useEffect(() => () => uploadAbort.current?.abort(), []);

  /**
   * Un archivo elegido, soltado sobre el chat o pegado. Va uno por mensaje:
   * con uno ya puesto (o subiéndose) se avisa en vez de cambiarlo sin querer.
   */
  function addFiles(files: File[]) {
    if (!files.length) return;
    if (attachment || uploadMut.isPending) return void toast.error(t("inbox.attachBusy"));
    const { file, skipped } = pickAttachment(files);
    if (!file) return void toast.error(t("inbox.attachWrongType"));
    if (skipped > 0) toast.info(t("inbox.attachOneAtATime", { name: file.name }));
    // Se ve al instante: nombre, tamaño, miniatura si es una foto y el avance.
    setLocalPreview(file.type.startsWith("image/") ? URL.createObjectURL(file) : null);
    setUpload({ file, loaded: 0, total: file.size });
    uploadMut.mutate(file);
  }

  // Arrastrando archivos sobre el chat: se enseña dónde soltarlos.
  const [dropping, setDropping] = useState(false);

  // Soltar un archivo fuera del chat (en la lista, en la cabecera) haría que
  // el navegador lo abriera y se saliera del CRM con el borrador a medias.
  useEffect(() => {
    function guard(e: DragEvent) {
      if (e.defaultPrevented || !draggingFiles(Array.from(e.dataTransfer?.types ?? []))) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
    }
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);

  const reactMut = useMutation({
    mutationFn: ({ messageId, emoji }: { messageId: string; emoji: string }) =>
      reactToMessage(messageId, emoji),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["messages", conversation.id] }),
  });

  const { data: sources = [] } = useQuery({
    queryKey: ["sources"],
    queryFn: fetchSources,
  });

  const sourceMut = useMutation({
    mutationFn: (sourceId: string | null) =>
      setContactSource(conversation.contact.id, sourceId),
    onSuccess: invalidateConvs,
  });

  const assignMut = useMutation({
    mutationFn: (agentId: string | null) =>
      assignConversation(conversation.id, agentId),
    onSuccess: invalidateConvs,
  });

  const statusMut = useMutation({
    mutationFn: (status: ConversationStatus) =>
      setConversationStatus(conversation.id, status),
    onSuccess: invalidateConvs,
  });

  const aiModeMut = useMutation({
    mutationFn: (mode: AiMode) => setAiMode(conversation.id, mode),
    onSuccess: invalidateConvs,
  });

  const cancelFollowUpMut = useMutation({
    mutationFn: () => cancelFollowUp(conversation.id),
    onSuccess: () => {
      // Activado a mano, cancelar lo apaga del todo; si no, vuelve cuando el cliente escriba.
      toast.success(t(conversation.followUpManual ? "inbox.followUpOff" : "inbox.followUpCancelled"));
      invalidateConvs();
    },
  });

  // ¿Algún agente tiene seguimientos? Sin ninguno, el botón de activarlos no
  // sirve de nada (el servidor comprueba el agente de este chat al activarlo).
  const { data: botsData } = useQuery({ queryKey: ["bots"], queryFn: fetchBots, staleTime: 60_000 });
  const followUpsReady = !!botsData?.bots.some((b) => b.isActive && b.followUps.enabled && b.followUps.steps.length > 0);
  // El agente lo paró porque el cliente dijo que no quería seguir.
  const followUpStopped = conversation.followUpStep === FOLLOW_UP_STOPPED;
  const activateFollowUpMut = useMutation({
    mutationFn: () => activateFollowUp(conversation.id),
    onSuccess: (r) => {
      if (r.followUpDueAt) toast.success(t("inbox.followUpActivated", { time: followUpIn(r.followUpDueAt) }));
      else toast.error(t("inbox.followUpActivatedNone"));
      invalidateConvs();
    },
    onError: (e) => toast.error((e as Error).message),
  });

  // Al abrir un chat, el hilo aparece ya abajo del todo (antes de pintar, sin
  // el viaje desde arriba). Con un mensaje nuevo en el mismo chat baja con
  // suavidad, pero solo si estabas abajo: si subiste a leer, no te arrastra.
  // Lo que envías tú sí baja siempre.
  const areaRef = useRef<HTMLDivElement | null>(null);
  const shownThread = useRef<string | null>(null);
  const stuckToBottom = useRef(true);
  const trackScroll = () => {
    const a = areaRef.current;
    if (a) stuckToBottom.current = a.scrollHeight - a.scrollTop - a.clientHeight < 80;
  };
  useLayoutEffect(() => {
    const a = areaRef.current;
    if (!a || isLoading) return;
    if (shownThread.current !== conversation.id) {
      shownThread.current = conversation.id;
      stuckToBottom.current = true;
      a.scrollTop = a.scrollHeight;
      return;
    }
    const last = messages[messages.length - 1];
    if (stuckToBottom.current || last?.direction === MessageDirection.OUTBOUND) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [conversation.id, isLoading, messages, calls.length, aiThinking]);
  // Una imagen que termina de cargar estira el hilo: si estabas abajo, sigues abajo.
  const keepBottomOnLoad = () => {
    const a = areaRef.current;
    if (a && stuckToBottom.current) a.scrollTop = a.scrollHeight;
  };

  // Conversaciones anteriores del mismo cliente. Tras cerrar un chat, lo
  // siguiente que escribe el cliente abre otro: sin esto, quien lo atiende no
  // ve lo que ya se habló. Al abrir llega solo el resumen (cuántas y de
  // cuándo); los mensajes se piden al desplegarlas.
  const { data: earlier = [] } = useQuery({
    queryKey: ["earlier", conversation.id],
    queryFn: () => fetchEarlierConversations(conversation.id, false),
    staleTime: 60_000,
  });
  const [showEarlier, setShowEarlier] = useState(false);
  const earlierFull = useQuery({
    queryKey: ["earlier", conversation.id, "full"],
    queryFn: () => fetchEarlierConversations(conversation.id, true),
    enabled: showEarlier,
    staleTime: 60_000,
  });
  // Lo que se despliega va encima del hilo: la vista se queda donde estaba
  // (a la misma distancia del final), como al cargar mensajes viejos.
  const fromBottom = useRef<number | null>(null);
  const toggleEarlier = () => {
    const a = areaRef.current;
    if (a) fromBottom.current = a.scrollHeight - a.scrollTop;
    setShowEarlier((v) => !v);
  };
  useLayoutEffect(() => {
    const a = areaRef.current;
    if (!a || fromBottom.current === null) return;
    if (showEarlier && !earlierFull.data) return; // aún cargando: se ajusta cuando lleguen
    a.scrollTop = a.scrollHeight - fromBottom.current;
    fromBottom.current = null;
  }, [showEarlier, earlierFull.data]);
  // El aviso de que hay anteriores aparece arriba cuando llega el resumen: abajo se sigue abajo.
  useLayoutEffect(() => {
    const a = areaRef.current;
    if (a && stuckToBottom.current) a.scrollTop = a.scrollHeight;
  }, [earlier.length]);
  const lastEarlier = earlier[earlier.length - 1];

  const left = conversation.windowOpen
    ? windowLeft(conversation.windowExpiresAt)
    : null;
  // Messenger / Instagram: sin plantillas, pero una persona puede responder
  // hasta 7 días después del último mensaje del cliente.
  const kind = conversation.channel?.kind ?? "whatsapp";
  const social = kind !== "whatsapp";
  const canReply = conversation.windowOpen || (supportsHumanAgent(kind) && humanAgentOpen(conversation.windowExpiresAt));

  // Soltar archivos sobre el chat los adjunta, como el «+». Fuera de la
  // ventana no hay cuadro de mensaje y no se acepta (el guardián de arriba
  // evita que el navegador abra el archivo). dragover llega sin parar
  // mientras se arrastra, así que también corrige un dragleave de más al
  // pasar de una burbuja a otra.
  const dropTarget: React.HTMLAttributes<HTMLDivElement> = canReply && kind !== "support"
    ? {
        onDragEnter: (e) => {
          if (!draggingFiles(Array.from(e.dataTransfer.types))) return;
          e.preventDefault();
          setDropping(true);
        },
        onDragOver: (e) => {
          if (!draggingFiles(Array.from(e.dataTransfer.types))) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          if (!dropping) setDropping(true);
        },
        onDragLeave: (e) => {
          const to = e.relatedTarget as Node | null;
          if (!to || !e.currentTarget.contains(to)) setDropping(false);
        },
        onDrop: (e) => {
          if (!draggingFiles(Array.from(e.dataTransfer.types))) return;
          e.preventDefault();
          setDropping(false);
          addFiles(Array.from(e.dataTransfer.files));
        },
      }
    : {};
  const dropBusy = !!attachment || uploadMut.isPending;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <header className="chat-header" style={chatHeader}>
        <div className="chat-header__id" style={{ display: "flex", gap: 12, minWidth: 0, alignItems: "center", flex: "1 1 220px" }}>
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              title={t("inbox.back")}
              aria-label={t("inbox.back")}
              style={toggleBtn(false)}
            >
              <NavIcon name="arrow-left" size={16} />
            </button>
          )}
          <span style={{ position: "relative", display: "inline-flex", flexShrink: 0 }}>
            <span style={avatar} aria-hidden>
              {initials(conversation.contact.name ?? contactPhone)}
            </span>
            <OriginBadge origin={origin} label={originLabel(origin, conversation.contact.form, t)} />
          </span>
          <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
            <strong style={{ fontSize: 16, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {conversation.contact.name ?? contactPhone}
            </strong>
            <span style={{ color: "var(--muted)", fontSize: 13 }}>
              {contactPhone}
            </span>
            {conversation.contact.tags.length > 0 && (
              <button
                type="button"
                className="chat-tags"
                onClick={() => setPanel("contact")}
                title={t("inbox.tags")}
              >
                {conversation.contact.tags.map((tag) => (
                  <span key={tag.name} style={tagChip(tag.color)}>
                    {tag.name}
                  </span>
                ))}
              </button>
            )}
          </div>
        </div>

        <div className="chat-header__tools" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
          {/* Seguimiento automático pendiente: se ve qué va a enviar y se puede cancelar desde aquí. */}
          {conversation.followUpDueAt && (
            <FollowUpChip
              conversationId={conversation.id}
              step={conversation.followUpStep}
              dueAt={conversation.followUpDueAt}
              label={t("inbox.followUpChip", { n: conversation.followUpStep + 1, time: followUpIn(conversation.followUpDueAt) })}
              onCancel={() => cancelFollowUpMut.mutate()}
              cancelling={cancelFollowUpMut.isPending}
            />
          )}
          {/* Sin seguimiento programado y con el cliente callado: activarlo a mano,
              aunque el chat lo lleve una persona. Si el cliente escribió último, espera
              una respuesta, no un recordatorio. Si lo paró el agente (el cliente dijo
              que no), se dice siempre: es la respuesta a «¿por qué no le escribe?». */}
          {!conversation.followUpDueAt &&
            followUpsReady &&
            conversation.status !== ConversationStatus.CLOSED &&
            (followUpStopped || !conversation.awaitingReply) && (
              <button
                type="button"
                data-follow-up={followUpStopped ? "stopped" : "off"}
                onClick={() => activateFollowUpMut.mutate()}
                disabled={activateFollowUpMut.isPending || conversation.awaitingReply}
                title={t(
                  !followUpStopped ? "inbox.followUpActivateTitle" : conversation.awaitingReply ? "inbox.followUpStoppedWaitTitle" : "inbox.followUpStoppedTitle",
                )}
                style={{
                  ...windowChip,
                  background: "transparent",
                  cursor: activateFollowUpMut.isPending ? "wait" : conversation.awaitingReply ? "default" : "pointer",
                }}
              >
                <NavIcon name="clock" size={12} />
                {t(!followUpStopped ? "inbox.followUpActivate" : conversation.awaitingReply ? "inbox.followUpStopped" : "inbox.followUpStoppedActivate")}
              </button>
            )}
          {/* Cuánto queda de la ventana de 24 h: el dato que decide si puedes
              escribir libre o solo mandar una plantilla. */}
          {left && (
            <span
              style={windowChip}
              title={t(kind === "tiktok" ? "inbox.windowOpenTitleTikTok" : social ? "inbox.windowOpenTitleSocial" : "inbox.windowOpenTitle", { time: left })}
            >
              <NavIcon name="hourglass" size={12} />
              {t("inbox.windowOpenLeft", { time: left })}
            </span>
          )}

          {/* El chat de soporte de la app lo atiende siempre una persona. */}
          {kind !== "support" && (
            <AiModeSwitch
              value={conversation.aiMode}
              paused={conversation.aiPaused}
              disabled={aiModeMut.isPending}
              onChange={(m) => aiModeMut.mutate(m)}
            />
          )}

          {/* Sin número (usuario de WhatsApp, Messenger, Instagram) no hay a dónde llamar. */}
          {isDialable(conversation.contact.phone) && (
            <button
              type="button"
              onClick={() =>
                phone.call(conversation.contact.phone, {
                  name: conversation.contact.name,
                  contactId: conversation.contact.id,
                  conversationId: conversation.id,
                })
              }
              title={t("calls.call")}
              aria-label={t("calls.call")}
              style={toggleBtn(false)}
            >
              <NavIcon name="phone" size={16} />
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setSearchOpen((v) => !v);
              setSearch("");
            }}
            title={t("inbox.searchInThread")}
            aria-label={t("inbox.searchInThread")}
            aria-pressed={searchOpen}
            style={toggleBtn(searchOpen)}
          >
            <NavIcon name="search" size={16} />
          </button>

          <select
            value={conversation.assignedAgent?.id ?? ""}
            onChange={(e) => assignMut.mutate(e.target.value || null)}
            disabled={assignMut.isPending}
            title={t("inbox.assignTo")}
            aria-label={t("inbox.assignTo")}
            style={control}
          >
            <option value="">{t("inbox.unassigned")}</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name ?? a.email}
              </option>
            ))}
          </select>

          <select
            value={conversation.status}
            onChange={(e) =>
              statusMut.mutate(e.target.value as ConversationStatus)
            }
            disabled={statusMut.isPending}
            title={t("inbox.status")}
            aria-label={t("inbox.status")}
            style={control}
          >
            <option value={ConversationStatus.OPEN}>{t("inbox.statusOpen")}</option>
            <option value={ConversationStatus.PENDING}>
              {t("inbox.statusPending")}
            </option>
            <option value={ConversationStatus.CLOSED}>
              {t("inbox.statusClosed")}
            </option>
          </select>

          {onCloseAndNext && conversation.status !== ConversationStatus.CLOSED && (
            <button
              type="button"
              onClick={onCloseAndNext}
              title={t("inbox.closeAndNext")}
              aria-label={t("inbox.closeAndNext")}
              style={{ ...toggleBtn(false), width: "auto", padding: "0 10px", gap: 6 }}
            >
              <NavIcon name="check" size={15} />
              {t("inbox.closeAndNextShort")}
            </button>
          )}

          {/* Antes decía solo "Notas" y no se sabía si había alguna sin
              abrirlo. El número lo dice de un vistazo. */}
          <button
            type="button"
            onClick={() => setPanel((p) => (p ? null : "contact"))}
            title={t("inbox.detailsHint")}
            aria-pressed={panel !== null}
            style={{ ...toggleBtn(panel !== null), width: "auto", padding: "0 10px", gap: 6 }}
          >
            <NavIcon name="note" size={15} />
            {t("inbox.details")}
            {notes.length > 0 && <span style={countBadge}>{notes.length}</span>}
          </button>
        </div>
      </header>

      <div className="chat-body">
      <div className="chat-main" {...dropTarget}>
        {dropping && canReply && (
          <div className={dropBusy ? "chat-drop chat-drop--busy" : "chat-drop"} aria-hidden data-chat-drop>
            <span className="chat-drop__icon">
              <NavIcon name={dropBusy ? "alert" : "paperclip"} size={24} />
            </span>
            <strong>{dropBusy ? t("inbox.attachTaken") : t("inbox.attachDrop")}</strong>
            <span>{dropBusy ? t("inbox.attachBusyHint") : t("inbox.attachHint")}</span>
          </div>
        )}
        {conversation.handoffAt && (
          <div className="chat-handoff" role="status" data-handoff-banner>
            <NavIcon name="bot" size={15} />
            <span className="chat-handoff__text">
              <strong>{t("inbox.handoffBanner")}</strong>
              {conversation.handoffReason && <span> · {conversation.handoffReason}</span>}
            </span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => statusMut.mutate(ConversationStatus.OPEN)}
              disabled={statusMut.isPending}
            >
              {t("inbox.handoffAttend")}
            </button>
          </div>
        )}
        {/* En autopilot sin clave de IA, el agente no responde: que se sepa aquí mismo. */}
        {conversation.aiMode === AiMode.AUTOPILOT && aiStatus && !aiStatus.ready && (
          <div className="chat-handoff" role="alert" data-ai-key-banner>
            <NavIcon name="alert" size={15} />
            <span className="chat-handoff__text">
              <strong>{t("inbox.aiNoKeyTitle")}</strong> ·{" "}
              {aiStatus.included?.exhausted ? t("inbox.aiIncludedExhaustedBody") : t("inbox.aiNoKeyBody")}
            </span>
            <Link href="/settings?tab=ai" className="btn btn-primary btn-sm">
              {aiStatus.included?.exhausted ? t("inbox.aiIncludedAction") : t("inbox.aiNoKeyAction")}
            </Link>
          </div>
        )}
      <div style={messagesArea} ref={areaRef} onScroll={trackScroll} onLoadCapture={keepBottomOnLoad}>
        {lastEarlier && (
          <>
            <button type="button" className="chat-earlier" onClick={toggleEarlier} aria-expanded={showEarlier} data-earlier>
              <NavIcon name="clock" size={13} />
              <span>
                {earlier.length === 1 ? t("inbox.earlierOne") : t("inbox.earlierMany", { n: earlier.length })} ·{" "}
                {t("inbox.earlierLast", { date: shortDay(lastEarlier.lastMessageAt ?? lastEarlier.startedAt, locale) })}
              </span>
              <strong>{showEarlier ? t("inbox.earlierHide") : t("inbox.earlierShow")}</strong>
            </button>
            {showEarlier && earlierFull.isLoading && <MessagesSkeleton />}
            {showEarlier &&
              earlierFull.data?.map((c) => {
                const from = shortDay(c.startedAt, locale);
                const to = shortDay(c.lastMessageAt ?? c.startedAt, locale);
                return (
                  <Fragment key={c.id}>
                    <div className="chat-earlier__head" data-earlier-head>
                      <span>
                        {from === to ? t("inbox.earlierHeadDay", { date: from }) : t("inbox.earlierHead", { from, to })} ·{" "}
                        {c.agentName ? t("inbox.earlierAgent", { name: c.agentName }) : t("inbox.earlierNoAgent")}
                        {c.messageCount > c.messages.length && <> · {t("inbox.earlierTruncated", { shown: c.messages.length, total: c.messageCount })}</>}
                      </span>
                    </div>
                    {c.messages.map((m) => (
                      <MessageBubble key={m.id} message={m} locale={locale} t={t} conversationId={c.id} whyRunId={null} highlight={null} readOnly />
                    ))}
                  </Fragment>
                );
              })}
            {showEarlier && earlierFull.data && (
              <div className="chat-earlier__head chat-earlier__head--now">
                <span>{t("inbox.earlierNow")}</span>
              </div>
            )}
          </>
        )}
        {isLoading && <MessagesSkeleton />}
        {!isLoading && messages.length === 0 && calls.length === 0 && (
          <div style={emptyThread}>
            <NavIcon name="message" size={28} />
            <p style={{ margin: "10px 0 0", fontWeight: 600 }}>
              {t("inbox.emptyThread")}
            </p>
            <p style={{ margin: "4px 0 0", fontSize: 13 }}>
              {t("inbox.emptyThreadHint")}
            </p>
          </div>
        )}
        {searching && visible.length === 0 && messages.length > 0 && (
          <div style={emptyThread}>
            <NavIcon name="search" size={24} />
            <p style={{ margin: "10px 0 0", fontSize: 13 }}>
              {t("inbox.noSearchMatches", { query: search.trim() })}
            </p>
          </div>
        )}
        {timeline.map((it, i) => (
          <Fragment key={it.kind === "msg" ? it.m.id : `call-${it.c.id}`}>
            {/* Sin búsqueda activa los separadores orientan; con ella
                estorbarían, porque el hilo ya no es continuo. */}
            {!searching && isNewDay(it.at, timeline[i - 1]?.at) && (
              <DaySeparator date={new Date(it.at)} />
            )}
            {it.kind === "msg" ? (
              <MessageBubble
                message={it.m}
                locale={locale}
                t={t}
                conversationId={conversation.id}
                whyRunId={it.m.aiRunId && lastOfRun.get(it.m.aiRunId) === it.m.id ? it.m.aiRunId : null}
                highlight={searching ? search.trim() : null}
                onReact={(emoji) => reactMut.mutate({ messageId: it.m.id, emoji })}
                onReply={() => setReplyTo(it.m)}
              />
            ) : (
              <CallEntry call={it.c} />
            )}
          </Fragment>
        ))}
        {aiThinking && <AiTypingBubble />}
        <div ref={bottomRef} />
      </div>

      {searchOpen && (
        <div style={searchBar}>
          <NavIcon name="search" size={15} />
          <input
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("inbox.searchPlaceholder")}
            style={searchInput}
          />
          <span style={{ fontSize: 12, color: "var(--muted)" }}>
            {search.trim()
              ? t("inbox.searchResults", {
                  shown: visible.length,
                  total: messages.length,
                })
              : messages.length === 1
                ? t("inbox.threadMessagesOne")
                : t("inbox.threadMessagesOther", { count: messages.length })}
          </span>
          <button
            onClick={() => {
              setSearchOpen(false);
              setSearch("");
            }}
            style={{ ...control, padding: "5px 7px", cursor: "pointer" }}
            title={t("common.close")}
            aria-label={t("common.close")}
          >
            <NavIcon name="x" size={14} />
          </button>
        </div>
      )}

      {ai && (
        <div style={ai.escalate ? aiBannerWarn : aiBanner}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            <NavIcon name={ai.escalate ? "alert" : "sparkles"} size={15} />
            {ai.escalate ? (
              <span>
                {t("inbox.aiEscalate")}
                {ai.escalationReason ? `: ${ai.escalationReason}` : ""}.
              </span>
            ) : (
              <span>{t("inbox.aiLoaded")}</span>
            )}
          </span>
          {ai.pendingActions.length > 0 && (
            <div style={actionsBox}>
              <strong style={{ fontSize: 12 }}>{t("inbox.aiWillApply")}</strong>
              <ul style={{ margin: "5px 0 0", paddingLeft: 18 }}>
                {ai.pendingActions.map((a) => (
                  <li key={a.id} style={{ fontSize: 12.5 }}>
                    {a.summary}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {/* Los botones que propuso: se pueden quitar uno a uno antes de enviar. */}
          {aiOptions.length > 0 && (
            <div style={actionsBox} data-ai-options>
              <strong style={{ fontSize: 12 }}>{optionsAsButtons(aiOptions) ? t("inbox.aiButtons") : t("inbox.aiButtonsList")}</strong>
              <div className="ai-options">
                {aiOptions.map((o) => (
                  <span key={o} className="ai-option" data-ai-option={o}>
                    {o}
                    <button
                      type="button"
                      onClick={() => setAiOptions((list) => list.filter((x) => x !== o))}
                      aria-label={t("inbox.aiButtonRemove", { title: o })}
                      title={t("inbox.aiButtonRemove", { title: o })}
                    >
                      <NavIcon name="x" size={11} />
                    </button>
                  </span>
                ))}
              </div>
              {aiOptions.length === 1 && <span className="ai-options__hint">{t("inbox.aiButtonsOne")}</span>}
            </div>
          )}
          <span style={{ color: "var(--muted)", fontSize: 11 }}>
            {ai.classification && (
              <>
                {ai.classification.intent} ·{" "}
                {sentimentLabel(ai.classification.sentiment, t)}
                {ai.classification.urgency === "high"
                  ? ` · ${t("inbox.aiUrgent")}`
                  : ""}{" "}
                ·{" "}
              </>
            )}
            {ai.provider}/{ai.model}
            {ai.toolsUsed.length ? ` · ${ai.toolsUsed.join(", ")}` : ""}
            {" · "}
            <button onClick={discardAi} style={discardBtn}>
              {t("inbox.aiDiscard")}
            </button>
          </span>
          {ai.runId && <AiWhy key={ai.runId} conversationId={conversation.id} runId={ai.runId} align="start" />}
        </div>
      )}

      {replyDraft && (
        <ReplyDraftBanner
          draft={replyDraft}
          canUse={canReply}
          pending={dropDraft.isPending}
          onUse={() => {
            // Pasa al cuadro de escribir: la persona lo revisa, lo cambia si quiere y lo envía ella.
            setText(replyDraft.text);
            dropDraft.mutate();
          }}
          onDiscard={() => dropDraft.mutate()}
          t={t}
        />
      )}
      {canReply ? (
        <>
        {social && !conversation.windowOpen && (
          <div style={windowClosed}>
            <span style={{ color: "var(--warning)", display: "inline-flex", flexShrink: 0 }}>
              <NavIcon name="hourglass" size={18} />
            </span>
            <div style={{ flex: 1, minWidth: 0, fontSize: 13 }}>{t("inbox.socialWindowClosedBody")}</div>
          </div>
        )}
        <Composer
          text={text}
          onTextChange={setText}
          onSend={() => sendMut.mutate()}
          sending={sendMut.isPending}
          attachment={attachment}
          onAttach={addFiles}
          onRemoveAttachment={clearAttachment}
          attachmentPreview={localPreview}
          uploading={uploadMut.isPending}
          upload={
            upload
              ? ({ fileName: upload.file.name, size: upload.file.size, preview: localPreview, ...uploadStatus(upload) } satisfies ComposerUpload)
              : null
          }
          onCancelUpload={() => uploadAbort.current?.abort()}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          contact={conversation.contact}
          onAttachSaved={attachSaved}
          onOpenTemplates={() => setTemplateOpen(true)}
          onOpenButtons={() => setButtonsOpen(true)}
          onSuggest={() => suggestMut.mutate()}
          suggesting={suggestMut.isPending}
          copilot={{
            ready: !!aiStatus?.ready,
            busy: rewriteMut.isPending,
            onRewrite: (mode, language) => rewriteMut.mutate({ mode, language }),
            canUndo: beforeRewrite !== null,
            onUndo: () => {
              if (beforeRewrite !== null) setText(beforeRewrite);
              setBeforeRewrite(null);
            },
          }}
          windowOpen={conversation.windowOpen}
          channelKind={conversation.channel?.kind ?? "whatsapp"}
        />
        </>
      ) : (
        <div style={windowClosed}>
          <span style={{ color: "var(--warning)", display: "inline-flex", flexShrink: 0 }}>
            <NavIcon name="hourglass" size={18} />
          </span>
          <div style={{ flex: 1, minWidth: 0, fontSize: 13 }}>
            {t(kind === "tiktok" ? "inbox.tiktokWindowClosedBody" : social ? "inbox.socialWindowExpiredBody" : "inbox.windowClosedBody")}
          </div>
          {!social && (
            <button
              onClick={() => setTemplateOpen(true)}
              style={sendTemplateBtn}
              type="button"
            >
              <NavIcon name="template" size={15} />
              {t("inbox.sendTemplate")}
            </button>
          )}
        </div>
      )}
      {sendMut.isError && (
        <div style={{ color: "var(--danger)", padding: "0 16px 12px", fontSize: 13 }}>
          {(sendMut.error as Error).message}
        </div>
      )}
      </div>

      {panel && (
        <ContactPanel
          conversation={conversation}
          tab={panel}
          onTab={setPanel}
          onClose={() => setPanel(null)}
          notes={notes}
          notesLoading={notesLoading}
          sources={sources}
          onSourceChange={(id) => sourceMut.mutate(id)}
          sourceSaving={sourceMut.isPending}
          onUseText={(v) => {
            setBeforeRewrite(text || null);
            setText(v);
          }}
        />
      )}
      </div>

      {templateOpen && (
        <SendTemplateDialog
          conversationId={conversation.id}
          onClose={() => setTemplateOpen(false)}
        />
      )}
      {buttonsOpen && (
        <SendButtonsDialog
          conversationId={conversation.id}
          onClose={() => setButtonsOpen(false)}
        />
      )}
    </div>
  );
}

/**
 * El borrador de respuesta que dejó un asistente de IA (por el servidor MCP),
 * justo encima de donde se escribe. No es un mensaje: nada se envía hasta que
 * una persona lo pasa al cuadro de escribir y pulsa Enviar. Con la ventana de
 * WhatsApp cerrada no se puede usar tal cual (solo cabe una plantilla): se
 * ofrece copiarlo.
 */
function ReplyDraftBanner({
  draft,
  canUse,
  pending,
  onUse,
  onDiscard,
  t,
}: {
  draft: ReplyDraftDto;
  /** Se puede escribir un mensaje libre en este chat ahora. */
  canUse: boolean;
  pending: boolean;
  onUse: () => void;
  onDiscard: () => void;
  t: Translator;
}) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(draft.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t("inbox.draftCopyFailed"));
    }
  }
  return (
    <div style={draftBox} data-reply-draft={canUse ? "usable" : "window-closed"}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
          <span style={{ color: "var(--accent-text)", display: "inline-flex" }}>
            <NavIcon name="sparkles" size={14} />
          </span>
          {t("inbox.draftTitle")}
        </strong>
        <span style={{ fontSize: 12, color: "var(--muted)" }}>{t("inbox.draftBy", { by: draft.by })}</span>
      </div>
      <div style={draftText} data-reply-draft-text>
        {draft.text}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ flex: "1 1 180px", minWidth: 0, fontSize: 12, color: "var(--muted)" }}>{t(canUse ? "inbox.draftHint" : "inbox.draftWindowClosed")}</span>
        <button type="button" className="btn btn-ghost btn-sm" disabled={pending} onClick={onDiscard} data-reply-draft-discard>
          {t("inbox.draftDiscard")}
        </button>
        {canUse ? (
          <button type="button" className="btn btn-primary btn-sm" disabled={pending} onClick={onUse} data-reply-draft-use>
            {t("inbox.draftUse")}
          </button>
        ) : (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void copy()} data-reply-draft-copy>
            {copied ? t("inbox.draftCopied") : t("inbox.draftCopy")}
          </button>
        )}
      </div>
    </div>
  );
}

const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

function MessageBubble({
  message: m,
  onReact,
  onReply,
  readOnly = false,
  highlight,
  locale,
  t,
  conversationId,
  whyRunId,
}: {
  message: MessageDto;
  onReact?: (emoji: string) => void;
  onReply?: () => void;
  /** Mensaje de una conversación anterior: se lee, pero no se cita ni se reacciona. */
  readOnly?: boolean;
  highlight: string | null;
  locale: string;
  t: Translator;
  conversationId: string;
  /** La respuesta de la IA que acaba en este mensaje: debajo, «¿Por qué?». */
  whyRunId: string | null;
}) {
  const out = m.direction === "OUTBOUND";
  const [pickerOpen, setPickerOpen] = useState(false);

  return (
    <div
      className="msg-row"
      style={{
        alignSelf: out ? "flex-end" : "flex-start",
        maxWidth: "78%",
        minWidth: 0,
        display: "flex",
        flexDirection: out ? "row-reverse" : "row",
        alignItems: "center",
        gap: 6,
        position: "relative",
      }}
    >
      <div
        style={{
          background: out ? "var(--bubble-out)" : "var(--bubble-in)",
          ...(out ? ({ "--danger": "light-dark(#a50d27, #ffc9c2)" } as React.CSSProperties) : null),
          color: "var(--text)",
          padding: "9px 14px",
          borderRadius: out ? "var(--bubble-out-r)" : "var(--bubble-in-r)",
          position: "relative",
        }}
      >
        {/* El anuncio que lo trajo, como en WhatsApp Business. */}
        {m.ad && <AdReferralCard ad={m.ad} />}
        {/* Cita: qué se está respondiendo, como en WhatsApp. */}
        {m.replyTo && (
          <div style={quotedBlock}>
            <div style={quotedWho}>
              {m.replyTo.direction === "OUTBOUND"
                ? t("inbox.you")
                : t("inbox.customer")}
            </div>
            <div style={quotedText}>
              {m.replyTo.content || m.replyTo.note || emptyMessageLabel(m.replyTo.type, t)}
            </div>
          </div>
        )}
        {m.mediaUrl && (
          <MediaBubble mediaUrl={m.mediaUrl} type={m.mediaKind ?? m.type} caption={m.content} transcript={m.transcript ?? null} />
        )}
        {!m.mediaUrl && m.mediaPurgedAt && (
          <div style={{ opacity: 0.6, fontSize: 12, fontStyle: "italic", marginBottom: m.content ? 4 : 0 }} title="Los adjuntos se guardan el tiempo que marca tu plan; el texto se conserva.">
            Adjunto eliminado por la retención del plan
          </div>
        )}
        {m.content ? (
          <MessageText text={m.content} highlight={highlight} />
        ) : (
          !m.mediaUrl && !m.mediaPurgedAt && !m.note && (
            <div style={noteText}>{emptyMessageLabel(m.type, t)}</div>
          )
        )}
        {/* Lo que explica Driony, distinto de lo que escribió el cliente. */}
        {m.note && (
          <div style={{ ...noteText, marginTop: m.content || m.mediaUrl ? 4 : 0 }}>
            <MessageText text={m.note} highlight={highlight} />
          </div>
        )}
        {m.buttons && (
          <div style={{ display: "flex", flexDirection: "column", gap: 3, marginTop: 6 }}>
            {m.buttons.map((b) => (
              <div key={b.id} style={messageButton}>
                {b.title}
              </div>
            ))}
          </div>
        )}
        <div style={metaRow(out)}>
          <span style={{ fontSize: 10.5, color: "var(--muted)" }}>
            {new Date(m.createdAt).toLocaleTimeString(locale, {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
          {out && <MessageStatus status={m.status} author={m.author} reason={m.failedReason ?? null} />}
        </div>
        {out && m.status === "FAILED" && <FailedReason reason={m.failedReason ?? null} />}
        {whyRunId && <AiWhy conversationId={conversationId} runId={whyRunId} />}
        {m.reaction && (
          <span
            style={{
              position: "absolute",
              bottom: -10,
              [out ? "left" : "right"]: 8,
              background: "var(--field)",
              border: "1px solid var(--border)",
              borderRadius: 999,
              padding: "0 5px",
              fontSize: 13,
              lineHeight: "18px",
            }}
          >
            {m.reaction}
          </span>
        )}
      </div>

      {/* Acciones del mensaje. Citar ya estaba hecho de punta a punta —el
          cuadro de abajo sabe mostrar la cita y el envío manda replyToId—
          pero no había ningún botón que lo disparara: la función existía y
          era inalcanzable. */}
      {!readOnly && (
      <div className="msg-actions" style={{ display: "flex", gap: 4 }}>
        <button
          className="msg-action"
          onClick={onReply}
          title={t("inbox.reply")}
          aria-label={t("inbox.reply")}
        >
          <NavIcon name="reply" size={13} />
        </button>
        <button
          className="msg-action"
          onClick={() => setPickerOpen((v) => !v)}
          title={t("inbox.react")}
          aria-label={t("inbox.react")}
        >
          <NavIcon name="smile" size={13} />
        </button>
      </div>
      )}

      {pickerOpen && (
        <>
          <div style={pickerBackdrop} onClick={() => setPickerOpen(false)} />
          <div style={emojiPicker}>
            {REACTIONS.map((e) => (
              <button
                key={e}
                onClick={() => {
                  onReact?.(m.reaction === e ? "" : e);
                  setPickerOpen(false);
                }}
                style={{
                  ...emojiBtn,
                  background: m.reaction === e ? "var(--accent-soft)" : "transparent",
                }}
              >
                {e}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

const pickerBackdrop: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 4,
};

const emojiPicker: React.CSSProperties = {
  position: "absolute",
  top: -42,
  display: "flex",
  gap: 2,
  background: "var(--field)",
  border: "1px solid var(--border)",
  borderRadius: 999,
  padding: "4px 6px",
  zIndex: 5,
  boxShadow: "var(--shadow-overlay)",
};

const emojiBtn: React.CSSProperties = {
  background: "transparent",
  border: "none",
  cursor: "pointer",
  fontSize: 18,
  padding: "2px 3px",
  borderRadius: 6,
};

function tagChip(color: string | null): React.CSSProperties {
  const bg =
    color && /^#?[0-9a-fA-F]{3,8}$/.test(color)
      ? color.startsWith("#")
        ? color
        : `#${color}`
      : "#2c4b7a";
  return {
    fontSize: 11,
    padding: "1px 8px",
    borderRadius: 999,
    background: bg,
    color: readableInk(bg),
  };
}

const chatHeader: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12,
  padding: "12px 16px",
  background: "var(--panel)",
  borderBottom: "1px solid var(--border)",
};

const control: React.CSSProperties = {
  height: 32,
  padding: "0 8px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "var(--field)",
  color: "var(--text)",
  fontSize: 13,
};

// Botón que se queda encendido mientras su panel está abierto: el estado del
// panel se ve en el botón que lo abrió, no hay que buscarlo en la pantalla.
function toggleBtn(active: boolean): React.CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    height: 32,
    width: 32,
    borderRadius: "var(--r-sm)",
    border: `1px solid ${active ? "var(--accent-edge)" : "var(--border)"}`,
    background: active ? "var(--accent-soft)" : "var(--field)",
    color: active ? "var(--accent-text)" : "var(--muted)",
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    transition: "color 150ms, background 150ms, border-color 150ms",
  };
}

const countBadge: React.CSSProperties = {
  minWidth: 17,
  height: 17,
  padding: "0 5px",
  borderRadius: 999,
  background: "var(--accent)",
  color: "var(--accent-ink)",
  fontSize: 10.5,
  fontWeight: 700,
  display: "inline-grid",
  placeItems: "center",
};

const windowChip: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 5,
  height: 32,
  padding: "0 10px",
  borderRadius: 999,
  border: "1px solid var(--border)",
  color: "var(--muted)",
  fontSize: 11.5,
  fontWeight: 600,
  whiteSpace: "nowrap",
};

const messagesArea: React.CSSProperties = {
  flex: 1,
  overflowY: "auto",
  padding: 16,
  display: "flex",
  flexDirection: "column",
  gap: 8,
};

const messageButton: React.CSSProperties = {
  background: "rgb(var(--mist-rgb) / 0.08)",
  color: "var(--accent-text)",
  textAlign: "center",
  borderRadius: "var(--r-sm)",
  padding: "6px 8px",
  fontSize: 12.5,
};

const sendTemplateBtn: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 7,
  flexShrink: 0,
  padding: "9px 14px",
  borderRadius: "var(--r-sm)",
  border: "none",
  background: "var(--accent)",
  color: "var(--accent-ink)",
  fontWeight: 600,
  cursor: "pointer",
};

// El borrador de un asistente de IA, justo encima del cuadro de escribir.
const draftBox: React.CSSProperties = {
  display: "grid",
  gap: 8,
  padding: "12px 16px",
  borderTop: "1px solid var(--border)",
  background: "linear-gradient(var(--accent-soft), var(--accent-soft)), var(--panel)",
};
const draftText: React.CSSProperties = {
  maxHeight: 160,
  overflowY: "auto",
  padding: "8px 10px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "var(--panel)",
  fontSize: 13.5,
  lineHeight: 1.5,
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
};

const windowClosed: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  padding: 16,
  borderTop: "1px solid var(--border)",
  background: "linear-gradient(var(--warning-soft), var(--warning-soft)), var(--panel)",
  color: "var(--text)",
};

// Iniciales del contacto: identidad sin pedir foto a nadie.
function initials(value: string): string {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  }
  const clean = value.replace(/\D/g, "");
  return (clean.slice(-2) || value.slice(0, 2)).toUpperCase();
}

const avatar: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: 40,
  height: 40,
  flexShrink: 0,
  borderRadius: "50%",
  background: "var(--accent-soft)",
  color: "var(--accent-text)",
  fontSize: 14,
  fontWeight: 700,
  letterSpacing: "0.01em",
};

const searchBar: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 9,
  padding: "8px 16px",
  borderBottom: "1px solid var(--border)",
  background: "var(--panel)",
  color: "var(--muted)",
};

const searchInput: React.CSSProperties = {
  flex: 1,
  padding: "6px 0",
  border: "none",
  background: "transparent",
  color: "var(--text)",
  fontSize: 13.5,
  outline: "none",
};

const emptyThread: React.CSSProperties = {
  margin: "auto",
  textAlign: "center",
  color: "var(--muted)",
  padding: 24,
};

// Cita dentro de la burbuja: barra de acento a la izquierda y texto apagado.
const noteText: React.CSSProperties = {
  color: "var(--muted)",
  fontSize: 13,
  lineHeight: 1.45,
};

const quotedBlock: React.CSSProperties = {
  borderLeft: "3px solid var(--accent-edge)",
  paddingLeft: 8,
  marginBottom: 6,
  opacity: 0.85,
};

const quotedWho: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  color: "var(--accent-text)",
};

const quotedText: React.CSSProperties = {
  fontSize: 12.5,
  color: "var(--muted)",
  display: "-webkit-box",
  WebkitLineClamp: 2,
  WebkitBoxOrient: "vertical",
  overflow: "hidden",
};

function metaRow(out: boolean): React.CSSProperties {
  return {
    display: "flex",
    alignItems: "center",
    gap: 6,
    justifyContent: out ? "flex-end" : "flex-start",
    marginTop: 3,
  };
}

const aiBanner: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  flexWrap: "wrap",
  gap: 12,
  padding: "8px 16px",
  borderTop: "1px solid var(--border)",
  background: "linear-gradient(var(--accent-soft), var(--accent-soft)), var(--panel)",
  color: "var(--accent-text)",
  fontSize: 13,
};

// Ocupa toda la fila del banner (que es flex) para quedar bajo el texto.
const actionsBox: React.CSSProperties = {
  flexBasis: "100%",
  order: 3,
  padding: "8px 10px",
  borderRadius: "var(--r-sm)",
  background: "rgb(var(--mist-rgb) / 0.05)",
  border: "1px solid var(--border)",
  color: "var(--text)",
};

const discardBtn: React.CSSProperties = {
  border: "none",
  background: "transparent",
  color: "var(--muted)",
  cursor: "pointer",
  fontSize: 11,
  textDecoration: "underline",
  padding: 0,
};

const aiBannerWarn: React.CSSProperties = {
  ...aiBanner,
  background: "linear-gradient(var(--warning-soft), var(--warning-soft)), var(--panel)",
  color: "var(--warning)",
};
