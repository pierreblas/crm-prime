"use client";

import type { CSSProperties } from "react";
import type { TemplateButton, TemplateCard, TemplateHeader } from "@crm/shared";
import { NavIcon, type IconName } from "@/components/NavIcons";
import { mediaSrc } from "@/lib/bff";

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

function ButtonPill({ button: b }: { button: TemplateButton }) {
  const icon = BUTTON_ICON[b.type];
  return (
    <div style={buttonPill}>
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
}: {
  header: TemplateHeader | null;
  body: string;
  footer?: string | null;
  buttons: TemplateButton[];
  /** Carrusel: las tarjetas debajo del texto. */
  cards?: TemplateCard[] | null;
}) {
  return (
    <div style={phone}>
      <div style={bubble}>
        {header?.format === "TEXT" && header.text && (
          <div style={{ fontWeight: 700, marginBottom: 6 }}>{header.text}</div>
        )}
        {header?.format === "IMAGE" && header.example && mediaSrc(header.example) ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={mediaSrc(header.example)!} alt="Imagen del encabezado" style={{ display: "block", width: "100%", maxHeight: 220, objectFit: "cover", marginBottom: 8 }} />
        ) : header && header.format !== "TEXT" && (
          <div style={mediaBox}>
            <NavIcon name={HEADER_ICON[header.format]} size={24} />
            <span style={{ fontSize: 12 }}>{HEADER_TEXT[header.format]}</span>
          </div>
        )}

        <div style={{ whiteSpace: "pre-wrap", fontSize: 14 }}>
          {body || "El texto del mensaje aparecerá aquí."}
        </div>

        {footer ? (
          <div style={{ color: "light-dark(#5b6b75, #b8d3cc)", fontSize: 12, marginTop: 6 }}>{footer}</div>
        ) : null}

        <div style={{ textAlign: "right", color: "light-dark(#5b6b75, #b8d3cc)", fontSize: 10, marginTop: 4 }}>
          12:00
        </div>
      </div>

      {buttons.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 4 }}>
          {buttons.map((b, i) => (
            <ButtonPill key={i} button={b} />
          ))}
        </div>
      )}

      {cards && cards.length > 0 && <CarouselPreview cards={cards} />}
    </div>
  );
}

const phone: CSSProperties = {
  background: "light-dark(#efeae2, #0b141a)",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-lg)",
  padding: 14,
};

const bubble: CSSProperties = {
  background: "light-dark(#d9fdd3, #005c4b)",
  color: "light-dark(#111b21, #e9f1ff)",
  borderRadius: "var(--bubble-in-r)",
  padding: "10px 12px",
};

const mediaBox: CSSProperties = {
  background: "light-dark(rgba(0,0,0,0.08), rgba(255,255,255,0.12))",
  borderRadius: "var(--r-sm)",
  height: 88,
  marginBottom: 8,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 4,
  color: "light-dark(#41525d, #cfe3ff)",
};

const buttonPill: CSSProperties = {
  background: "light-dark(#ffffff, #1f2c34)",
  color: "light-dark(#00699c, #53bdeb)",
  borderRadius: "var(--r-sm)",
  padding: "8px 10px",
  fontSize: 13,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 6,
};
