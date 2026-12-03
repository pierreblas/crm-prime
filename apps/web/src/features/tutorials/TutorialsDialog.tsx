"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { NavIcon } from "@/components/NavIcons";
import { useT } from "@/i18n/I18nProvider";
import { clock } from "@/features/blog/video";
import { findTutorial, type Tutorial } from "./catalog";
import { useTutorials } from "./useTutorials";

/**
 * Los tutoriales en video, dentro del panel: el video arriba y la serie al
 * lado, para ver uno tras otro sin salir de Driony. Con `slug` se abre en ese
 * tutorial y lo reproduce (lo pidió la persona); con `series`, en esa serie,
 * sin reproducir. El de YouTube no se carga hasta que se pulsa reproducir.
 */
export function TutorialsDialog({
  series,
  slug,
  onClose,
}: {
  series?: string | null;
  slug?: string | null;
  onClose: () => void;
}) {
  const t = useT();
  const { data, isPending, isError, refetch } = useTutorials();
  const [groupSlug, setGroupSlug] = useState<string | null>(null);
  const [current, setCurrent] = useState<string | null>(slug ?? null);
  const [playing, setPlaying] = useState(Boolean(slug));
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Una sola vez al abrir: el foco a la ventana y Escape para cerrarla.
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCloseRef.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const groups = data ?? [];
  const asked = slug ? findTutorial(groups, slug) : null;
  const group =
    groups.find((g) => g.slug === groupSlug) ?? asked?.group ?? groups.find((g) => g.name === series) ?? groups[0];
  const tutorial = group?.tutorials.find((x) => x.slug === current) ?? group?.tutorials[0];

  const pick = (x: Tutorial) => {
    setCurrent(x.slug);
    setPlaying(true);
  };

  let body: React.ReactNode;
  if (isPending) {
    body = (
      <div className="tut-dialog__body">
        <div className="skeleton tut-player" />
        <div className="skeleton" style={{ minHeight: 220, borderRadius: "var(--r-md)" }} />
      </div>
    );
  } else if (isError) {
    body = (
      <div className="tut-dialog__state">
        <p>{t("tutorials.loadError")}</p>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refetch()}>
          {t("tutorials.retry")}
        </button>
      </div>
    );
  } else if (!group || !tutorial) {
    body = (
      <div className="tut-dialog__state">
        <p>{t("tutorials.empty")}</p>
      </div>
    );
  } else {
    const n = tutorial.episode ?? group.tutorials.indexOf(tutorial) + 1;
    body = (
      <>
        {groups.length > 1 && (
          <div className="seg tut-dialog__tabs" role="tablist" aria-label={t("tutorials.series")}>
            {groups.map((g) => (
              <button
                key={g.slug}
                type="button"
                role="tab"
                aria-selected={g.slug === group.slug}
                onClick={() => {
                  setGroupSlug(g.slug);
                  setCurrent(null);
                  setPlaying(false);
                }}
              >
                {g.name}
                <small>{g.tutorials.length}</small>
              </button>
            ))}
          </div>
        )}
        <div className="tut-dialog__body">
          <div className="tut-dialog__main">
            <TutorialPlayer key={tutorial.slug} tutorial={tutorial} playing={playing} onPlay={() => setPlaying(true)} />
            <div className="tut-dialog__info">
              <span className="tut-dialog__kicker">
                {group.name} · {t("tutorials.episode", { n, total: group.tutorials.length })}
              </span>
              <h4>{tutorial.title}</h4>
              <p>{tutorial.description}</p>
              <a className="btn btn-ghost btn-sm" href={`/blog/${tutorial.slug}`} target="_blank" rel="noopener noreferrer">
                <NavIcon name="book" size={14} />
                {t("tutorials.guide")}
              </a>
            </div>
          </div>
          <ol className="tut-list" aria-label={group.name}>
            {group.tutorials.map((x, i) => {
              const on = x.slug === tutorial.slug;
              return (
                <li key={x.slug}>
                  <button
                    type="button"
                    className={`tut-item${on ? " is-on" : ""}`}
                    aria-current={on ? "true" : undefined}
                    onClick={() => pick(x)}
                  >
                    <span className="tut-item__thumb">
                      {x.cover && <img src={x.cover} alt="" loading="lazy" decoding="async" />}
                      {x.duration ? <span className="tut-item__time">{clock(x.duration)}</span> : null}
                    </span>
                    <span className="tut-item__text">
                      <span className="tut-item__num">{x.episode ?? i + 1}</span>
                      <span className="tut-item__title">{x.title}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      </>
    );
  }

  return createPortal(
    <div className="confirm-backdrop confirm-backdrop--top" onClick={onClose}>
      <div
        className="confirm-dialog tut-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tut-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="tut-dialog__head">
          <h3 id="tut-dialog-title">
            <NavIcon name="video" size={17} />
            {t("tutorials.title")}
          </h3>
          <button ref={closeRef} type="button" className="icon-btn" onClick={onClose} aria-label={t("common.close")}>
            <NavIcon name="x" size={15} />
          </button>
        </header>
        {body}
        <footer className="tut-dialog__foot">
          <a href="/blog/tutoriales" target="_blank" rel="noopener noreferrer">
            {t("tutorials.all")}
            <NavIcon name="arrow-right" size={13} />
          </a>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/** El video: la portada con su botón hasta que se pulsa; entonces, el reproductor, con subtítulos. */
function TutorialPlayer({ tutorial, playing, onPlay }: { tutorial: Tutorial; playing: boolean; onPlay: () => void }) {
  const t = useT();
  const { video } = tutorial;

  if (video.type === "file") {
    return (
      <div className="tut-player">
        <video controls playsInline autoPlay={playing} preload="metadata" poster={tutorial.cover ?? undefined} aria-label={tutorial.title}>
          <source src={video.src} />
        </video>
      </div>
    );
  }

  return (
    <div className="tut-player">
      {playing ? (
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1&rel=0&cc_load_policy=1&cc_lang_pref=es`}
          title={tutorial.title}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          referrerPolicy="strict-origin-when-cross-origin"
          allowFullScreen
        />
      ) : (
        <button type="button" className="tut-player__start" onClick={onPlay} aria-label={t("tutorials.play", { title: tutorial.title })}>
          <img src={tutorial.cover ?? `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`} alt="" decoding="async" />
          <span className="tut-player__play" aria-hidden="true">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5.5v13l11-6.5z" />
            </svg>
          </span>
          {tutorial.duration ? <span className="tut-player__time">{clock(tutorial.duration)}</span> : null}
        </button>
      )}
    </div>
  );
}
