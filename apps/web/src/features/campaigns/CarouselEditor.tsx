"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  CAROUSEL_CARD_TEXT_MAX,
  CAROUSEL_MAX_CARDS,
  CAROUSEL_MIN_CARDS,
  type TemplateButton,
  type TemplateCard,
} from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { mediaSrc, uploadMedia } from "@/lib/bff";
import { ghostBtn, input, label } from "./styles";

type CardButtonType = "QUICK_REPLY" | "URL" | "PHONE_NUMBER";
const BUTTON_TEXT: Record<CardButtonType, string> = {
  QUICK_REPLY: "Respuesta rápida",
  URL: "Ir a una web",
  PHONE_NUMBER: "Llamar",
};

function blankButton(type: CardButtonType): TemplateButton {
  if (type === "URL") return { type, text: "", url: "https://" };
  if (type === "PHONE_NUMBER") return { type, text: "", phoneNumber: "" };
  return { type, text: "" };
}

export function newCard(from?: TemplateCard): TemplateCard {
  return {
    header: { format: from?.header.format ?? "IMAGE" },
    body: from ? (from.body === null ? null : "") : "",
    buttons: (from?.buttons ?? [{ type: "QUICK_REPLY", text: "" }]).map((b) => blankButton(b.type as CardButtonType)),
  };
}

/** Las tarjetas con las que empieza un carrusel nuevo. */
export const NEW_CARDS = (): TemplateCard[] => [newCard(), newCard()];

/**
 * Las tarjetas del carrusel. Lo que Meta exige que tengan todas igual (imagen
 * o video, si llevan texto y qué botones) se elige una vez arriba; cada
 * tarjeta pone su archivo, su texto y lo que dice cada botón.
 */
export function CarouselEditor({ cards, onChange }: { cards: TemplateCard[]; onChange: (cards: TemplateCard[]) => void }) {
  const first = cards[0]!;
  const withText = first.body !== null;
  const shape = first.buttons.map((b) => b.type as CardButtonType);

  const all = (fn: (c: TemplateCard) => TemplateCard) => onChange(cards.map(fn));
  const one = (i: number, next: TemplateCard) => onChange(cards.map((c, j) => (j === i ? next : c)));

  return (
    <div className="crs" data-carousel-editor>
      <div className="crs__shape">
        <div>
          <div style={label}>Cada tarjeta lleva</div>
          <select
            style={input}
            value={first.header.format}
            onChange={(e) => {
              const format = e.target.value as "IMAGE" | "VIDEO";
              // Otro tipo de archivo: los ya subidos no sirven.
              all((c) => ({ ...c, header: { format } }));
            }}
          >
            <option value="IMAGE">Una imagen</option>
            <option value="VIDEO">Un video</option>
          </select>
        </div>
        <label className="waf__check" style={{ alignSelf: "end", paddingBottom: 10 }}>
          <input type="checkbox" checked={withText} onChange={(e) => all((c) => ({ ...c, body: e.target.checked ? (c.body ?? "") : null }))} />
          Texto en cada tarjeta
        </label>
      </div>

      <div>
        <div style={label}>Botones de cada tarjeta (hasta 2)</div>
        <div className="crs__chips">
          {shape.map((type, j) => (
            <span key={j} className="crs__chip">
              {BUTTON_TEXT[type]}
              <button type="button" aria-label={`Quitar el botón ${BUTTON_TEXT[type]}`} onClick={() => all((c) => ({ ...c, buttons: c.buttons.filter((_, k) => k !== j) }))}>
                <NavIcon name="x" size={11} />
              </button>
            </span>
          ))}
          {shape.length < 2 &&
            (Object.keys(BUTTON_TEXT) as CardButtonType[]).map((type) => (
              <button key={type} type="button" style={ghostBtn} onClick={() => all((c) => ({ ...c, buttons: [...c.buttons, blankButton(type)] }))}>
                + {BUTTON_TEXT[type]}
              </button>
            ))}
        </div>
      </div>

      {cards.map((card, i) => (
        <CardBox
          key={i}
          index={i}
          card={card}
          canRemove={cards.length > CAROUSEL_MIN_CARDS}
          onChange={(next) => one(i, next)}
          onRemove={() => onChange(cards.filter((_, j) => j !== i))}
        />
      ))}
      {cards.length < CAROUSEL_MAX_CARDS ? (
        <button type="button" style={{ ...ghostBtn, alignSelf: "flex-start" }} onClick={() => onChange([...cards, newCard(first)])}>
          + Añadir tarjeta ({cards.length} de {CAROUSEL_MAX_CARDS})
        </button>
      ) : (
        <p className="crs__note">Máximo {CAROUSEL_MAX_CARDS} tarjetas.</p>
      )}
      <p className="crs__note">
        Las tarjetas salen tal cual en cada envío: lo que cambia es el texto de arriba. Meta no deja cambiar la cantidad de
        tarjetas después de aprobarla.
      </p>
    </div>
  );
}

function CardBox({
  index,
  card,
  canRemove,
  onChange,
  onRemove,
}: {
  index: number;
  card: TemplateCard;
  canRemove: boolean;
  onChange: (c: TemplateCard) => void;
  onRemove: () => void;
}) {
  const [fileName, setFileName] = useState<string | null>(null);
  const upload = useMutation({
    mutationFn: (file: File) => uploadMedia(file),
    onSuccess: (media) => {
      setFileName(media.fileName);
      onChange({ ...card, header: { ...card.header, example: media.mediaUrl } });
    },
  });
  const isVideo = card.header.format === "VIDEO";
  const src = card.header.example ? mediaSrc(card.header.example) : null;
  const n = index + 1;

  return (
    <div className="crs__card" data-card={n}>
      <div className="crs__card-head">
        <strong>Tarjeta {n}</strong>
        {canRemove && (
          <button type="button" style={{ ...ghostBtn, color: "var(--danger)" }} onClick={onRemove}>
            Quitar
          </button>
        )}
      </div>
      <div className="crs__card-body">
        <label className={`crs__media${card.header.example ? " has-file" : ""}`}>
          {src && !isVideo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={src} alt={`Imagen de la tarjeta ${n}`} />
          ) : (
            <span className="crs__media-empty">
              <NavIcon name={isVideo ? "video" : "image"} size={20} />
              {upload.isPending ? "Subiendo…" : card.header.example ? (fileName ?? "Video listo") : isVideo ? "Subir video (MP4)" : "Subir imagen"}
            </span>
          )}
          <input
            type="file"
            hidden
            accept={isVideo ? "video/mp4" : "image/jpeg,image/png"}
            aria-label={`${isVideo ? "Video" : "Imagen"} de la tarjeta ${n}`}
            onChange={(e) => e.target.files?.[0] && upload.mutate(e.target.files[0])}
          />
        </label>
        <div className="crs__card-fields">
          {card.body !== null && (
            <div>
              <textarea
                style={{ ...input, minHeight: 54, resize: "vertical", fontFamily: "inherit" }}
                maxLength={CAROUSEL_CARD_TEXT_MAX}
                value={card.body}
                placeholder="Zapatilla urbana, tallas 36 a 44"
                aria-label={`Texto de la tarjeta ${n}`}
                onChange={(e) => onChange({ ...card, body: e.target.value })}
              />
              <div className="crs__count">
                {card.body.length}/{CAROUSEL_CARD_TEXT_MAX}
              </div>
            </div>
          )}
          {card.buttons.map((b, j) => (
            <div key={j} className="crs__btn">
              <input
                style={{ ...input, flex: "1 1 120px" }}
                maxLength={25}
                value={"text" in b ? b.text : ""}
                placeholder={b.type === "QUICK_REPLY" ? "Lo quiero" : b.type === "URL" ? "Ver más" : "Llamar"}
                aria-label={`Texto del botón ${j + 1} de la tarjeta ${n}`}
                onChange={(e) => onChange({ ...card, buttons: card.buttons.map((x, k) => (k === j && "text" in x ? { ...x, text: e.target.value } : x)) })}
              />
              {b.type === "URL" && (
                <input
                  style={{ ...input, flex: "2 1 180px" }}
                  value={b.url}
                  placeholder="https://tutienda.com/producto"
                  aria-label={`Enlace del botón ${j + 1} de la tarjeta ${n}`}
                  onChange={(e) => onChange({ ...card, buttons: card.buttons.map((x, k) => (k === j && x.type === "URL" ? { ...x, url: e.target.value } : x)) })}
                />
              )}
              {b.type === "PHONE_NUMBER" && (
                <input
                  style={{ ...input, flex: "1 1 140px" }}
                  value={b.phoneNumber}
                  placeholder="51987654321"
                  aria-label={`Teléfono del botón ${j + 1} de la tarjeta ${n}`}
                  onChange={(e) =>
                    onChange({ ...card, buttons: card.buttons.map((x, k) => (k === j && x.type === "PHONE_NUMBER" ? { ...x, phoneNumber: e.target.value } : x)) })
                  }
                />
              )}
            </div>
          ))}
          {upload.isError && <div className="waf__problem">{(upload.error as Error).message}</div>}
        </div>
      </div>
    </div>
  );
}
