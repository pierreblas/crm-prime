"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cleanReferralCode, referralCodeProblem, type ReferralStateDto } from "@crm/shared";
import { checkReferralCode, setReferralCode } from "@/lib/bff";
import { toast } from "@/lib/toast";
import { codeDraft, codesLeftText, retiredCodesText, videoLine } from "./referralCodeText";
import { REFERRALS_KEY } from "./referralQuery";

/**
 * El código de referido de la empresa y cómo elegir el propio («PIERRE» en vez
 * de «K7M2QXA»): es lo que se dice en un video, y quien lo oye lo escribe al
 * crear su cuenta. Mientras se escribe se va diciendo si está libre. El código
 * anterior no se pierde: sigue valiendo y se puede volver a él.
 */
export function ReferralCodeEditor({ state }: { state: ReferralStateDto }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [raw, setRaw] = useState("");
  const [serverError, setServerError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const code = cleanReferralCode(raw);

  // Se pregunta con un pequeño retardo, para no consultar en cada tecla.
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setAsked(code), 350);
    return () => clearTimeout(t);
  }, [code]);
  const worthAsking = editing && !!asked && asked !== state.code && !referralCodeProblem(asked, { reserved: !state.oldCodes.includes(asked) });
  const check = useQuery({
    queryKey: ["referrals", "code-check", asked],
    queryFn: () => checkReferralCode(asked),
    enabled: worthAsking,
    retry: false,
    staleTime: 15_000,
  });
  const draft = codeDraft(raw, state.code, check.data ?? null, asked !== code || (worthAsking && check.isFetching), state.oldCodes);

  const save = useMutation({
    mutationFn: () => setReferralCode(raw),
    onSuccess: (fresh) => {
      queryClient.setQueryData(REFERRALS_KEY, fresh);
      void queryClient.invalidateQueries({ queryKey: ["referrals", "code-check"] });
      toast.success(`Tu código ahora es ${fresh.code}. El anterior sigue valiendo.`);
      setEditing(false);
      setRaw("");
      setServerError(null);
    },
    onError: (e) => setServerError((e as Error).message),
  });

  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  if (!state.code) return null;
  const canPickNew = state.codesLeft > 0;

  if (!editing) {
    return (
      <div data-referral-code-block>
        <div className="plan-ref__link plan-ref__code">
          <span className="plan-ref__label">Tu código</span>
          <code data-referral-code>{state.code}</code>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(true)} data-referral-code-edit>
            {state.codeIsCustom ? "Cambiar" : "Elegir el mío"}
          </button>
        </div>
        <p className="plan-ref__how plan-ref__say">
          Para decirlo en un video: {videoLine(state.code, state.url)} Quien lo oiga lo escribe en «¿Tienes un código de invitación?», al registrarse.
          {state.oldCodes.length > 0 && <> También siguen valiendo tus códigos anteriores: {state.oldCodes.join(", ")}.</>}
        </p>
        {state.retiredCodes.length > 0 && (
          <p className="plan-ref__how plan-ref__retired" data-referral-retired>
            {retiredCodesText(state.retiredCodes)}
          </p>
        )}
      </div>
    );
  }

  const shown = serverError ?? draft.text;
  const tone = serverError ? "bad" : draft.tone;
  return (
    <form
      className="plan-ref__link plan-ref__code is-editing"
      data-referral-code-block="editing"
      onSubmit={(e) => {
        e.preventDefault();
        if (draft.canSave && !save.isPending) save.mutate();
      }}
    >
      <label className="plan-ref__label" htmlFor={id}>
        Tu código
      </label>
      <input
        id={id}
        ref={input}
        className="field field-sm plan-ref__code-input"
        value={raw}
        maxLength={40}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        placeholder={canPickNew ? "Ej. PIERRE" : "Uno de tus anteriores"}
        aria-invalid={tone === "bad"}
        aria-describedby={`${id}-estado`}
        // En mayúsculas ya al escribir: así se ve como va a quedar.
        onChange={(e) => {
          setRaw(e.target.value.toUpperCase());
          setServerError(null);
        }}
        onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
      />
      <button type="submit" className="btn btn-primary btn-sm" disabled={!draft.canSave || save.isPending} data-referral-code-save>
        {save.isPending ? "Guardando…" : "Guardar"}
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() => {
          setEditing(false);
          setRaw("");
          setServerError(null);
        }}
      >
        Cancelar
      </button>
      <p id={`${id}-estado`} className={`plan-ref__code-status is-${tone}`} role="status" aria-live="polite" data-referral-code-status={tone}>
        {shown}
      </p>
      <p className="plan-ref__how">
        Tu código de ahora ({state.code}) seguirá valiendo: los enlaces y videos que ya compartiste no se pierden. {codesLeftText(state.codesLeft)}
      </p>
      {state.oldCodes.length > 0 && (
        <p className="plan-ref__how plan-ref__old">
          Volver a uno anterior:{" "}
          {state.oldCodes.map((c) => (
            <button key={c} type="button" className="plan-ref__old-code" onClick={() => (setRaw(c), setServerError(null))}>
              {c}
            </button>
          ))}
        </p>
      )}
    </form>
  );
}
