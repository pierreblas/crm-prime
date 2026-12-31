"use client";

import { useEffect, useId, useRef, useState } from "react";
import { formatCents } from "@crm/shared";

type Offer = { code: string | null; name: string; amount: string };

/** Lo que responde la web: quién recomienda, cuánto se descuenta y con qué código. */
function readOffer(d: unknown): Offer | null {
  const o = d as { name?: unknown; welcomeCents?: unknown; currency?: unknown; code?: unknown } | null;
  if (!o || typeof o.name !== "string" || !o.name) return null;
  if (typeof o.welcomeCents !== "number" || o.welcomeCents <= 0 || typeof o.currency !== "string") return null;
  return { name: o.name, amount: formatCents(o.welcomeCents, o.currency), code: typeof o.code === "string" ? o.code : null };
}

/**
 * El código de invitación en el registro. Quien llegó con el enlace de un
 * cliente ve quién lo recomienda y su descuento, como antes. Quien no (oyó el
 * código en un video) tiene dónde escribirlo: «¿Tienes un código de
 * invitación?». Al aplicarlo queda guardado igual que con el enlace, así que
 * el registro no cambia. Es opcional y nunca frena la creación de la cuenta.
 *
 * Con el programa de referidos apagado no hay códigos que valgan y esto no
 * pinta nada: ni la nota ni el campo.
 */
export function ReferralCodeBox() {
  const [offer, setOffer] = useState<Offer | null>(null);
  /** null: aún no se sabe si el programa está encendido (no se pinta nada). */
  const [ready, setReady] = useState(false);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    let alive = true;
    fetch("/api/referral", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive) return;
        setOffer(readOffer(d));
        // Sin enlace, el campo solo se ofrece si el programa está encendido.
        setReady(!!readOffer(d) || (d as { open?: unknown } | null)?.open === true);
      })
      .catch(() => {
        /* sin nota ni campo: el registro no depende de esto */
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  async function apply() {
    const code = value.trim();
    if (!code || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/referral/apply", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
      const d = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      const next = res.ok && d?.ok ? readOffer(d) : null;
      if (next) {
        setOffer(next);
        setEditing(false);
        setValue("");
      } else {
        setError(d?.error ?? "No pudimos comprobar el código ahora. Inténtalo de nuevo.");
      }
    } catch {
      setError("No pudimos comprobar el código ahora. Inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  if (!ready) return null;

  return (
    <div className="ref-code" data-referral-code={offer ? "applied" : editing ? "editing" : "idle"}>
      {offer && !editing && (
        <p className="ref-code__note" role="status" data-referral-ribbon="note">
          <span>
            Te recomienda <strong>{offer.name}</strong>: {offer.amount} menos en tu primer pago.
          </span>
          <span className="ref-code__meta">
            {offer.code ? <>Código {offer.code} · </> : null}
            <button type="button" className="ref-code__link" onClick={() => setEditing(true)}>
              Usar otro código
            </button>
          </span>
        </p>
      )}
      {!offer && !editing && (
        <button type="button" className="ref-code__link" onClick={() => setEditing(true)} data-referral-open>
          ¿Tienes un código de invitación?
        </button>
      )}
      {editing && (
        <div className="ref-code__form">
          <label htmlFor={id} className="ref-code__label">
            Código de invitación <span>(opcional)</span>
          </label>
          <div className="ref-code__row">
            <input
              id={id}
              ref={input}
              className="ref-code__input"
              value={value}
              maxLength={40}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="Ej. PIERRE"
              aria-invalid={!!error}
              aria-describedby={`${id}-estado`}
              // En mayúsculas ya al escribir: así se ve como lo dijeron en el video.
              onChange={(e) => {
                setValue(e.target.value.toUpperCase());
                setError(null);
              }}
              onKeyDown={(e) => {
                // Dentro del formulario de registro: Intro aplica el código, no envía el registro.
                if (e.key === "Enter") {
                  e.preventDefault();
                  void apply();
                }
                if (e.key === "Escape") setEditing(false);
              }}
            />
            <button type="button" className="ref-code__apply" onClick={() => void apply()} disabled={busy || !value.trim()} data-referral-apply>
              {busy ? "Comprobando…" : "Aplicar"}
            </button>
            <button type="button" className="ref-code__link" onClick={() => (setEditing(false), setError(null))}>
              Cancelar
            </button>
          </div>
          <p id={`${id}-estado`} className={`ref-code__status${error ? " is-error" : ""}`} role="status" aria-live="polite">
            {error ?? "El que te dio quien te recomendó Driony. Si no tienes, déjalo así."}
          </p>
        </div>
      )}
    </div>
  );
}
