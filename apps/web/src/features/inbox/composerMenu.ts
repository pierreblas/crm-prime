import type { ChannelKind } from "@crm/shared";
import type { IconName } from "@/components/NavIcons";
import type { MessageKey } from "@/i18n/translate";

/**
 * Por debajo de este ancho el cuadro de escribir es «angosto» (todos los
 * celulares, y el chat apretado entre la lista y la ficha). Con los seis
 * botones en fila, la caja de texto quedaba en 52 px en un celular de 360.
 */
const COMPACT_BELOW = 560;

/** 0 es «todavía sin medir»: se pinta como en la computadora. */
export function isCompactComposer(width: number): boolean {
  return width > 0 && width < COMPACT_BELOW;
}

export type ComposerMenuId = "attach" | "quick" | "emoji" | "copilot" | "template" | "buttons";

export interface ComposerMenuEntry {
  id: ComposerMenuId;
  icon: IconName;
  labelKey: MessageKey;
  hintKey: MessageKey;
  disabled: boolean;
  disabledHintKey?: MessageKey;
}

/**
 * Lo que sale en el menú «+». En la computadora, lo que manda contenido
 * distinto del texto (adjuntar, plantilla, botones). En un cuadro angosto,
 * además lo que no cabe en la barra: respuestas rápidas, emojis y copiloto.
 */
export function composerMenu(o: {
  compact: boolean;
  uploading: boolean;
  hasAttachment: boolean;
  channelKind: ChannelKind;
  windowOpen: boolean;
  /** Sin él, el chat no ofrece copiloto. */
  copilot?: { ready: boolean; busy: boolean };
}): ComposerMenuEntry[] {
  const attach: ComposerMenuEntry = {
    id: "attach",
    icon: "paperclip",
    labelKey: "inbox.attach",
    hintKey: "inbox.attachHint",
    // El chat de soporte de la app solo lleva texto por ahora.
    disabled: o.uploading || o.hasAttachment || o.channelKind === "support",
    disabledHintKey: o.channelKind === "support" ? "inbox.attachSupportText" : "inbox.attachTaken",
  };
  const sends: ComposerMenuEntry[] = [
    {
      id: "template",
      icon: "template",
      labelKey: "inbox.templateAction",
      hintKey: "inbox.templateHint",
      disabled: o.channelKind !== "whatsapp",
      disabledHintKey: "inbox.templatesWhatsappOnly",
    },
    {
      id: "buttons",
      icon: "buttons",
      labelKey: "inbox.buttonsAction",
      hintKey: "inbox.buttonsHint",
      disabled: !o.windowOpen,
      disabledHintKey: "inbox.buttonsClosed",
    },
  ];
  if (!o.compact) return [attach, ...sends];

  const tools: ComposerMenuEntry[] = [
    { id: "quick", icon: "zap", labelKey: "inbox.quickReplies", hintKey: "inbox.quickRepliesHint", disabled: false },
    { id: "emoji", icon: "smile", labelKey: "inbox.emojis", hintKey: "inbox.emojisHint", disabled: false },
  ];
  if (o.copilot) {
    tools.push({
      id: "copilot",
      icon: "wand",
      labelKey: "inbox.copilotAction",
      hintKey: "inbox.copilotHint",
      disabled: !o.copilot.ready || o.copilot.busy,
      disabledHintKey: !o.copilot.ready ? "inbox.copilotNoKey" : "inbox.copilotRewriting",
    });
  }
  return [attach, ...tools, ...sends];
}
