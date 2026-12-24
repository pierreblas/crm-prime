"use client";

import { Wordmark } from "@/components/BrandMark";
import { NavIcon, type IconName } from "@/components/NavIcons";
import { ThemeButton, ThemeSwitcher } from "@/components/ThemeSwitcher";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Art3d } from "./Art3d";
import { MetaPixel } from "./MetaPixel";
import { ReferralRibbon } from "./ReferralRibbon";
import { setSnow, useSnow } from "./snow";

/**
 * Lo que comparten todas las páginas públicas (landing, precios, blog): cabecera con
 * su menú móvil, pie, logotipos e iconos. Las páginas ponen el contenido.
 */

export const GITHUB = "https://github.com/jusiho/crm-prime";
export const CONTACT = process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "contacto@driony.com";

/**
 * El menú de arriba, en tres entradas: «Producto» (lo que hace Driony: secciones de la portada y la
 * página de anuncios), «Precios» y «Recursos» (blog, documentación y preguntas). Antes eran ocho
 * enlaces sueltos, con «Planes» y «Precios» a la vez y sin sitio para /anuncios (24-12-2026:
 * «organicemos ahora mejor el menú»).
 *
 * `section` es un ancla de la portada; `href`, una página.
 */
type Entry = { key: string; label: string; text: string; icon: IconName; section?: string; href?: string };
type GroupKey = "producto" | "recursos";

const PRODUCT: Entry[] = [
  { key: "soluciones", section: "soluciones", label: "Soluciones", text: "Bandeja, agentes de IA, embudo y flujos", icon: "inbox" },
  { key: "copiloto", section: "copiloto", label: "Copiloto", text: "Pregúntale cómo van tus ventas", icon: "sparkles" },
  { key: "conecta", section: "conecta", label: "Integraciones", text: "WhatsApp, Instagram, tu catálogo y tu API", icon: "plug" },
  { key: "como", section: "como", label: "Cómo funciona", text: "Empiezas hoy, en tres pasos", icon: "play" },
];
/** La página de anuncios: va destacada en «Producto», con su megáfono. */
const ADS: Entry = { key: "anuncios", href: "/anuncios", label: "Anuncios de Meta", text: "Tus anuncios traen chats. ¿Cuáles traen ventas?", icon: "megaphone" };
const RESOURCES: Entry[] = [
  { key: "blog", href: "/blog", label: "Blog", text: "Tutoriales y artículos para vender por WhatsApp", icon: "book" },
  { key: "docs", href: "/docs", label: "Documentación", text: "Guías paso a paso de cada función", icon: "file" },
  { key: "preguntas", section: "preguntas", label: "Preguntas frecuentes", text: "Lo que preguntan antes de empezar", icon: "question" },
];
/** A qué entrada de arriba pertenece cada sección de la portada o cada página. */
const GROUP_OF: Record<string, GroupKey | "precios"> = {
  soluciones: "producto",
  copiloto: "producto",
  conecta: "producto",
  como: "producto",
  anuncios: "producto",
  planes: "precios",
  precios: "precios",
  blog: "recursos",
  preguntas: "recursos",
};

/** Secciones de la portada que la cabecera sigue al bajar: la que se ve queda marcada en el menú. */
export const NAV = [{ id: "soluciones" }, { id: "copiloto" }, { id: "conecta" }, { id: "como" }, { id: "planes" }, { id: "preguntas" }];

/** Desde la landing los anclajes son locales; desde otra página, vuelven a ella. */
const sectionHref = (id: string, home: boolean) => (home ? `#${id}` : `/#${id}`);
const entryHref = (e: Entry, home: boolean) => e.href ?? sectionHref(e.section!, home);

/** Una fila de un desplegable: icono, nombre y una línea de qué hay detrás. */
function MenuLink({ entry, home, current, onPick }: { entry: Entry; home: boolean; current: boolean; onPick: () => void }) {
  const body = (
    <>
      <span className="lp-dd__ico">
        <NavIcon name={entry.icon} size={18} />
      </span>
      <b>{entry.label}</b>
      <small>{entry.text}</small>
    </>
  );
  const props = { className: "lp-dd__link", "aria-current": current ? ("true" as const) : undefined, onClick: onPick };
  return entry.href ? (
    <Link href={entry.href} {...props}>
      {body}
    </Link>
  ) : (
    <a href={entryHref(entry, home)} {...props}>
      {body}
    </a>
  );
}

/**
 * Cabecera pública. `home` = estamos en la landing (anclajes locales y sección
 * activa); `active` marca la sección o la página actual.
 */
export function MarketingHeader({ active, home = false }: { active?: string | null; home?: boolean }) {
  const burgerRef = useRef<HTMLButtonElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  // El desplegable abierto. Se abre al pasar el ratón o al pulsar; se cierra al salir, con Esc, al
  // pulsar fuera o cuando el foco se va.
  const [open, setOpen] = useState<GroupKey | null>(null);
  const openedBy = useRef<"hover" | "press">("press");
  const closeTimer = useRef<number | null>(null);
  const focusFirst = useRef(false);
  const group = active ? GROUP_OF[active] : undefined;

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const cancelClose = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  useEffect(() => cancelClose, []);

  useEffect(() => {
    if (!open) return;
    const nav = navRef.current;
    if (focusFirst.current) {
      focusFirst.current = false;
      nav?.querySelector<HTMLElement>(`#lp-dd-${open} a`)?.focus();
    }
    const onDown = (e: PointerEvent) => {
      if (!nav?.contains(e.target as Node)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(null);
      nav?.querySelector<HTMLElement>(`[aria-controls="lp-dd-${open}"]`)?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Menú móvil: bloquea el scroll, deja la página inerte (así el Tab no se
  // escapa del diálogo), cierra con Esc y devuelve el foco al botón.
  useEffect(() => {
    if (!menuOpen) return;
    const root = document.getElementById("lp-root");
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    root?.setAttribute("inert", "");
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      root?.removeAttribute("inert");
      window.removeEventListener("keydown", onKey);
      burgerRef.current?.focus();
    };
  }, [menuOpen]);

  const close = () => setOpen(null);
  /** Lo que hace abrir y cerrar un desplegable, puesto en su <li>. */
  const groupProps = (k: GroupKey) => ({
    className: "lp-nav__item",
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      cancelClose();
      if (open !== k) openedBy.current = "hover";
      setOpen(k);
    },
    onPointerLeave: (e: React.PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      cancelClose();
      closeTimer.current = window.setTimeout(() => setOpen((o) => (o === k ? null : o)), 160);
    },
    onBlur: (e: React.FocusEvent<HTMLLIElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen((o) => (o === k ? null : o));
    },
  });
  const trigger = (k: GroupKey, label: string) => (
    <button
      type="button"
      className="lp-nav__trigger"
      aria-expanded={open === k}
      aria-controls={`lp-dd-${k}`}
      data-current={group === k ? "true" : undefined}
      onClick={() => {
        // Si lo abrió el ratón al pasar, el primer clic lo deja abierto en vez de cerrarlo.
        if (open === k && openedBy.current === "hover") openedBy.current = "press";
        else {
          openedBy.current = "press";
          setOpen(open === k ? null : k);
        }
      }}
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown") return;
        e.preventDefault();
        focusFirst.current = true;
        if (open === k) navRef.current?.querySelector<HTMLElement>(`#lp-dd-${k} a`)?.focus();
        else setOpen(k);
      }}
    >
      {label}
      <NavIcon name="chevron-down" size={14} />
    </button>
  );

  return (
    <>
      <ReferralRibbon />
      <header className="lp-nav" data-scrolled={scrolled}>
        {/* Hilo de progreso de lectura, en lima: lo mueve el scroll desde CSS; sin soporte, no se ve. */}
        <span className="lp-nav__progress" aria-hidden="true" />
        <div className="lp-wrap lp-nav__inner">
          <Link href="/" className="lp-brand" aria-label="Driony, inicio">
            <Wordmark size={19} />
          </Link>
          <nav ref={navRef} aria-label="Principal">
            <ul className="lp-nav__links">
              <li {...groupProps("producto")}>
                {trigger("producto", "Producto")}
                <div className="lp-dd lp-dd--product" id="lp-dd-producto" hidden={open !== "producto"}>
                  <ul className="lp-dd__list">
                    {PRODUCT.map((e) => (
                      <li key={e.key}>
                        <MenuLink entry={e} home={home} current={active === e.key} onPick={close} />
                      </li>
                    ))}
                  </ul>
                  <Link href={ADS.href!} className="lp-dd__feature" aria-current={active === ADS.key ? "true" : undefined} onClick={close}>
                    <Art3d name="megafono" />
                    <em>Nuevo</em>
                    <b>{ADS.label}</b>
                    <small>{ADS.text}</small>
                  </Link>
                  <p className="lp-dd__foot">
                    ¿Prefieres verlo con alguien?
                    <Link href="/empieza#demo" onClick={close}>
                      Agenda una demo <Arrow />
                    </Link>
                  </p>
                </div>
              </li>
              <li className="lp-nav__item">
                <Link href="/precios" aria-current={group === "precios" ? "true" : undefined}>
                  Precios
                </Link>
              </li>
              <li {...groupProps("recursos")}>
                {trigger("recursos", "Recursos")}
                <div className="lp-dd" id="lp-dd-recursos" hidden={open !== "recursos"}>
                  <ul className="lp-dd__list">
                    {RESOURCES.map((e) => (
                      <li key={e.key}>
                        <MenuLink entry={e} home={home} current={active === e.key} onPick={close} />
                      </li>
                    ))}
                  </ul>
                </div>
              </li>
            </ul>
          </nav>
          <div className="lp-nav__cta">
            <ThemeButton className="lp-theme" />
            <Link href="/login" className="lp-nav__login">
              Iniciar sesión
            </Link>
            <Link href="/register" className="lp-btn lp-btn--primary">
              Empezar gratis
            </Link>
            <button
              ref={burgerRef}
              type="button"
              className="lp-burger"
              aria-label="Abrir menú"
              aria-expanded={menuOpen}
              aria-controls="lp-menu"
              onClick={() => setMenuOpen(true)}
            >
              <Burger />
            </button>
          </div>
        </div>
      </header>

      {menuOpen && mounted && createPortal(<MobileMenu home={home} active={active} onClose={() => setMenuOpen(false)} />, document.body)}
    </>
  );
}

/** Pie público: enlaces, legal y el distintivo de partner de Meta. */
export function MarketingFooter({ home = false }: { home?: boolean }) {
  const snow = useSnow();
  return (
    <footer className="lp-foot">
      <MetaPixel />
      <div className="lp-wrap lp-foot__inner">
        <span className="lp-foot__brand">
          <span className="lp-brand">
            <Wordmark size={16} />
          </span>
          <span className="lp-foot__tag">Agentic Relationship Management</span>
        </span>
        <nav className="lp-foot__links" aria-label="Pie de página">
          <a href={sectionHref("soluciones", home)}>Soluciones</a>
          <Link href="/precios">Precios</Link>
          <Link href="/anuncios">Anuncios</Link>
          <Link href="/blog">Blog</Link>
          <Link href="/docs">Documentación</Link>
          <a href={GITHUB} target="_blank" rel="noopener noreferrer">
            GitHub
          </a>
          <a href={`mailto:${CONTACT}`}>Contacto</a>
          <Link href="/terms">Términos</Link>
          <Link href="/privacy">Privacidad</Link>
        </nav>
        <span className="lp-foot__right">
          <span className="lp-partner lp-partner--foot" title="Driony forma parte del programa de partners de Meta">
            <MetaMark />
            Meta Business Partner
          </span>
          {/* La nieve solo cae en la portada, y solo en Navidad: el botón, también. */}
          {home && snow !== null && (
            <button type="button" className="lp-snow-toggle" onClick={() => setSnow(!snow)}>
              {snow ? "Apagar la nieve" : "Encender la nieve"}
            </button>
          )}
          <ThemeSwitcher />
          <span>© 2026 Driony</span>
        </span>
      </div>
    </footer>
  );
}

/* ── Menú móvil: <dialog> modal (trampa de foco y Esc nativos), por portal ── */
function MobileMenu({ home, active, onClose }: { home: boolean; active?: string | null; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const firstRef = useRef<HTMLAnchorElement | null>(null);
  useEffect(() => {
    const d = dialogRef.current;
    if (d && !d.open) d.showModal();
    firstRef.current?.focus();
  }, []);
  return (
    <dialog
      ref={dialogRef}
      className="lp lp-menu"
      id="lp-menu"
      aria-label="Menú"
      lang="es"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={onClose}
    >
      <div className="lp-menu__top">
        <span className="lp-brand">
          <Wordmark size={19} />
        </span>
        <button type="button" className="lp-menu__close" aria-label="Cerrar menú" onClick={onClose}>
          <Close />
        </button>
      </div>
      <nav className="lp-menu__links" aria-label="Principal">
        <p className="lp-menu__group">Producto</p>
        {[...PRODUCT.slice(0, 2), ADS, ...PRODUCT.slice(2)].map((e, i) => (
          <a key={e.key} href={entryHref(e, home)} onClick={onClose} ref={i === 0 ? firstRef : undefined} aria-current={active === e.key ? "true" : undefined}>
            <NavIcon name={e.icon} size={18} />
            {e.label}
          </a>
        ))}
        <Link href="/precios" className="lp-menu__solo" onClick={onClose} aria-current={active === "precios" ? "true" : undefined}>
          Precios
        </Link>
        <p className="lp-menu__group">Recursos</p>
        {RESOURCES.map((e) => (
          <a key={e.key} href={entryHref(e, home)} onClick={onClose} aria-current={active === e.key ? "true" : undefined}>
            <NavIcon name={e.icon} size={18} />
            {e.label}
          </a>
        ))}
        <Link href="/empieza#demo" className="lp-menu__demo" onClick={onClose}>
          ¿Prefieres verlo con alguien? <span>Agenda una demo</span>
        </Link>
      </nav>
      <div className="lp-menu__cta">
        <Link href="/register" className="lp-btn lp-btn--primary lp-btn--lg" onClick={onClose}>
          Empezar gratis <Arrow />
        </Link>
        <Link href="/login" className="lp-btn lp-btn--ghost lp-btn--lg" onClick={onClose}>
          Iniciar sesión
        </Link>
      </div>
    </dialog>
  );
}

/* ── Iconografía (línea coherente, trazo 1.75) ── */
const S = {
  width: 18,
  height: 18,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.75,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

export function Logo() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 11.5a8 8 0 1 1 3.2 6.4L4 19l1.1-3.2A7.9 7.9 0 0 1 4 11.5Z" />
      <path d="M9 10.5c.4 2.2 2.3 4.1 4.5 4.5" />
    </svg>
  );
}
/** Logotipo de Meta, monocromo (hereda el color del texto). */
export function MetaMark() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="currentColor">
      <path d="M6.915 4.03c-1.968 0-3.683 1.28-4.871 3.113C.704 9.208 0 11.883 0 14.449c0 .706.07 1.369.21 1.973a6.624 6.624 0 0 0 .265.86 5.297 5.297 0 0 0 .371.761c.696 1.159 1.818 1.927 3.593 1.927 1.497 0 2.633-.671 3.965-2.444.76-1.012 1.144-1.626 2.663-4.32l.756-1.339.186-.325c.061.1.121.196.183.3l2.152 3.595c.724 1.21 1.665 2.556 2.47 3.314 1.046.987 1.992 1.22 3.06 1.22 1.075 0 1.876-.355 2.455-.843a3.743 3.743 0 0 0 .81-.973c.542-.939.861-2.127.861-3.745 0-2.72-.681-5.357-2.084-7.45-1.282-1.912-2.957-2.93-4.716-2.93-1.047 0-2.088.467-3.053 1.308-.652.57-1.257 1.29-1.82 2.05-.69-.875-1.335-1.547-1.958-2.056-1.182-.966-2.315-1.303-3.454-1.303zm10.16 2.053c1.147 0 2.188.758 2.992 1.999 1.132 1.748 1.647 4.195 1.647 6.4 0 1.548-.368 2.9-1.839 2.9-.58 0-1.027-.23-1.664-1.004-.496-.601-1.343-1.878-2.832-4.358l-.617-1.028a44.908 44.908 0 0 0-1.255-1.98c.07-.109.141-.224.211-.327 1.12-1.667 2.118-2.602 3.358-2.602zm-10.201.553c1.265 0 2.058.791 2.675 1.446.307.327.737.871 1.234 1.579l-1.02 1.566c-.757 1.163-1.882 3.017-2.837 4.338-1.191 1.649-1.81 1.817-2.486 1.817-.524 0-1.038-.237-1.383-.794-.263-.426-.464-1.13-.464-2.046 0-2.221.63-4.535 1.66-6.088.454-.687.964-1.226 1.533-1.533a2.264 2.264 0 0 1 1.088-.285z" />
    </svg>
  );
}

export function Burger() {
  return (
    <svg {...S} width="20" height="20">
      <path d="M3 6h18M3 12h18M3 18h18" />
    </svg>
  );
}
export function Close() {
  return (
    <svg {...S} width="20" height="20">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}
export function Arrow() {
  return (
    <svg {...S} width="17" height="17">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}
export function Check() {
  return (
    <svg {...S} width="16" height="16">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}
export function Minus() {
  return (
    <svg {...S} width="16" height="16">
      <path d="M5 12h14" />
    </svg>
  );
}
export function Pause() {
  return (
    <svg {...S} width="16" height="16" fill="currentColor" stroke="none">
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </svg>
  );
}
export function Play() {
  return (
    <svg {...S} width="16" height="16" fill="currentColor" stroke="none">
      <path d="M8 5.5v13l11-6.5z" />
    </svg>
  );
}
export function IconGit() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .5a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.2c-3.3.7-4-1.4-4-1.4-.6-1.4-1.4-1.8-1.4-1.8-1.1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1.1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-5.9 0-1.3.5-2.4 1.2-3.2-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.6 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.2 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .5Z" />
    </svg>
  );
}
