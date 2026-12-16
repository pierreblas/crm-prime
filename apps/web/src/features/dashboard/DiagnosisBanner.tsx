"use client";

import { useEffect, useState } from "react";
import { NavIcon } from "@/components/NavIcons";
import { DIAGNOSIS_HIDE_DAYS, DIAGNOSIS_HIDE_KEY, diagnosisHidden, diagnosisHideUntil, diagnosisLink } from "./diagnosis";

/**
 * «Agenda tu sesión de diagnóstico gratis» arriba del Panel, para el
 * administrador de cada empresa del SaaS. Se puede cerrar: vuelve a los 30 días.
 * `orgSlug` va en el mensaje para saber de qué empresa escriben.
 */
export function DiagnosisBanner({ orgSlug }: { orgSlug?: string | null }) {
  // Oculta hasta leer el navegador: así no aparece y desaparece al cargar.
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    setHidden(diagnosisHidden(window.localStorage.getItem(DIAGNOSIS_HIDE_KEY)));
  }, []);
  if (hidden) return null;

  const hide = () => {
    window.localStorage.setItem(DIAGNOSIS_HIDE_KEY, diagnosisHideUntil());
    setHidden(true);
  };

  return (
    <section className="dash__offer" data-diagnosis aria-label="Sesión de diagnóstico gratis">
      <span className="dash__offericon" aria-hidden="true">
        <NavIcon name="calendar" size={20} />
      </span>
      <div className="dash__offertext">
        <strong>Agenda tu sesión de diagnóstico gratis</strong>
        <span>Te ayudamos a sacarle más provecho a Driony. Escríbenos por WhatsApp y coordinamos el día.</span>
      </div>
      <a className="btn btn-primary" href={diagnosisLink(orgSlug)} target="_blank" rel="noopener noreferrer" data-diagnosis-link>
        <NavIcon name="whatsapp" size={15} />
        Agendar por WhatsApp
      </a>
      <button
        type="button"
        className="dash__offerclose"
        onClick={hide}
        aria-label={`Ocultar por ${DIAGNOSIS_HIDE_DAYS} días`}
        title={`Ocultar por ${DIAGNOSIS_HIDE_DAYS} días`}
        data-diagnosis-close
      >
        <NavIcon name="x" size={14} />
      </button>
    </section>
  );
}
