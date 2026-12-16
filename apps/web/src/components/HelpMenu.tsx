"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { NavIcon } from "./NavIcons";
import { useT } from "@/i18n/I18nProvider";
import { requestTour, tourForPath } from "@/features/onboarding/tours";
import { FeedbackDialog, type FeedbackTab } from "@/features/feedback/FeedbackDialog";
import { seriesForPath } from "@/features/tutorials/catalog";
import { TutorialsDialog } from "@/features/tutorials/TutorialsDialog";
import { useTutorials } from "@/features/tutorials/useTutorials";
import { useQuery } from "@tanstack/react-query";
import { SupportChat } from "@/features/support/SupportChat";
import { fetchSupportUnread } from "@/lib/bff";
import { DRIONY_COMMUNITY_URL } from "@/lib/community";

/**
 * El «?» de la cabecera: repetir el tour de la pantalla actual, ver los
 * tutoriales en video (primero los de esta pantalla), volver a Primeros pasos
 * o abrir la documentación. Siempre a un clic, sin ocupar sitio: la ayuda que
 * se esconde no se usa.
 *
 * En la nube, además, «Hablar con soporte»: un chat con el equipo de Driony.
 * Cuando responden, el «?» lleva el número de respuestas sin leer.
 */
export function HelpMenu({ support = false }: { support?: boolean }) {
  const t = useT();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackTab | null>(null);
  const [videos, setVideos] = useState(false);
  const [chat, setChat] = useState(false);
  const { data: supportUnread } = useQuery({
    queryKey: ["support", "unread"],
    queryFn: fetchSupportUnread,
    enabled: support,
    staleTime: 30_000,
    // Por si la conexión en vivo se cortó: cada 2 minutos basta para un aviso.
    refetchInterval: 120_000,
  });
  const unread = support ? (supportUnread?.unread ?? 0) : 0;
  const ref = useRef<HTMLDivElement>(null);
  const tour = tourForPath(pathname);
  const screenSeries = seriesForPath(pathname);
  // Al abrir el menú ya se pide el catálogo: la ventana de videos abre al instante.
  useTutorials(open);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        type="button"
        className="icon-btn"
        data-tour="help"
        aria-haspopup="menu"
        aria-expanded={open}
        title={t("nav.help")}
        aria-label={unread ? `${t("nav.help")} · ${t("support.unread", { count: unread })}` : t("nav.help")}
        onClick={() => setOpen((o) => !o)}
        style={{ position: "relative" }}
      >
        <NavIcon name="question" size={17} />
        {unread > 0 && (
          <span className="help-badge" data-support-unread={unread} aria-hidden="true">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div role="menu" className="help-menu" aria-label={t("nav.help")}>
          {support && (
            <>
              <button
                type="button"
                role="menuitem"
                className="help-menu__item"
                data-support-open
                onClick={() => {
                  setOpen(false);
                  setChat(true);
                }}
              >
                <NavIcon name="message" size={14} />
                <span>
                  {t("support.navItem")}
                  <small>{unread > 0 ? t("support.unread", { count: unread }) : t("support.navHint")}</small>
                </span>
              </button>
              <div className="help-menu__sep" role="separator" />
            </>
          )}
          <button
            type="button"
            role="menuitem"
            className="help-menu__item"
            disabled={!tour}
            onClick={() => {
              setOpen(false);
              if (tour) requestTour(tour.key);
            }}
          >
            <NavIcon name="play" size={14} />
            <span>
              {t("nav.helpTour")}
              {tour && <small>{tour.name}</small>}
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="help-menu__item"
            onClick={() => {
              setOpen(false);
              setVideos(true);
            }}
          >
            <NavIcon name="video" size={14} />
            <span>
              {t("nav.helpVideos")}
              {screenSeries && <small>{screenSeries}</small>}
            </span>
          </button>
          <Link role="menuitem" className="help-menu__item" href="/getting-started" onClick={() => setOpen(false)}>
            <NavIcon name="rocket" size={14} />
            <span>{t("nav.gettingStarted")}</span>
          </Link>
          <a role="menuitem" className="help-menu__item" href="/docs" target="_blank" rel="noopener noreferrer">
            <NavIcon name="book" size={14} />
            <span>{t("nav.helpDocs")}</span>
          </a>
          {support && (
            <a
              role="menuitem"
              className="help-menu__item"
              href={DRIONY_COMMUNITY_URL}
              target="_blank"
              rel="noopener noreferrer"
              data-community-link
              onClick={() => setOpen(false)}
            >
              <NavIcon name="whatsapp" size={14} />
              <span>
                {t("support.communityItem")}
                <small>{t("support.communityHint")}</small>
              </span>
            </a>
          )}
          <div className="help-menu__sep" role="separator" />
          <button type="button" role="menuitem" className="help-menu__item" data-feedback-open="report" onClick={() => { setOpen(false); setFeedback("report"); }}>
            <NavIcon name="alert" size={14} />
            <span>
              {t("nav.feedbackReport")}
              <small>{t("nav.feedbackReportHint")}</small>
            </span>
          </button>
          <button type="button" role="menuitem" className="help-menu__item" data-feedback-open="opinion" onClick={() => { setOpen(false); setFeedback("opinion"); }}>
            <NavIcon name="message" size={14} />
            <span>
              {t("nav.feedbackOpinion")}
              <small>{t("nav.feedbackOpinionHint")}</small>
            </span>
          </button>
        </div>
      )}
      {feedback && <FeedbackDialog initial={feedback} onClose={() => setFeedback(null)} />}
      {videos && <TutorialsDialog series={screenSeries} onClose={() => setVideos(false)} />}
      {/* Fuera de la barra de arriba: su fondo con desenfoque haría que la ventana
          «fija» se midiera desde la barra y quedara cortada arriba. */}
      {chat && createPortal(<SupportChat onClose={() => setChat(false)} />, document.body)}
    </div>
  );
}
