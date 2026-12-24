"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import {
  BUSINESS_TYPE_KEYS,
  BUSINESS_TYPES,
  COUNTRIES,
  dialCodeOf,
  limaToday,
  marketingRequestSchema,
  phoneWithDefaultCountry,
  TRIAL_DAYS,
  type MarketingInterest,
} from "@crm/shared";
import { sendAdRequest } from "@/app/empieza/actions";
import { paisProbable } from "@/lib/country-guess";
import { NavIcon } from "@/components/NavIcons";
import { newEventId, trackMeta } from "@/lib/meta-pixel";
import { Check } from "./chrome";
import { requestedWhen } from "./request-when";

type Errors = Partial<Record<"name" | "phone" | "company" | "email" | "interest" | "preferredDate", string>>;

const INTERESTS: { value: MarketingInterest; title: string; text: string }[] = [
  { value: "implementation", title: "Que me lo implementen", text: "Lo armamos contigo y te lo entregamos funcionando." },
  { value: "meeting", title: "Una reunión para conocer Driony", text: "Te lo mostramos con tu caso y resolvemos tus dudas." },
];

/**
 * El formulario de «Te lo dejamos funcionando» (/empieza): implementación o reunión. Con
 * `variant="diagnosis"` es el de la página de diagnóstico (/diagnostico): no pregunta qué
 * necesitas, pide el día, y la solicitud entra como «Diagnóstico».
 */
export function AdRequestForm({ variant = "ads" }: { variant?: "ads" | "diagnosis" }) {
  const diagnosis = variant === "diagnosis";
  const [interest, setInterest] = useState<MarketingInterest>(diagnosis ? "diagnosis" : "implementation");
  const [pais, setPais] = useState("PE");
  const [errors, setErrors] = useState<Errors>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [done, setDone] = useState<{ name: string; when: string | null } | null>(null);
  const [pending, startTransition] = useTransition();
  const eventId = useRef<string | null>(null);
  const paisElegido = useRef(false);
  const today = limaToday();

  useEffect(() => {
    if (!paisElegido.current) setPais(paisProbable());
  }, []);

  // «Agenda una demo» trae #demo: deja marcada la reunión.
  useEffect(() => {
    if (diagnosis) return;
    const pick = () => {
      if (window.location.hash === "#demo") setInterest("meeting");
    };
    pick();
    window.addEventListener("hashchange", pick);
    return () => window.removeEventListener("hashchange", pick);
  }, [diagnosis]);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim();
    eventId.current ??= newEventId();
    const data = {
      name: text("name"),
      phone: phoneWithDefaultCountry(text("phone"), dialCodeOf(pais)),
      company: text("company"),
      email: text("email"),
      businessType: text("businessType") || undefined,
      interest,
      preferredDate: text("preferredDate") || undefined,
      preferredSlot: text("preferredSlot") || undefined,
      message: text("message"),
      website: text("website"),
      eventId: eventId.current,
    };
    const check = marketingRequestSchema.safeParse(data);
    if (!check.success) {
      const next: Errors = {};
      for (const issue of check.error.issues) {
        const k = issue.path[0] as keyof Errors;
        if (k && !next[k]) next[k] = issue.message;
      }
      setErrors(next);
      setGeneral(null);
      const first = Object.keys(next)[0];
      if (first) document.getElementById(`ad-${first}`)?.focus();
      return;
    }
    setErrors({});
    setGeneral(null);
    startTransition(async () => {
      const r = await sendAdRequest(data);
      if (r.ok) {
        trackMeta("Lead", eventId.current!);
        setDone({ name: data.name.split(" ")[0] ?? data.name, when: requestedWhen(data.preferredDate, data.preferredSlot) });
        return;
      }
      if (r.field && r.field in { name: 1, phone: 1, company: 1, email: 1, interest: 1, preferredDate: 1 }) setErrors({ [r.field]: r.error });
      else setGeneral(r.error);
    });
  }

  if (done) {
    return (
      <div className="lp-ad-done" role="status" data-ad-request-done>
        <span className="lp-ad-done__mark" aria-hidden="true">
          <Check />
        </span>
        {diagnosis ? (
          <>
            <h3>Listo, {done.name}. Recibimos tu pedido de diagnóstico.</h3>
            {done.when && (
              <p className="lp-ad-done__when" data-ad-request-when>
                <NavIcon name="calendar" size={17} />
                {done.when.charAt(0).toUpperCase() + done.when.slice(1)}
              </p>
            )}
            <p>
              Te escribimos por WhatsApp para confirmar la hora. Mientras tanto, puedes ir viendo Driony por dentro: {TRIAL_DAYS} días de Pro
              gratis, sin tarjeta.
            </p>
          </>
        ) : (
          <>
            <h3>Listo, {done.name}. Te escribimos por WhatsApp para coordinar.</h3>
            <p>Mientras tanto, si quieres ir viéndolo, puedes crear tu cuenta gratis: no hace falta tarjeta.</p>
          </>
        )}
        <a href="/signup" className="lp-btn lp-btn--ghost">
          Crear mi cuenta gratis
        </a>
      </div>
    );
  }

  const err = (k: keyof Errors) =>
    errors[k] ? (
      <span className="lp-ad-field__error" id={`ad-${k}-error`}>
        {errors[k]}
      </span>
    ) : null;
  const aria = (k: keyof Errors) => (errors[k] ? { "aria-invalid": true, "aria-describedby": `ad-${k}-error` } : {});
  const rubro = (
    <label className="lp-ad-field">
      <span>
        Rubro <em>opcional</em>
      </span>
      <select name="businessType" defaultValue="">
        <option value="">Elige tu rubro</option>
        {BUSINESS_TYPE_KEYS.map((k) => (
          <option key={k} value={k}>
            {BUSINESS_TYPES[k].label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <form className="lp-ad-form" onSubmit={submit} noValidate data-ad-request-form data-variant={variant}>
      {!diagnosis && (
      <fieldset className="lp-ad-choice" aria-describedby={errors.interest ? "ad-interest-error" : undefined}>
        <legend>¿Qué necesitas?</legend>
        <div className="lp-ad-choice__opts">
        {INTERESTS.map((o) => (
          <label key={o.value} className={`lp-ad-choice__opt${interest === o.value ? " is-on" : ""}`}>
            <input type="radio" name="interest" value={o.value} checked={interest === o.value} onChange={() => setInterest(o.value)} />
            <strong>{o.title}</strong>
            <span>{o.text}</span>
          </label>
        ))}
        </div>
        {err("interest")}
      </fieldset>
      )}

      <div className="lp-ad-grid">
        <label className="lp-ad-field">
          <span>Tu nombre</span>
          <input id="ad-name" name="name" autoComplete="name" maxLength={120} {...aria("name")} />
          {err("name")}
        </label>
        <label className="lp-ad-field">
          <span>Tu empresa</span>
          <input id="ad-company" name="company" autoComplete="organization" maxLength={120} {...aria("company")} />
          {err("company")}
        </label>
      </div>

      <div className="lp-ad-field">
        <label htmlFor="ad-phone">Tu WhatsApp</label>
        <div className="lp-ad-phone" data-invalid={errors.phone ? "true" : undefined}>
          <select
            aria-label="País"
            value={pais}
            onChange={(e) => {
              paisElegido.current = true;
              setPais(e.target.value);
            }}
          >
            {COUNTRIES.map((c) => (
              <option key={c.code} value={c.code}>
                +{dialCodeOf(c.code)} {c.name}
              </option>
            ))}
          </select>
          <input id="ad-phone" name="phone" type="tel" inputMode="tel" autoComplete="tel-national" placeholder="987 654 321" maxLength={30} {...aria("phone")} />
        </div>
        {err("phone")}
      </div>

      {/* En el diagnóstico el día va antes y el rubro después, a todo el ancho; el correo no se pide. */}
      {!diagnosis && (
      <div className="lp-ad-grid">
        <label className="lp-ad-field">
          <span>
            Correo <em>opcional</em>
          </span>
          <input id="ad-email" name="email" type="email" autoComplete="email" maxLength={200} {...aria("email")} />
          {err("email")}
        </label>
        {rubro}
      </div>
      )}

      <div className="lp-ad-grid">
        <label className="lp-ad-field">
          <span>
            {diagnosis ? "¿Qué día te viene bien?" : "¿Qué día te escribimos?"} <em>opcional</em>
          </span>
          <input id="ad-preferredDate" name="preferredDate" type="date" min={today} {...aria("preferredDate")} />
          {err("preferredDate")}
        </label>
        <fieldset className="lp-ad-field lp-ad-slots">
          <legend>
            ¿A qué hora? <em>opcional</em>
          </legend>
          <div>
            <label>
              <input type="radio" name="preferredSlot" value="morning" />
              Mañana
            </label>
            <label>
              <input type="radio" name="preferredSlot" value="afternoon" />
              Tarde
            </label>
          </div>
        </fieldset>
      </div>

      {diagnosis && rubro}

      <label className="lp-ad-field">
        <span>
          {diagnosis ? "¿Qué te gustaría resolver?" : "Cuéntanos de tu negocio"} <em>opcional</em>
        </span>
        <textarea
          name="message"
          rows={3}
          maxLength={500}
          placeholder={
            diagnosis
              ? "Por ejemplo: tardamos en responder, se nos enfrían los leads de los anuncios, no sabemos en qué etapa va cada venta"
              : "Qué vendes, cuántas personas atienden el WhatsApp, qué te gustaría resolver"
          }
        />
      </label>

      {/* Trampa para robots: fuera de la vista, sin tabulación ni autocompletar. */}
      <div className="lp-ad-trap" aria-hidden="true">
        <label>
          Tu web
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      {general && (
        <p className="lp-ad-general" role="alert">
          {general}
        </p>
      )}
      <button type="submit" className="lp-btn lp-btn--primary lp-btn--lg" disabled={pending} data-ad-request-submit>
        {pending ? "Enviando…" : diagnosis ? "Agendar mi diagnóstico" : interest === "meeting" ? "Quiero la reunión" : "Quiero que me lo implementen"}
      </button>
      <p className="lp-ad-note">
        {diagnosis ? "Te escribimos por WhatsApp para confirmar la hora." : "Te escribimos por WhatsApp para coordinar."} Usamos tus datos solo para
        responderte (<a href="/privacy">privacidad</a>).
      </p>
    </form>
  );
}
