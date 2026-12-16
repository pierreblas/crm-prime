"use client";

import type { ReactNode } from "react";
import type { TemplateButton, TemplateCard, TemplateHeader } from "@crm/shared";
import { NavIcon, type IconName } from "@/components/NavIcons";
import { mediaSrc } from "@/lib/bff";
import { fillSample, waPieces, type WaPiece } from "./templateFormat";

const HEADER_ICON: Record<string, IconName> = {
  IMAGE: "image",
  VIDEO: "video",
  DOCUMENT: "file",
  LOCATION: "map-pin",
};

const HEADER_TEXT: Record<string, string> = {
  IMAGE: "Imagen",
  VIDEO: "Video",
  DOCUMENT: "Documento",
  LOCATION: "Ubicación",
};

const BUTTON_ICON: Partial<Record<TemplateButton["type"], IconName>> = {
  URL: "link",
  PHONE_NUMBER: "phone",
  COPY_CODE: "copy",
  FLOW: "note",
};

/** El texto con el formato de WhatsApp; las variables sin ejemplo se ven como hueco. */
function WaText({ pieces }: { pieces: WaPiece[] }): ReactNode {
  return pieces.map((p, i) => {
    switch (p.kind) {
      case "text":
        return p.text;
      case "var":
        return (
          <span key={i} className="wa-prev__var">
            {p.text}
          </span>
        );
      case "code":
        return (
          <code key={i} className="wa-prev__code">
            {p.text}
          </code>
        );
      case "b":
        return (
          <strong key={i}>
            <WaText pieces={p.children} />
          </strong>
        );
      case "i":
        return (
          <em key={i}>
            <WaText pieces={p.children} />
          </em>
        );
      case "s":
        return (
          <s key={i}>
            <WaText pieces={p.children} />
          </s>
        );
    }
  });
}

function ButtonPill({ button: b }: { button: TemplateButton }) {
  const icon = BUTTON_ICON[b.type];
  return (
    <div className="wa-prev__button">
      {icon && <NavIcon name={icon} size={14} />}
      {b.type === "COPY_CODE" ? `Copiar código (${b.example || "…"})` : b.text || "Botón"}
    </div>
  );
}

/** Las tarjetas que se deslizan debajo del texto. */
function CarouselPreview({ cards }: { cards: TemplateCard[] }) {
  return (
    <div className="tpl-carousel" aria-label={`Carrusel de ${cards.length} tarjetas`}>
      {cards.map((card, i) => {
        const src = card.header.example && card.header.format === "IMAGE" ? mediaSrc(card.header.example) : null;
        return (
          <div key={i} className="tpl-carousel__card">
            {src ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={src} alt={`Tarjeta ${i + 1}`} />
            ) : (
              <div className="tpl-carousel__media">
                <NavIcon name={card.header.format === "VIDEO" ? "video" : "image"} size={22} />
              </div>
            )}
            {card.body !== null && <div className="tpl-carousel__text">{card.body || "Texto de la tarjeta"}</div>}
            {card.buttons.length > 0 && (
              <div className="tpl-carousel__buttons">
                {card.buttons.map((b, j) => {
                  const icon = BUTTON_ICON[b.type];
                  return (
                    <div key={j} className="tpl-carousel__button">
                      {icon && <NavIcon name={icon} size={13} />}
                      {"text" in b ? b.text || "Botón" : "Botón"}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Cómo se verá el mensaje en el celular del cliente. */
export function TemplatePreview({
  header,
  body,
  footer,
  buttons,
  cards = null,
  sample = null,
  chrome = false,
}: {
  header: TemplateHeader | null;
  body: string;
  footer?: string | null;
  buttons: TemplateButton[];
  /** Carrusel: las tarjetas debajo del texto. */
  cards?: TemplateCard[] | null;
  /** Ejemplos por número de variable: se ven en lugar de {{1}}, {{2}}… */
  sample?: Record<number, string> | null;
  /** La barra de arriba del chat, para que se lea como WhatsApp. */
  chrome?: boolean;
}) {
  const fill = (text: string) => (sample ? fillSample(text, sample) : text);
  const headerSrc = header?.format === "IMAGE" && header.example ? mediaSrc(header.example) : null;

  return (
    <div className={`wa-prev${chrome ? " has-chrome" : ""}`}>
      {chrome && (
        <div className="wa-prev__bar" aria-hidden>
          <span className="wa-prev__avatar">
            <NavIcon name="store" size={14} />
          </span>
          <span className="wa-prev__who">
            <strong>Tu empresa</strong>
            <span>Cuenta de empresa</span>
          </span>
        </div>
      )}
      <div className="wa-prev__chat">
        <div className="wa-prev__bubble">
          {header?.format === "TEXT" && header.text && (
            <div className="wa-prev__title">
              <WaText pieces={waPieces(fill(header.text))} />
            </div>
          )}
          {headerSrc ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={headerSrc} alt="Imagen del encabezado" className="wa-prev__img" />
          ) : (
            header &&
            header.format !== "TEXT" && (
              <div className="wa-prev__media">
                <NavIcon name={HEADER_ICON[header.format]!} size={24} />
                <span>{HEADER_TEXT[header.format]}</span>
              </div>
            )
          )}

          <div className="wa-prev__body">
            {body ? <WaText pieces={waPieces(fill(body))} /> : <span className="wa-prev__empty">El texto del mensaje aparecerá aquí.</span>}
          </div>

          {footer ? <div className="wa-prev__footer">{footer}</div> : null}
          <div className="wa-prev__time">12:00</div>
        </div>

        {buttons.length > 0 && (
          <div className="wa-prev__buttons">
            {buttons.map((b, i) => (
              <ButtonPill key={i} button={b} />
            ))}
          </div>
        )}

        {cards && cards.length > 0 && <CarouselPreview cards={cards} />}
      </div>
    </div>
  );
}
