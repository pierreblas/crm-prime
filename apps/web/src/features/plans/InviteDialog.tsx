"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { REFERRAL_INVITE_MAX_PER_DAY, formatCents, type ReferralInviteResultDto, type ReferralStateDto } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { sendReferralInvites } from "@/lib/bff";
import { toast } from "@/lib/toast";
import { useLocale } from "@/i18n/I18nProvider";
import { inviteDraft, inviteResultLines, inviteShareText } from "./inviteFormat";
import { REFERRALS_KEY } from "./referralQuery";

/**
 * «Invitar»: la ventana del botón de la cabecera (y de Ajustes › Plan). El
 * enlace de la empresa a un clic, por WhatsApp o, si el servidor tiene correo
 * del sistema, por correo: se escriben las direcciones y Driony les manda la
 * invitación, una sola vez a cada una y con un cupo al día.
 *
 * Solo se abre con el programa encendido y el enlace ya creado.
 */
export function InviteDialog({ state, onClose }: { state: ReferralStateDto; onClose: () => void }) {
  const locale = useLocale();
  const queryClient = useQueryClient();
  const [raw, setRaw] = useState("");
  const [left, setLeft] = useState(state.invitesLeftToday);
  const [result, setResult] = useState<ReferralInviteResultDto | null>(null);
  const field = useRef<HTMLInputElement | null>(null);
  const copyButton = useRef<HTMLButtonElement | null>(null);
  // Cerrar al pulsar fuera solo si la pulsación empezó fuera: seleccionar el
  // texto del campo y soltar el ratón sobre el fondo no debe tirar lo escrito.
  const pressedOutside = useRef(false);

  const url = state.url ?? "";
  const money = (cents: number) => formatCents(cents, state.currency);
  const welcome = money(state.welcomeOfferCents);
  const draft = inviteDraft(raw, left);
  const share = `https://wa.me/?text=${encodeURIComponent(inviteShareText(url, welcome))}`;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    // Sin correo del sistema no hay campo: el foco entra igual en la ventana.
    (field.current ?? copyButton.current)?.focus();
  }, []);

  const send = useMutation({
    mutationFn: () => sendReferralInvites({ emails: draft.emails, locale: locale === "en" ? "en" : "es" }),
    onSuccess: (r) => {
      setResult(r);
      setLeft(r.leftToday);
      // Lo que salió se quita del campo; lo que falló se queda para reintentar.
      setRaw(r.skipped.filter((s) => s.reason === "failed").map((s) => s.email).join(", "));
      void queryClient.invalidateQueries({ queryKey: REFERRALS_KEY });
      field.current?.focus();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const copy = () =>
    navigator.clipboard.writeText(url).then(
      () => toast.success("Enlace copiado"),
      () => toast.error("No se pudo copiar: selecciónalo y cópialo a mano."),
    );

  const lines = result ? inviteResultLines(result) : null;

  return createPortal(
    <div
      className="confirm-backdrop confirm-backdrop--top"
      onMouseDown={(e) => {
        pressedOutside.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pressedOutside.current) onClose();
      }}
    >
      <div className="invite-dlg" role="dialog" aria-modal="true" aria-labelledby="invite-dlg-title" data-invite-dialog>
        <section className="confirm-dialog invite-dlg__card">
          <header className="invite-dlg__head">
            <h3 id="invite-dlg-title">Invita a otro negocio</h3>
            <button ref={copyButton} type="button" className="invite-dlg__copy" onClick={() => void copy()} data-invite-copy>
              <NavIcon name="link" size={15} />
              Copiar enlace
            </button>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar">
              <NavIcon name="x" size={15} />
            </button>
          </header>
          <p className="invite-dlg__how">
            Quien cree su cuenta con tu enlace paga {welcome} menos en su primer pago. Tú ganas {money(state.rewardCentsPerMonth)} de saldo por cada mes que pague su plan.
          </p>

          {state.emailInvites && (
            <form
              className="invite-dlg__form"
              onSubmit={(e) => {
                e.preventDefault();
                if (draft.emails.length && !send.isPending) send.mutate();
              }}
            >
              <input
                ref={field}
                className="field"
                type="text"
                inputMode="email"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="Correos separados por coma"
                aria-label="Correos a los que invitar"
                aria-invalid={draft.error ? true : undefined}
                aria-describedby="invite-dlg-msg"
                value={raw}
                readOnly={send.isPending}
                onChange={(e) => {
                  setRaw(e.target.value);
                  setResult(null);
                }}
                data-invite-emails
              />
              <button type="submit" className="btn btn-primary" disabled={!draft.emails.length || send.isPending} data-invite-send>
                {send.isPending ? "Enviando…" : draft.emails.length > 1 ? `Enviar ${draft.emails.length} invitaciones` : "Enviar invitación"}
              </button>
            </form>
          )}

          <div id="invite-dlg-msg" className="invite-dlg__msg" aria-live="polite">
            {draft.error ? (
              <p className="invite-dlg__error" role="alert" data-invite-error>
                {draft.error}
              </p>
            ) : lines ? (
              <>
                {lines.ok && (
                  <p className="invite-dlg__ok" data-invite-ok>
                    <NavIcon name="check" size={15} />
                    {lines.ok}
                  </p>
                )}
                {lines.notes.map((note) => (
                  <p key={note} className="invite-dlg__note" data-invite-note>
                    {note}
                  </p>
                ))}
              </>
            ) : null}
          </div>
        </section>

        <section className="confirm-dialog invite-dlg__card">
          <div className="invite-dlg__row">
            <span className="invite-dlg__label">Tu enlace</span>
            <code data-invite-url>{url}</code>
            <a className="btn btn-soft btn-sm" href={share} target="_blank" rel="noreferrer" data-invite-whatsapp>
              <NavIcon name="whatsapp" size={15} />
              Enviar por WhatsApp
            </a>
          </div>
          <p className="invite-dlg__foot">
            {state.emailInvites && (
              <span data-invite-left>
                Hoy te {left === 1 ? "queda 1 invitación" : `quedan ${left} invitaciones`} por correo de {REFERRAL_INVITE_MAX_PER_DAY}. Driony le escribe a cada dirección una sola vez y le dice que la
                invita tu empresa.{" "}
              </span>
            )}
            <Link href="/settings?tab=plan#recomienda" onClick={onClose}>
              Ver mis referidos y mi saldo
            </Link>
          </p>
        </section>
      </div>
    </div>,
    document.body,
  );
}
