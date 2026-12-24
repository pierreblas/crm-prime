import type React from "react";
import Link from "next/link";
import { TRIAL_DAYS } from "@crm/shared";
import { Wordmark } from "@/components/BrandMark";
import { NavIcon } from "@/components/NavIcons";
import { diagnosisLink } from "@/features/dashboard/diagnosis";
import "./landing.css";
import { AdRequestForm } from "./AdRequestForm";
import { AdReveal } from "./AdReveal";
import { Art3d, type Art3dName } from "./Art3d";
import { Arrow, Check } from "./chrome";
import { MetaPixel } from "./MetaPixel";
import { ReferralRibbon } from "./ReferralRibbon";

// La página para agendar el diagnóstico sin costo (2026-12-24, «una página solo para agendar
// diagnóstico»). Sirve para una sola cosa: arriba, a la vista, está el formulario; sin menú, como
// /empieza. Lo que se envía entra a la consola y al CRM propio como «Diagnóstico», con el anuncio
// del que llegó la visita. Quien prefiere escribir tiene el WhatsApp de Driony con el mensaje hecho.

/** Lo que se lleva quien agenda. */
const TAKES: { icon: Art3dName; title: string; text: string }[] = [
  {
    icon: "lupa",
    title: "Dónde se te enfrían los leads",
    text: "Vemos cómo te llegan los clientes, quién les responde y cuánto esperan.",
  },
  {
    icon: "robot",
    title: "Qué puede atender un agente de IA",
    text: "Con tu catálogo y tus precios: qué responde solo y cuándo le pasa el chat a tu equipo.",
  },
  {
    icon: "flujo",
    title: "Por dónde empezar",
    text: "Te vas con los pasos para ponerlo en marcha, lo armes tú o lo implementemos contigo.",
  },
];

const STEPS = [
  ["Eliges el día", "Dejas tus datos y el día que te viene bien, por la mañana o por la tarde."],
  ["Confirmamos la hora por WhatsApp", "Te escribimos al número que dejaste para cerrar la hora."],
  ["Vemos tu caso", "Revisamos contigo cómo vendes hoy y te decimos qué haríamos primero."],
] as const;

const FAQ: { q: string; a: React.ReactNode }[] = [
  {
    q: "¿De verdad no cuesta?",
    a: "No cuesta y no te compromete a nada. Si después quieres usar Driony, eliges tu plan; si no, te quedas con lo que vimos.",
  },
  {
    q: "¿Tengo que tener una cuenta en Driony?",
    a: "No. Y si ya la tienes, mejor: revisamos cómo la estás usando y qué le falta.",
  },
  {
    q: "¿Quién debería estar en la sesión?",
    a: "Quien decide cómo se atiende a los clientes: el dueño, el gerente comercial o quien lleva al equipo de ventas.",
  },
  {
    q: "¿Tengo que preparar algo?",
    a: "Nada. Ayuda saber cuántas personas atienden tu WhatsApp, por dónde te llegan los clientes y qué preguntan más.",
  },
  {
    q: "¿Y si prefiero probarlo por mi cuenta?",
    a: (
      <>
        Puedes <Link href="/signup">crear tu cuenta</Link>: son {TRIAL_DAYS} días de Pro gratis, sin tarjeta.
      </>
    ),
  },
];

export function DiagnosisPage() {
  const whatsapp = diagnosisLink();
  return (
    <div className="lp lp-ad lp-dx" id="lp-root" lang="es">
      <AdReveal />
      <a href="#contenido" className="lp-skip">
        Saltar al contenido
      </a>
      <ReferralRibbon />
      <header className="lp-nav lp-ad-top">
        <div className="lp-wrap lp-nav__inner">
          <Link href="/" className="lp-brand" aria-label="Driony, ir a la portada">
            <Wordmark size={22} />
          </Link>
          <a href={whatsapp} className="lp-btn lp-btn--ghost lp-ad-top__cta" target="_blank" rel="noopener noreferrer" aria-label="Agendar por WhatsApp" data-cta="whatsapp">
            <NavIcon name="whatsapp" size={16} />
            <span>
              <span className="lp-dx-top__long">Agendar por </span>WhatsApp
            </span>
          </a>
        </div>
      </header>

      <main id="contenido">
        {/* ── Arriba: de qué va la sesión y, al lado, el formulario ── */}
        <section className="lp-dx-hero lp-petrol">
          <div className="lp-wrap lp-dx-hero__grid">
            <div className="lp-dx-hero__copy">
              <div className="lp-dx-hero__icon lp-anim" style={{ animationDelay: "0.02s" }}>
                <span data-live="">
                  <Art3d name="calendario" />
                </span>
              </div>
              <h1 className="lp-anim" style={{ animationDelay: "0.05s" }}>
                Agenda tu diagnóstico sin costo.
              </h1>
              <p className="lp-dx-hero__sub lp-anim" style={{ animationDelay: "0.15s" }}>
                Cuéntanos cómo vendes hoy por WhatsApp. Revisamos tu caso contigo y te decimos qué puede atender un agente de IA y qué conviene
                que siga en manos de tu equipo.
              </p>
              <ul className="lp-hero__proofs lp-anim" style={{ animationDelay: "0.22s" }} aria-label="Sin riesgo">
                <li>
                  <Check /> Sin costo
                </li>
                <li>
                  <Check /> Sin compromiso
                </li>
                <li>
                  <Check /> No necesitas tener cuenta
                </li>
              </ul>
            </div>

            <div className="lp-dx-hero__form lp-anim" style={{ animationDelay: "0.18s" }} id="agenda">
              <AdRequestForm variant="diagnosis" />
              <p className="lp-dx-hero__alt">
                ¿Prefieres escribirnos?{" "}
                <a href={whatsapp} target="_blank" rel="noopener noreferrer" data-cta="whatsapp">
                  Agenda por WhatsApp
                </a>
              </p>
            </div>

            <div className="lp-dx-takes lp-anim" style={{ animationDelay: "0.3s" }}>
              <h2>Lo que te llevas de la sesión</h2>
              <ul data-live="">
                {TAKES.map((t) => (
                  <li key={t.icon}>
                    <Art3d name={t.icon} />
                    <div>
                      <h3>{t.title}</h3>
                      <p>{t.text}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* ── Cómo se agenda, en tres pasos, junto a un equipo como el tuyo ── */}
        <section className="lp-section lp-dx-how" id="como">
          <div className="lp-wrap lp-dx-how__grid">
            <figure className="lp-ad-photo lp-dx-how__photo lp-reveal">
              <img
                src="/landing/empieza/equipo-ventas.webp"
                alt="Una gerente comercial y su equipo de ventas conversan en una sala de reuniones con vista a la ciudad"
                width={1400}
                height={1045}
                loading="lazy"
                decoding="async"
              />
            </figure>
            <div className="lp-reveal">
              <div className="lp-head lp-ad-head">
                <h2>Agendar toma un minuto.</h2>
              </div>
              <ol className="lp-dx-steps">
                {STEPS.map(([title, text]) => (
                  <li key={title}>
                    <h3>{title}</h3>
                    <p>{text}</p>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        {/* ── Preguntas ── */}
        <section className="lp-section lp-band lp-dx-faq" id="preguntas">
          <div className="lp-wrap">
            <div className="lp-faq lp-reveal">
              <h3>Antes de agendar</h3>
              {FAQ.map((f) => (
                <details key={f.q}>
                  <summary>{f.q}</summary>
                  <p>{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ── Cierre: el globo gigante ── */}
        <section className="lp-end lp-petrol">
          <div className="lp-bub lp-bub--out lp-end__giant lp-lime">
            <h2>¿Vemos tu caso esta semana?</h2>
            <p>Elige el día y te escribimos para confirmar la hora. O empieza por tu cuenta: {TRIAL_DAYS} días de Pro gratis, sin tarjeta.</p>
            <div className="lp-cta__row">
              <a href="#agenda" className="lp-btn lp-btn--primary lp-btn--lg" data-cta="diagnosis">
                Agendar mi diagnóstico <Arrow />
              </a>
              <Link href="/signup" className="lp-btn lp-btn--ghost lp-btn--lg" data-cta="trial">
                Prueba gratis {TRIAL_DAYS} días
              </Link>
            </div>
          </div>
          <div className="lp-end__sign" aria-hidden="true">
            <Wordmark size={46} />
          </div>
        </section>
      </main>

      <footer className="lp-foot lp-ad-foot">
        <div className="lp-wrap">
          <span>© {new Date().getFullYear()} Driony</span>
          <Link href="/">driony.com</Link>
          <Link href="/privacy">Privacidad</Link>
          <Link href="/terms">Términos</Link>
        </div>
        <MetaPixel />
      </footer>
    </div>
  );
}
