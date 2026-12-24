"use client";

import { isValidElement, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AdminCopilotReply, CopilotChoice, CopilotProposal } from "@crm/shared";
import { askAdminCopilot } from "@/lib/bff";
import { NavIcon } from "@/components/NavIcons";
import { useRealtimeCtx } from "@/components/RealtimeProvider";
import { useT } from "@/i18n/I18nProvider";
import type { MessageKey } from "@/i18n/translate";
import { CopilotActionsCard, CopilotChoices, cardNote, cardSettled, newCard, type CardState } from "./CopilotActions";
import { COPILOT_DRAFT_EVENT } from "./draftEvent";
import { useAiStatus } from "./useAiStatus";
import { clock, useCopilotMic, useCopilotSpeaker, useVoicePref, useVoiceView } from "./voice";
import { VoiceStage, type VoicePhase } from "./VoiceStage";

type Turn = {
  role: "user" | "assistant";
  content: string;
  /** Lo que se ve en vez de `content`: al elegir una opción se enseña el nombre y viaja también su chat. */
  shown?: string;
  /** Lo que consultó para responder (documentos, datos de la cuenta). */
  consulted?: string[];
  /** Lo que propone hacer y cómo va su tarjeta (confirmada, cancelada, deshecha). */
  actions?: CopilotProposal[];
  card?: CardState;
  /** Cuando duda entre varios: las opciones, para responder con un toque. */
  choices?: CopilotChoice[];
  simulated?: boolean;
  /** Un error al preguntar: se enseña, pero no viaja como historial. */
  failed?: boolean;
};

// AppShell se monta de nuevo con cada pantalla: el hilo y si estaba abierto
// se guardan en la pestaña para que navegar desde un enlace no lo borre.
const STORE = "driony.adminCopilot";
const MAX_TURNS = 40;
/** Hablando sin tocar nada, tras tantas respuestas seguidas la voz queda en pausa: un micrófono
 *  olvidado junto a una tele no se come los tokens del plan. Tocar «Hablar» lo reinicia. */
const TALK_MAX_TURNS = 10;
/** Los bloques ```mensaje de una respuesta son mensajes para el cliente, listos para enviar. */
const DRAFT_LANG = "language-mensaje";

/** Con qué empezar, según quién pregunta: un vendedor vende; un administrador, además, configura. */
const EXAMPLES: Record<"admin" | "seller", readonly MessageKey[]> = {
  seller: ["adminCopilot.exToday", "adminCopilot.exDrafts", "adminCopilot.exStalled", "adminCopilot.exMonth", "adminCopilot.exWindow"],
  admin: ["adminCopilot.exTeamToday", "adminCopilot.exDrafts", "adminCopilot.exTeamMonth", "adminCopilot.exProblems", "adminCopilot.exSetup"],
};

/**
 * La conversación por voz al cambiar de pantalla: prendida y escuchando, o
 * prendida en pausa. Vive en memoria, no en la pestaña: cambiar de pantalla
 * dentro de la app la conserva (el panel se monta de nuevo y la retoma), pero
 * recargar la página la apaga: un micrófono no se abre solo al cargar.
 */
let keptTalk: "on" | "paused" | null = null;

function load(): { open: boolean; turns: Turn[] } | null {
  try {
    const raw = sessionStorage.getItem(STORE);
    if (!raw) return null;
    const s = JSON.parse(raw) as { open?: unknown; turns?: unknown };
    return {
      open: s.open === true,
      turns: Array.isArray(s.turns) ? (s.turns as Turn[]).slice(-MAX_TURNS) : [],
    };
  } catch {
    return null;
  }
}

/**
 * Lo que la última respuesta deja por hacer en la pantalla: confirmar su
 * tarjeta o elegir una opción. Mientras siga pendiente, la voz espera.
 */
function needOf(turns: Turn[]): "card" | "choice" | null {
  const last = turns[turns.length - 1];
  if (last?.role !== "assistant" || last.failed) return null;
  if (last.actions?.length && last.card && !cardSettled(last.card)) return "card";
  return last.choices?.length ? "choice" : null;
}

function save(state: { open: boolean; turns: Turn[] }) {
  try {
    sessionStorage.setItem(STORE, JSON.stringify(state));
  } catch {
    /* sin almacenamiento (modo privado): el hilo dura lo que la pantalla */
  }
}

/** Lo que se quita sigue un momento en pantalla (para desvanecerse); lo que llega, al instante. */
function useLinger<T extends string>(value: T | null, ms: number): { value: T | null; leaving: boolean } {
  const [kept, setKept] = useState<T | null>(value);
  useEffect(() => {
    if (value !== null) {
      setKept(value);
      return;
    }
    const id = window.setTimeout(() => setKept(null), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return { value: value ?? kept, leaving: value === null && kept !== null };
}

function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/**
 * El Copiloto: el botón de la cabecera y su panel lateral, para todo el
 * equipo. Ayuda a vender (a quién atender, qué responder, cómo va el mes) y a
 * usar Driony; al administrador, además, a configurarlo. No cambia nada por su
 * cuenta: lo que propone hacer sale en una tarjeta que la persona confirma, y
 * lo que escribe para el cliente va como borrador que envía la persona.
 *
 * El panel va en un portal: la cabecera lleva backdrop-filter, que haría de
 * contenedor de un `position: fixed` y lo recortaría a su altura.
 */
export function AdminCopilot({ role }: { role?: string }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: ai } = useAiStatus();
  // El chat abierto en la bandeja: «este cliente» para el copiloto, y adonde va un borrador.
  const { openConversation } = useRealtimeCtx();
  const kind = role === "ADMIN" ? "admin" : "seller";
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const thread = useRef<HTMLDivElement>(null);
  const aside = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // El hilo de ahora mismo, para lo que se decide fuera de un render (al terminar de hablar).
  const latest = useRef<Turn[]>([]);
  latest.current = turns;
  // La voz venía prendida de la pantalla anterior: se retoma al montar.
  const wake = useRef<"on" | "paused" | null>(null);
  // La tarjeta que espera confirmación (la de la última respuesta): Enter, con el cuadro vacío, la confirma.
  const confirmCard = useRef<(() => void) | null>(null);

  useEffect(() => {
    const saved = load();
    if (saved) {
      setOpen(saved.open);
      setTurns(saved.turns);
    }
    if (keptTalk) wake.current = keptTalk;
    setMounted(true);
  }, []);

  useEffect(() => {
    if (mounted) save({ open, turns });
  }, [mounted, open, turns]);

  // La voz: se le habla y, si se le habló, responde en voz alta (salvo que se apague).
  const speaker = useCopilotSpeaker();
  const [voiceOn, setVoiceOn] = useVoicePref();
  // Lo que dice en voz alta (los subtítulos).
  const [spoken, setSpoken] = useState("");
  // La conversación por voz: prendida desde que se toca el micrófono hasta que se cierra.
  // Mientras dura, la escena no se quita: escucha, responde y vuelve a escuchar sola.
  const [talkOn, setTalkOnState] = useState(false);
  const talkLive = useRef(false);
  const setTalkOn = useCallback((on: boolean) => {
    talkLive.current = on;
    setTalkOnState(on);
  }, []);
  // En pausa: sigue prendida, con el micrófono descansando hasta que se toque «Hablar».
  const [standby, setStandby] = useState(false);
  // En pausa porque la respuesta dejó algo por hacer en la pantalla (confirmar la tarjeta, elegir
  // una opción): al hacerlo, la conversación sigue sola.
  const [awaits, setAwaits] = useState<"card" | "choice" | null>(null);
  // Cómo se ve: en su cápsula (lo normal, sin tapar la app) o a toda la pantalla si la persona la
  // agrandó. `small`: en esta conversación volvió a la cápsula porque algo pedía ver la pantalla.
  const [viewPref, setViewPref] = useVoiceView();
  const [small, setSmall] = useState(false);
  const big = viewPref === "full" && !small && !awaits;
  // Retomada al cambiar de pantalla: aparece ya puesta, sin animación de entrada.
  const [resumed, setResumed] = useState(false);
  // Lo último que salió mal al escuchar («No se oyó nada…»): se dice en la escena, sin cerrarla.
  const [stageNote, setStageNote] = useState<string | null>(null);
  // De esta conversación: respuestas seguidas sin tocar nada, fallos seguidos al escuchar, si hay
  // una pregunta en camino (lo que calle al altavoz no debe abrir el micrófono) y si ya hay permiso.
  const talk = useRef({ turns: 0, misses: 0, asking: false, granted: false });

  useEffect(() => {
    if (mounted) keptTalk = talkOn ? (standby ? "paused" : "on") : null;
  }, [mounted, talkOn, standby]);

  const ask = useMutation({
    mutationFn: ({ history, spoken }: { history: Turn[]; spoken?: boolean }) =>
      askAdminCopilot({
        messages: history
          .filter((h) => !h.failed)
          .slice(-MAX_TURNS)
          // Con cada respuesta va lo que pasó con su tarjeta: que no vuelva a proponer lo ya hecho.
          .map((h) => ({ role: h.role, content: `${h.content.slice(0, 7800)}${h.role === "assistant" && h.actions?.length ? cardNote(h.card) : ""}` })),
        path: `${window.location.pathname}${window.location.search}`,
        ...(openConversation ? { conversationId: openConversation } : {}),
        timeZone: browserTimeZone(),
        ...(spoken ? { spoken: true } : {}),
      }),
    onSuccess: (r: AdminCopilotReply, vars) => {
      if (vars.spoken) {
        talk.current.asking = false;
        if (talkLive.current && r.speech && voiceOn) {
          // Una tarjeta que confirmar u opciones que elegir se hacen en la pantalla: si estaba a
          // toda pantalla, vuelve a la cápsula para que se vean mientras lo dice.
          if (r.actions?.length || r.choices?.length) setSmall(true);
          setSpoken(r.speech);
          void speaker.speak(r.speech);
        } else {
          // Con la voz silenciada, o cerrada mientras pensaba: la respuesta llega escrita. Si la
          // conversación seguía prendida con el panel cerrado, se abre para que se lea.
          if (talkLive.current) setOpen(true);
          setTalkOn(false);
        }
      }
      setTurns((prev) => [
        ...prev,
        {
          role: "assistant",
          content: r.reply,
          consulted: r.consulted,
          simulated: r.provider === "fake",
          ...(r.actions?.length ? { actions: r.actions, card: newCard(r.actions.length) } : {}),
          ...(r.choices?.length ? { choices: r.choices } : {}),
        },
      ]);
      // Cada pregunta gasta tokens: el medidor de la cabecera cambió.
      void queryClient.invalidateQueries({ queryKey: ["ai-status"] });
    },
    onError: (e, vars) => {
      if (vars.spoken) {
        talk.current.asking = false;
        // El error queda escrito en el panel: que se vea.
        if (talkLive.current) setOpen(true);
        setTalkOn(false);
      }
      setTurns((prev) => [...prev, { role: "assistant", content: (e as Error).message, failed: true }]);
    },
  });

  useEffect(() => {
    const el = thread.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [turns, ask.isPending, open]);

  useEffect(() => {
    if (open && mounted) input.current?.focus();
  }, [open, mounted]);

  function close() {
    // Con la conversación por voz prendida, cerrar el panel no la apaga: sigue en su cápsula.
    if (!talkLive.current) {
      speaker.stop();
      mic.cancel();
    }
    setOpen(false);
    trigger.current?.focus();
  }

  // `heard`: llegó por el micrófono. Con la conversación por voz prendida, lo que se escribe o se
  // elige con un toque es un turno más de ella: también se responde hablando.
  function send(text: string, opts: { shown?: string; heard?: boolean } = {}) {
    const q = text.trim();
    if (!q || ask.isPending) return;
    const aloud = talkLive.current;
    if (aloud) {
      // Lo que el micrófono estuviera oyendo ya no se envía; y al callar al altavoz no se reabre.
      if (!opts.heard) mic.cancel();
      talk.current.asking = true;
      setStandby(false);
      setAwaits(null);
      setStageNote(null);
    }
    speaker.stop();
    const next: Turn[] = [...turns.filter((h) => !h.failed), { role: "user", content: q, ...(opts.shown ? { shown: opts.shown } : {}) }];
    setTurns(next);
    setDraft("");
    if (input.current) input.current.style.height = "";
    ask.mutate({ history: next, ...(aloud ? { spoken: true } : {}) });
  }

  // Lo dicho al micrófono se pregunta tal cual: lo que proponga hacer se confirma en la tarjeta.
  const mic = useCopilotMic(
    (text) => {
      talk.current.misses = 0;
      setStageNote(null);
      send(text, { heard: true });
    },
    {
      denied: t("adminCopilot.micDenied"),
      none: t("adminCopilot.micNone"),
      empty: t("adminCopilot.micEmpty"),
      silent: t("adminCopilot.micSilent"),
    },
    // Con la voz encendida va a responder hablando: que la vaya conectando mientras pasa esto a texto.
    voiceOn,
  );
  const recording = mic.state.kind === "recording";
  const micBusy = mic.state.kind === "asking" || mic.state.kind === "working";
  const micButton = useRef<HTMLButtonElement>(null);
  const stageSend = useRef<HTMLButtonElement>(null);
  const stageTalk = useRef<HTMLButtonElement>(null);
  const startMic = mic.start;
  const clearMicError = mic.clearError;

  // La voz está en pantalla (en su cápsula, o a toda pantalla) mientras la conversación está prendida.
  const thinkingAloud = ask.isPending && ask.variables?.spoken === true;
  const livePhase: VoicePhase | null = !talkOn
    ? null
    : standby
      ? "paused"
      : mic.state.kind === "working" || thinkingAloud || speaker.talk === "loading"
        ? "thinking"
        : speaker.talk === "playing"
          ? "speaking"
          : mic.state.kind === "asking" && !talk.current.granted
            ? "waiting"
            : // Entre turnos (termina de hablar y el micrófono se abre) ya «escucha»: sin parpadeos.
              "listening";
  const stage = useLinger(livePhase, 240);
  const stageOn = livePhase !== null;

  // Al terminar de hablar (o al interrumpirlo) vuelve a escuchar: la conversación sigue sola.
  const voiced = useRef<"no" | "loading" | "playing">("no");
  useEffect(() => {
    if (speaker.talk !== "off") {
      voiced.current = speaker.talk;
      return;
    }
    const was = voiced.current;
    voiced.current = "no";
    if (was === "no" || !talkLive.current) return;
    // Lo calló otra pregunta (escrita, o una opción elegida): su respuesta ya viene en camino.
    if (talk.current.asking) return;
    // Si no llegó a sonar (sin voz del servidor ni del aparato), la voz se quita y queda la respuesta escrita.
    if (was !== "playing") {
      setTalkOn(false);
      setOpen(true);
      return;
    }
    // Lo dicho deja algo por hacer en la pantalla (confirmar la tarjeta, elegir una opción): el
    // micrófono descansa hasta que se haga. Confirmar es siempre con un toque, nunca con la voz.
    const need = needOf(latest.current);
    if (need) {
      setAwaits(need);
      setStandby(true);
    } else if (++talk.current.turns >= TALK_MAX_TURNS) setStandby(true);
    else void startMic();
  }, [speaker.talk, setTalkOn, startMic]);

  // Confirmada la tarjeta (o cancelada), la conversación sigue sola: vuelve a escuchar.
  const asking = ask.isPending;
  useEffect(() => {
    if (!awaits || !talkLive.current || needOf(turns)) return;
    setAwaits(null);
    setStandby(false);
    if (!talk.current.asking && !asking) void startMic();
  }, [turns, awaits, asking, startMic]);

  // Lo que sale mal al escuchar no apaga la conversación: lo dice en la escena y vuelve a
  // escuchar; a la segunda seguida, o si nadie habla, queda en pausa. Sin permiso o sin
  // micrófono sí se quita, y el aviso queda en el panel.
  useEffect(() => {
    if (mic.state.kind !== "error" || !talkLive.current) return;
    const { why, message } = mic.state;
    if (why === "denied" || why === "none") {
      setTalkOn(false);
      // El aviso de por qué está en el panel: que se vea.
      setOpen(true);
      return;
    }
    clearMicError();
    if (why === "quiet") {
      setStageNote(null);
      setStandby(true);
      return;
    }
    setStageNote(message);
    if (++talk.current.misses >= 2) setStandby(true);
    else void startMic();
  }, [mic.state, setTalkOn, clearMicError, startMic]);

  // Prender (o retomar) la conversación por voz. Siempre dentro de un toque.
  function startTalking() {
    speaker.stop();
    talk.current.turns = 0;
    talk.current.misses = 0;
    talk.current.asking = false;
    setStageNote(null);
    setStandby(false);
    setAwaits(null);
    setSmall(false);
    setResumed(false);
    setTalkOn(true);
    // Dentro de este toque: el navegador deja sonar después las respuestas.
    if (voiceOn) speaker.unlock();
    void mic.start();
  }

  // Apagarla: a medio escuchar no envía nada; pensando, la respuesta llega escrita y sin
  // voz; hablando, se calla.
  function closeVoice() {
    setTalkOn(false);
    setStandby(false);
    setAwaits(null);
    setStageNote(null);
    // Siempre: el micrófono puede estar abriéndose en este instante (aún no «graba»).
    mic.cancel();
    speaker.stop();
  }
  const closeVoiceNow = useRef(closeVoice);
  closeVoiceNow.current = closeVoice;

  // A toda pantalla el foco es de la escena: grabando va a «Enviar ya» (Enter o espacio envían) y
  // en pausa, a «Hablar»; Escape la apaga esté donde esté el foco. En cápsula el foco no se toca
  // (la persona puede estar escribiendo en la app) y Escape la apaga solo si el foco está en ella,
  // en el panel o en ningún sitio: dentro de la app, Escape es de la app. Al acabar, el foco
  // vuelve al cuadro de escribir si no está en otra parte de la app.
  useEffect(() => {
    if (recording) talk.current.granted = true;
    if (stageOn) {
      if (!big) return;
      if (recording) stageSend.current?.focus();
      else if (standby) stageTalk.current?.focus();
      return;
    }
    const at = document.activeElement;
    const elsewhere = !!at && at !== document.body && !aside.current?.contains(at);
    // En un celular, enfocar el cuadro abriría el teclado encima de la respuesta.
    if (!micBusy && open && !elsewhere && !window.matchMedia?.("(pointer: coarse)").matches) input.current?.focus();
  }, [recording, standby, stageOn, big, micBusy, open]);
  useEffect(() => {
    if (!stageOn) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const at = e.target instanceof Element ? e.target : null;
      if (big || !at || at === document.body || at.closest(".voice-stage") || aside.current?.contains(at)) closeVoiceNow.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [stageOn, big]);

  // Al cambiar de pantalla la app se monta de nuevo: si la voz venía prendida, sigue prendida
  // (ya hubo un toque en esta página: el navegador deja abrir el micrófono y sonar).
  const micReady = mic.supported;
  const startTalkingNow = useRef(startTalking);
  startTalkingNow.current = startTalking;
  useEffect(() => {
    if (!mounted || !micReady || !wake.current) return;
    const kept = wake.current;
    wake.current = null;
    talk.current.granted = true;
    if (kept === "paused") {
      // Estaba en pausa (o esperando una tarjeta): vuelve en pausa, sin abrir el micrófono.
      talk.current.turns = 0;
      talk.current.misses = 0;
      setAwaits(needOf(latest.current));
      setStandby(true);
      setTalkOn(true);
    } else startTalkingNow.current();
    setResumed(true);
  }, [mounted, micReady, setTalkOn]);

  function toggleMic() {
    if (recording) return mic.stop();
    if (micBusy || ask.isPending) return;
    startTalking();
  }

  // Reintentar: la última pregunta sin respuesta (falló, o se navegó antes de que llegara).
  function retry() {
    const next = turns.filter((h) => !h.failed);
    setTurns(next);
    ask.mutate({ history: next });
  }

  // En el móvil el panel tapa la pantalla: al seguir un enlace se cierra para verla.
  function onNavigate() {
    if (window.matchMedia("(max-width: 640px)").matches) setOpen(false);
  }

  // El borrador pasa al cuadro de mensaje del chat abierto; enviarlo es cosa de la persona.
  function sendToChat(text: string) {
    window.dispatchEvent(new CustomEvent(COPILOT_DRAFT_EVENT, { detail: { text } }));
    onNavigate();
  }

  const last = turns[turns.length - 1];
  const unanswered = !ask.isPending && last?.role === "user";
  // Con un chat abierto, lo primero que se ofrece es ayudar con ese cliente.
  const examples: readonly MessageKey[] = openConversation
    ? ["adminCopilot.exThisChat", "adminCopilot.exThisChatNote", ...EXAMPLES[kind].slice(0, 3)]
    : EXAMPLES[kind];
  const usesKey = ai?.source === "own" || ai?.source === "platform";

  // Lo que dice la escena de la voz en cada estado.
  const heard = [...turns].reverse().find((h) => h.role === "user");
  const stageStatus =
    stage.value === "waiting"
      ? t("adminCopilot.micAsking")
      : stage.value === "listening"
        ? t("adminCopilot.micListening")
        : stage.value === "thinking"
          ? t(mic.state.kind === "working" ? "adminCopilot.micWorking" : speaker.talk === "loading" ? "adminCopilot.voicePreparing" : "adminCopilot.thinking")
          : stage.value === "paused"
            ? t(awaits === "card" ? "adminCopilot.voiceAwaitCard" : awaits === "choice" ? "adminCopilot.voiceAwaitChoice" : "adminCopilot.voiceStandby")
            : undefined;
  // Si algo salió mal al escuchar, la ayuda lo dice («No se oyó nada…») en vez de la de siempre.
  const stageHint =
    stage.value === "listening"
      ? (stageNote ?? t(mic.auto ? "adminCopilot.voiceListenHint" : "adminCopilot.voiceListenHintManual"))
      : stage.value === "paused"
        ? (stageNote ?? t(awaits === "card" ? "adminCopilot.voiceAwaitCardHint" : awaits === "choice" ? "adminCopilot.voiceAwaitChoiceHint" : "adminCopilot.voiceStandbyHint"))
        : undefined;

  // Con el panel cerrado, lo que la última respuesta deja por hacer va debajo de la cápsula: la
  // tarjeta que confirmar (y, ya hecha, su «Deshacer») o las opciones que elegir.
  const lastAt = turns.length - 1;
  const dockCard =
    !open && !big && last?.role === "assistant" && !last.failed ? (
      last.actions?.length && last.card ? (
        <CopilotActionsCard
          proposals={last.actions}
          card={last.card}
          onChange={(card) => setTurns((prev) => prev.map((x, k) => (k === lastAt ? { ...x, card } : x)))}
          onNavigate={onNavigate}
        />
      ) : last.choices?.length ? (
        <CopilotChoices choices={last.choices} disabled={ask.isPending} onPick={(c) => send(c.send, { shown: c.label })} />
      ) : null
    ) : null;

  // La voz en pantalla: va en su propio portal, así sigue ahí con el panel cerrado.
  const voice = stage.value ? (
    <VoiceStage
      phase={stage.value}
      leaving={stage.leaving}
      view={big ? "full" : "dock"}
      beside={open}
      anchor={() => trigger.current?.closest("header") ?? null}
      settled={resumed}
      level={stage.value === "listening" ? mic.level : stage.value === "speaking" ? speaker.level : undefined}
      quiet={mic.quiet}
      label={t("adminCopilot.voiceTitle")}
      closeLabel={t("adminCopilot.voiceClose")}
      onClose={closeVoice}
      viewLabel={t(big ? "adminCopilot.voiceShrink" : "adminCopilot.voiceExpand")}
      // Con algo por confirmar o elegir en la pantalla, taparla no ayuda: no se ofrece agrandar.
      onToggleView={
        awaits
          ? undefined
          : () => {
              if (big) return setViewPref("dock");
              setSmall(false);
              setViewPref("full");
            }
      }
      status={stageStatus}
      hint={stageHint}
      heard={stage.value === "thinking" && mic.state.kind !== "working" ? heard?.shown ?? heard?.content : undefined}
      said={stage.value === "speaking" ? spoken : undefined}
      progress={speaker.progress}
      card={dockCard}
    >
      {big && (stage.value === "listening" || stage.value === "paused") && (
        <button type="button" className="voice-btn" data-voice-end onClick={closeVoice}>
          {t("adminCopilot.voiceEnd")}
        </button>
      )}
      {stage.value === "listening" && (
        <>
          {big && <span className="voice-stage__time">{clock(recording ? mic.elapsed : 0)}</span>}
          <button ref={stageSend} type="button" className="voice-btn voice-btn--go" data-voice-send disabled={!recording} onClick={mic.stop}>
            <NavIcon name="send" size={15} />
            {t("adminCopilot.voiceSendNow")}
          </button>
        </>
      )}
      {stage.value === "paused" && (
        <button ref={stageTalk} type="button" className="voice-btn voice-btn--go" data-voice-talk onClick={startTalking}>
          <NavIcon name="mic" size={15} />
          {t("adminCopilot.voiceTalk")}
        </button>
      )}
      {stage.value === "speaking" && (
        <>
          {(big || !open) && (
            <button
              type="button"
              className="voice-btn"
              data-voice-show
              onClick={() => {
                // La respuesta escrita está en el panel: se abre, y la voz sigue en su cápsula.
                setSmall(true);
                setOpen(true);
              }}
            >
              {t("adminCopilot.voiceShowAnswer")}
            </button>
          )}
          <button type="button" className="voice-btn" data-voice-stop onClick={speaker.stop}>
            <NavIcon name="mic" size={15} />
            {t("adminCopilot.voiceInterrupt")}
          </button>
        </>
      )}
    </VoiceStage>
  ) : null;

  const panel = (
    <aside
      ref={aside}
      id="admin-copilot"
      className="admin-copilot"
      data-voice={stageOn && !big ? "dock" : undefined}
      role="dialog"
      aria-modal="false"
      aria-label={t("adminCopilot.title")}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // Con la voz en pantalla, Escape es suyo (la apaga); si no, cierra el panel.
        if (!stageOn) close();
      }}
    >
      <header className="admin-copilot__head">
        <span className="admin-copilot__title">
          <NavIcon name="sparkles" size={16} />
          {t("adminCopilot.title")}
        </span>
        <span className="admin-copilot__actions">
          {mic.supported && ai?.ready && (
            <button
              type="button"
              className="icon-btn"
              data-copilot-voice={voiceOn ? "on" : "off"}
              aria-pressed={voiceOn}
              title={t(voiceOn ? "adminCopilot.voiceOn" : "adminCopilot.voiceOff")}
              aria-label={t(voiceOn ? "adminCopilot.voiceOn" : "adminCopilot.voiceOff")}
              onClick={() => {
                if (voiceOn) speaker.stop();
                setVoiceOn(!voiceOn);
              }}
            >
              <NavIcon name={voiceOn ? "volume" : "volume-off"} size={15} />
            </button>
          )}
          {turns.length > 0 && (
            <button
              type="button"
              className="icon-btn"
              title={t("adminCopilot.newChat")}
              aria-label={t("adminCopilot.newChat")}
              disabled={ask.isPending}
              onClick={() => {
                speaker.stop();
                setTurns([]);
                input.current?.focus();
              }}
            >
              <NavIcon name="pencil" size={15} />
            </button>
          )}
          <button type="button" className="icon-btn" title={t("adminCopilot.close")} aria-label={t("adminCopilot.close")} onClick={close}>
            <NavIcon name="x" size={15} />
          </button>
        </span>
      </header>

      <div ref={thread} className="admin-copilot__thread" aria-live="polite">
        {turns.length === 0 ? (
          <div className="admin-copilot__empty">
            <p>{t(kind === "admin" ? "adminCopilot.introAdmin" : "adminCopilot.introSeller")}</p>
            <span className="admin-copilot__try">{t("adminCopilot.tryWith")}</span>
            <div className="admin-copilot__examples">
              {examples.map((k) => (
                <button key={k} type="button" className="admin-copilot__example" onClick={() => send(t(k))}>
                  {t(k)}
                </button>
              ))}
            </div>
            <p className="admin-copilot__note">
              <NavIcon name="check" size={12} />
              {t("adminCopilot.confirmNote")}
            </p>
            {mic.supported && ai?.ready && (
              <p className="admin-copilot__note">
                <NavIcon name="mic" size={12} />
                {t("adminCopilot.voiceNote")}
              </p>
            )}
            {ai?.ready && (
              <p className="admin-copilot__note">
                <NavIcon name="sparkles" size={12} />
                {t(usesKey ? "adminCopilot.costKey" : "adminCopilot.costTokens")}
              </p>
            )}
          </div>
        ) : (
          turns.map((turn, i) =>
            turn.role === "user" ? (
              <div key={i} className="admin-copilot__q">
                {turn.shown ?? turn.content}
              </div>
            ) : turn.failed ? (
              <div key={i} className="admin-copilot__error" role="alert">
                <span>{turn.content}</span>
                {i === turns.length - 1 && (
                  <button type="button" className="admin-copilot__retry" onClick={retry} disabled={ask.isPending}>
                    {t("adminCopilot.retry")}
                  </button>
                )}
              </div>
            ) : (
              <div key={i} className="admin-copilot__a">
                <Markdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    a: ({ href, children }) => <CopilotLink href={href} onNavigate={onNavigate}>{children}</CopilotLink>,
                    pre: ({ children }) =>
                      isDraft(children) ? (
                        <DraftMessage text={textOf(children)} onUse={openConversation ? sendToChat : undefined} />
                      ) : (
                        <pre>{children}</pre>
                      ),
                  }}
                >
                  {turn.content}
                </Markdown>
                {turn.actions?.length && turn.card ? (
                  <CopilotActionsCard
                    proposals={turn.actions}
                    card={turn.card}
                    onChange={(card) => setTurns((prev) => prev.map((x, k) => (k === i ? { ...x, card } : x)))}
                    onNavigate={onNavigate}
                    confirmRef={i === turns.length - 1 && !ask.isPending ? confirmCard : undefined}
                  />
                ) : null}
                {turn.choices?.length && i === turns.length - 1 ? (
                  <CopilotChoices choices={turn.choices} disabled={ask.isPending} onPick={(c) => send(c.send, { shown: c.label })} />
                ) : null}
                {!!turn.consulted?.length && (
                  <div className="admin-copilot__consulted">
                    <span>{t("adminCopilot.consulted")}</span>
                    {turn.consulted.map((c) => (
                      <span key={c} className="admin-copilot__chip">
                        {c}
                      </span>
                    ))}
                  </div>
                )}
                {turn.simulated && <p className="admin-copilot__simulated">{t("adminCopilot.simulated")}</p>}
              </div>
            ),
          )
        )}
        {ask.isPending && (
          <div className="admin-copilot__thinking">
            <span className="admin-copilot__dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            {t("adminCopilot.thinking")}
          </div>
        )}
        {unanswered && (
          <button type="button" className="admin-copilot__retry" onClick={retry}>
            {t("adminCopilot.retry")}
          </button>
        )}
      </div>

      {mic.state.kind === "error" && (
        <p className="admin-copilot__mic-error" role="alert">
          {mic.state.message}
        </p>
      )}
      <form
        className="admin-copilot__composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (recording) mic.stop();
          else send(draft);
        }}
      >
        {recording || micBusy ? (
          <div className="admin-copilot__rec" data-copilot-mic={mic.state.kind} role="status">
            {recording ? (
              <>
                <span className="admin-copilot__rec-dot" aria-hidden="true" />
                <span className="admin-copilot__rec-time">{clock(mic.elapsed)}</span>
                <span className="admin-copilot__rec-label">{t("adminCopilot.micListening")}</span>
                <button type="button" className="admin-copilot__rec-cancel" onClick={mic.cancel}>
                  {t("adminCopilot.micCancel")}
                </button>
              </>
            ) : (
              <>
                <span className="copilot-card__spin" aria-hidden="true" />
                <span className="admin-copilot__rec-label">{t(mic.state.kind === "asking" ? "adminCopilot.micAsking" : "adminCopilot.micWorking")}</span>
              </>
            )}
          </div>
        ) : (
          <textarea
            ref={input}
            rows={1}
            value={draft}
            maxLength={4000}
            placeholder={t("adminCopilot.placeholder")}
            aria-label={t("adminCopilot.placeholder")}
            onChange={(e) => {
              mic.clearError();
              setDraft(e.target.value);
              e.target.style.height = "auto";
              e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                // Sin nada escrito y con una tarjeta esperando, Enter es «hazlo».
                if (!draft.trim() && confirmCard.current) confirmCard.current();
                else send(draft);
              }
            }}
          />
        )}
        {mic.supported && ai?.ready && (recording || micBusy || !draft.trim()) && (
          <button
            ref={micButton}
            type="button"
            className="admin-copilot__mic"
            data-copilot-mic-button={recording ? "stop" : "start"}
            style={recording ? { background: "var(--accent)", color: "var(--accent-ink)", borderColor: "transparent" } : undefined}
            disabled={micBusy || (!recording && ask.isPending)}
            title={t(recording ? "adminCopilot.micStop" : "adminCopilot.micStart")}
            aria-label={t(recording ? "adminCopilot.micStop" : "adminCopilot.micStart")}
            onClick={toggleMic}
          >
            <NavIcon name={recording ? "send" : "mic"} size={16} />
          </button>
        )}
        {!recording && !micBusy && (
          <button
            type="submit"
            className="admin-copilot__send"
            style={{ background: "var(--accent)" }}
            disabled={!draft.trim() || ask.isPending}
            title={t("adminCopilot.send")}
            aria-label={t("adminCopilot.send")}
          >
            <NavIcon name="send" size={15} />
          </button>
        )}
      </form>
      <p className="admin-copilot__hint">{t("adminCopilot.hint")}</p>
    </aside>
  );

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="btn btn-soft admin-copilot-trigger"
        aria-expanded={open}
        aria-controls="admin-copilot"
        title={t("adminCopilot.open")}
        aria-label={t("adminCopilot.open")}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <NavIcon name="sparkles" size={16} />
        <span className="admin-copilot-trigger__label">{t("adminCopilot.open")}</span>
      </button>
      {mounted && open && createPortal(panel, document.body)}
      {mounted && voice && createPortal(voice, document.body)}
    </>
  );
}

/** El texto de lo que hay dentro de un bloque de código de la respuesta. */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return "";
}

/** ¿Es un mensaje para el cliente (```mensaje) y no un bloque de código cualquiera? */
function isDraft(children: ReactNode): boolean {
  const code = Array.isArray(children) ? children[0] : children;
  if (!isValidElement(code)) return false;
  const cls = (code.props as { className?: string }).className ?? "";
  return cls.split(" ").includes(DRAFT_LANG);
}

/**
 * Un mensaje que el copiloto propone para el cliente: se ve como saldrá (con
 * el color de lo que envía el equipo) y se lleva al chat abierto o se copia.
 * Nunca se envía solo.
 */
function DraftMessage({ text: raw, onUse }: { text: string; onUse?: (text: string) => void }) {
  const t = useT();
  const text = raw.replace(/\n+$/, "");
  const [done, setDone] = useState<"used" | "copied" | null>(null);

  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => setDone(null), 2200);
    return () => clearTimeout(id);
  }, [done]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setDone("copied");
    } catch {
      /* sin permiso para el portapapeles: el texto sigue ahí para seleccionarlo */
    }
  }

  return (
    <div className="admin-copilot__draft">
      <span className="admin-copilot__draft-label">{t("adminCopilot.draftLabel")}</span>
      <p className="admin-copilot__draft-text">{text}</p>
      <div className="admin-copilot__draft-actions">
        {onUse && (
          <button
            type="button"
            className="btn btn-soft btn-sm"
            onClick={() => {
              onUse(text);
              setDone("used");
            }}
          >
            <NavIcon name={done === "used" ? "check" : "reply"} size={13} />
            {t(done === "used" ? "adminCopilot.draftUsed" : "adminCopilot.draftUse")}
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={copy}>
          <NavIcon name={done === "copied" ? "check" : "copy"} size={13} />
          {t(done === "copied" ? "adminCopilot.draftCopied" : "adminCopilot.draftCopy")}
        </button>
        <span className="admin-copilot__sr" role="status">
          {done === "used" ? t("adminCopilot.draftUsed") : done === "copied" ? t("adminCopilot.draftCopied") : ""}
        </span>
      </div>
    </div>
  );
}

/**
 * Un enlace a Driony con dominio (el modelo a veces lo añade) se queda en la
 * ruta: cada empresa tiene su subdominio y el dominio inventado sacaría de él.
 */
function appPath(href: string): string {
  try {
    const u = new URL(href);
    if (u.protocol === "https:" && (u.host === window.location.host || /(^|\.)driony\.com$/.test(u.hostname))) {
      return `${u.pathname}${u.search}${u.hash}`;
    }
  } catch {
    /* ya es una ruta */
  }
  return href;
}

/**
 * Enlaces de las respuestas: las pantallas de la app navegan sin recargar,
 * la documentación y lo externo se abren aparte, y lo demás queda en texto.
 */
function CopilotLink({ href: raw, children, onNavigate }: { href?: string; children: ReactNode; onNavigate: () => void }) {
  const href = raw && appPath(raw);
  if (!href) return <>{children}</>;
  if (href.startsWith("/docs")) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  }
  if (href.startsWith("/") && !href.startsWith("//")) {
    return (
      <Link href={href} onClick={onNavigate}>
        {children}
      </Link>
    );
  }
  if (/^https:\/\//.test(href)) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  }
  return <>{children}</>;
}
