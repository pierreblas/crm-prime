"use client";

import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { PlatformReferralDto } from "@crm/shared";
import { confirmDialog } from "@/lib/confirm";
import { toast } from "@/lib/toast";
import { retirePlatformReferralCode, setPlatformReferralCode } from "@/lib/bff";
import { adminCodeDraft, codeMeta, codeTag, restoreMessage, retireMessage, setMessage } from "./referralCodesAdminText";

/**
 * Ficha de una empresa › sus códigos de referido: el de ahora, los anteriores
 * (que siguen valiendo) y los retirados. El operador puede ponerle otro (uno
 * que pide por soporte, o uno «oficial» para una campaña), retirar uno que no
 * debe existir (ofensivo, o que suplanta a otra marca) y devolverlo. Todo
 * queda en el diario.
 */
export function OrgReferralCodes({
  orgId,
  detail,
  onDone,
}: {
  orgId: string;
  detail: PlatformReferralDto;
  /** Deja la ficha al día con lo que devolvió el servidor y avisa. */
  onDone: (msg: string) => (detail: PlatformReferralDto) => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [raw, setRaw] = useState("");
  const [error, setError] = useState<string | null>(null);
  const draft = adminCodeDraft(raw, detail.codes);
  const close = () => {
    setEditing(false);
    setRaw("");
    setError(null);
  };
  const set = useMutation({
    mutationFn: (code: string) => setPlatformReferralCode(orgId, code),
    onSuccess: (d) => {
      onDone(`Su código ahora es ${d.code}`)(d);
      close();
    },
    onError: (e) => setError((e as Error).message),
  });
  const retire = useMutation({
    mutationFn: (v: { code: string; retired: boolean }) => retirePlatformReferralCode(orgId, v.code, v.retired),
    onSuccess: (d, v) => onDone(v.retired ? `Código ${v.code} retirado` : `Código ${v.code} devuelto`)(d),
    onError: (e) => toast.error((e as Error).message),
  });
  const busy = set.isPending || retire.isPending;
  const shown = error ?? draft.text;
  const tone = error ? "bad" : draft.tone;

  return (
    <div className="pc-codes" data-org-codes>
      <div className="pc-codes__head">
        <strong>Códigos de referido</strong>
        {!editing && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(true)} disabled={busy} data-org-code-change>
            {detail.code ? "Cambiar código" : "Ponerle un código"}
          </button>
        )}
      </div>

      {editing && (
        <form
          className="pc-codes__form"
          data-org-code-form
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.canSave || busy) return;
            void confirmDialog({ message: setMessage(draft.code, detail.code) }).then((ok) => ok && set.mutate(draft.code));
          }}
        >
          <label htmlFor={id}>Código nuevo</label>
          <div className="pc-codes__row">
            <input
              id={id}
              className="input"
              value={raw}
              maxLength={40}
              autoFocus
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="Ej. PIERRE"
              aria-invalid={tone === "bad"}
              aria-describedby={`${id}-estado`}
              onChange={(e) => {
                setRaw(e.target.value.toUpperCase());
                setError(null);
              }}
              onKeyDown={(e) => e.key === "Escape" && close()}
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={!draft.canSave || busy} data-org-code-save>
              {set.isPending ? "Guardando…" : "Guardar"}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={close}>
              Cancelar
            </button>
          </div>
          <p id={`${id}-estado`} className={`pc-codes__hint is-${tone}`} role="status" aria-live="polite" data-org-code-status={tone}>
            {shown}
          </p>
          <p className="pc-codes__hint">El que tiene ahora seguirá valiendo como anterior. Uno que es o fue de otra empresa no se puede dar.</p>
        </form>
      )}

      {detail.codes.length === 0 ? (
        <p className="pc-muted pc-codes__none">Aún no tiene código: se le crea uno al azar la primera vez que abre «Recomienda Driony» en su panel.</p>
      ) : (
        <ul className="pc-codes__list">
          {detail.codes.map((c) => {
            const tag = codeTag(c);
            return (
              <li key={c.code} data-org-code={c.code} data-state={tag.tone}>
                <code>{c.code}</code>
                <span className={`pc-chip pc-chip--code-${tag.tone}`}>{tag.label}</span>
                <span className="pc-codes__meta">{codeMeta(c)}</span>
                {c.retiredAt ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    onClick={() => void confirmDialog({ message: restoreMessage(c) }).then((ok) => ok && retire.mutate({ code: c.code, retired: false }))}
                    data-org-code-restore
                  >
                    Devolver
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    onClick={() => void confirmDialog({ message: retireMessage(c, detail.codes), danger: true }).then((ok) => ok && retire.mutate({ code: c.code, retired: true }))}
                    data-org-code-retire
                  >
                    Retirar
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
