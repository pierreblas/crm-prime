import type React from "react";
import Link from "next/link";
import { TRIAL_DAYS } from "@crm/shared";
import { BrandMark, Wordmark } from "@/components/BrandMark";
import { NavIcon } from "@/components/NavIcons";
import { ChannelMark } from "@/features/inbox/ChannelMark";
import { INSTAGRAM_URL, WHATSAPP_HELLO, prettyWhatsapp, whatsappLink } from "./links";
import "./links.css";
import { MetaPixel } from "./MetaPixel";
import { ShareButton } from "./ShareButton";

/**
 * La página de enlaces (driony.com/links): lo que va en la biografía de Instagram en lugar de un
 * Linktree (2026-12-24, «quiero una página linktree así»). El logo, la frase, los iconos y tres
 * botones: la prueba gratis, el WhatsApp de Driony y el diagnóstico sin costo. Pensada para el
 * celular y para el navegador de Instagram: sin menú, un solo archivo de estilos y nada que cargar
 * antes de poder pulsar.
 *
 * `festive`: en Navidad (la misma temporada que la nieve de la portada) el logo lleva gorro.
 */

const TAGLINE = "Tu ejecutivo de ventas con IA, disponible las 24 horas del día.";

/** El gorro de Navidad del logo: tres piezas planas, sin sombra. */
function SantaHat() {
  return (
    <svg className="lk-avatar__hat" viewBox="0 0 66 52" aria-hidden="true">
      <path className="lk-avatar__hat-red" d="M8 37C9.5 20.5 20 7 33.5 7c12 0 21 7.8 25 19.5-6-4.3-12.2-4-15.5.6C44.3 30 45 33.5 45 37Z" />
      <rect className="lk-avatar__hat-white" x="3.5" y="33.5" width="46" height="12" rx="6" />
      <circle className="lk-avatar__hat-white" cx="58.5" cy="28.5" r="6" />
    </svg>
  );
}

function Art({ name }: { name: string }) {
  return <img src={`/landing/iconos/${name}.webp`} alt="" width={56} height={56} decoding="async" />;
}

type Entry = {
  key: string;
  href: string;
  external?: boolean;
  primary?: boolean;
  title: string;
  text: string;
  art: React.ReactNode;
};

export function LinksPage({ festive = false }: { festive?: boolean }) {
  const whatsapp = whatsappLink(WHATSAPP_HELLO);
  const entries: Entry[] = [
    {
      key: "trial",
      href: "/signup",
      primary: true,
      title: `Accede a ${TRIAL_DAYS} días gratis`,
      text: "Plan Pro completo, sin tarjeta",
      art: <Art name="robot" />,
    },
    {
      key: "whatsapp",
      href: whatsapp,
      external: true,
      title: "Escríbenos por WhatsApp",
      text: prettyWhatsapp(),
      art: (
        <span className="lk-link__wa">
          <NavIcon name="whatsapp" size={28} />
        </span>
      ),
    },
    {
      key: "diagnosis",
      href: "/diagnostico",
      title: "Agenda un diagnóstico sin costo",
      text: "Vemos tu caso contigo",
      art: <Art name="calendario" />,
    },
  ];

  return (
    <div className="lk" id="lk-root" lang="es">
      <div className="lk__top">
        <ShareButton title="Driony" text={TAGLINE} />
      </div>

      <main className="lk__main">
        <div className={festive ? "lk-avatar lk-avatar--festive" : "lk-avatar"}>
          <span className="lk-avatar__disc">
            {festive && (
              <svg className="lk-avatar__snow" viewBox="0 0 96 96" aria-hidden="true">
                <circle cx="17" cy="33" r="1.5" />
                <circle cx="13" cy="56" r="1.1" />
                <circle cx="24" cy="76" r="1.6" />
                <circle cx="47" cy="86" r="1.1" />
                <circle cx="73" cy="78" r="1.5" />
                <circle cx="84" cy="57" r="1.1" />
                <circle cx="31" cy="14" r="1.2" />
              </svg>
            )}
            <BrandMark size={58} />
          </span>
          {festive && <SantaHat />}
          <span className="lk-avatar__on" aria-hidden="true" />
        </div>

        <h1>Driony</h1>
        <p className="lk__tag">{TAGLINE}</p>

        <nav className="lk__social" aria-label="Redes y contacto">
          {INSTAGRAM_URL && (
            <a href={INSTAGRAM_URL} target="_blank" rel="noopener noreferrer" aria-label="Instagram de Driony" data-social="instagram">
              <ChannelMark kind="instagram" size={25} />
            </a>
          )}
          <Link href="/" aria-label="Sitio web de Driony" data-social="web">
            <NavIcon name="globe" size={26} />
          </Link>
          <a href={whatsapp} target="_blank" rel="noopener noreferrer" aria-label="WhatsApp de Driony" data-social="whatsapp">
            <NavIcon name="whatsapp" size={26} />
          </a>
        </nav>

        <nav aria-label="Enlaces" className="lk__nav">
          <ul className="lk__links">
            {entries.map((e, i) => {
              const inside = (
                <>
                  <span className="lk-link__art">{e.art}</span>
                  <span className="lk-link__text">
                    <strong>{e.title}</strong>
                    <small>{e.text}</small>
                  </span>
                  <span className="lk-link__go" aria-hidden="true">
                    <NavIcon name="arrow-right" size={18} />
                  </span>
                </>
              );
              const className = e.primary ? "lk-link lk-link--primary" : "lk-link";
              return (
                <li key={e.key} style={{ "--i": i } as React.CSSProperties}>
                  {e.external ? (
                    <a href={e.href} className={className} target="_blank" rel="noopener noreferrer" data-link={e.key}>
                      {inside}
                    </a>
                  ) : (
                    <Link href={e.href} className={className} data-link={e.key}>
                      {inside}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </nav>
      </main>

      <footer className="lk__foot">
        <Link href="/" className="lk__brand" aria-label="Driony, ir al sitio web">
          <Wordmark size={15} />
        </Link>
        <p>
          <Link href="/privacy">Privacidad</Link>
          <span aria-hidden="true"> · </span>
          <Link href="/terms">Términos</Link>
        </p>
        <MetaPixel />
      </footer>
    </div>
  );
}
