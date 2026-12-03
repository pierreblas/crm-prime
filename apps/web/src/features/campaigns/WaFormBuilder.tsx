"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  WA_FORM_LABEL_MAX,
  WA_FORM_MAX_FIELDS,
  WA_FORM_MAX_OPTIONS,
  WA_FORM_OPTION_MAX,
  validateWaForm,
  waFormFieldId,
  type WaForm,
  type WaFormField,
  type WaFormFieldType,
} from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { ghostBtn, input, label, primaryBtn } from "./styles";

const TYPE_TEXT: Record<WaFormFieldType, string> = {
  text: "Texto corto",
  textarea: "Texto largo",
  email: "Correo",
  phone: "Teléfono",
  number: "Número",
  date: "Fecha",
  choice: "Elegir una opción",
  choices: "Elegir varias",
};

/** El formulario con el que empieza un botón nuevo: una pregunta para que se vea cómo queda. */
export const NEW_FORM: WaForm = {
  title: "Déjanos tus datos",
  intro: null,
  fields: [{ id: "tu_nombre", type: "text", label: "Tu nombre", required: true }],
  submitLabel: "Enviar",
};

const isChoice = (t: WaFormFieldType) => t === "choice" || t === "choices";

/**
 * Arma el formulario de WhatsApp de un botón «Abrir formulario»: una pantalla
 * con preguntas simples, con los límites de Meta en cada caja. Al crear la
 * plantilla, Driony lo publica en Meta.
 */
export function WaFormBuilder({
  form: initial,
  readOnly = false,
  onSave,
  onClose,
}: {
  form: WaForm;
  readOnly?: boolean;
  onSave: (form: WaForm) => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState<WaForm>(initial);
  const problem = validateWaForm(form);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function setField(i: number, next: Partial<WaFormField>) {
    setForm((f) => {
      const fields = f.fields.map((x, j) => (j === i ? { ...x, ...next } : x));
      // El nombre interno sale de la pregunta y no se repite.
      if (next.label !== undefined) {
        const taken = fields.filter((_, j) => j !== i).map((x) => x.id);
        fields[i] = { ...fields[i]!, id: waFormFieldId(next.label, taken) };
      }
      if (next.type && isChoice(next.type) && !(fields[i]!.options ?? []).length) fields[i] = { ...fields[i]!, options: ["", ""] };
      return { ...f, fields };
    });
  }
  function addField() {
    setForm((f) => {
      const taken = f.fields.map((x) => x.id);
      return { ...f, fields: [...f.fields, { id: waFormFieldId("Pregunta", taken), type: "text", label: "", required: true }] };
    });
  }
  function move(i: number, by: number) {
    setForm((f) => {
      const fields = [...f.fields];
      const j = i + by;
      if (j < 0 || j >= fields.length) return f;
      [fields[i], fields[j]] = [fields[j]!, fields[i]!];
      return { ...f, fields };
    });
  }
  function clean(f: WaForm): WaForm {
    return {
      title: f.title.trim(),
      intro: f.intro?.trim() || null,
      submitLabel: f.submitLabel.trim(),
      fields: f.fields.map((x) => ({
        ...x,
        label: x.label.trim(),
        ...(isChoice(x.type) ? { options: (x.options ?? []).map((o) => o.trim()).filter(Boolean) } : { options: undefined }),
      })),
    };
  }

  // En el body: el editor está dentro de una caja animada, y un `fixed` ahí
  // quedaría atrapado en ella en vez de cubrir la pantalla.
  return createPortal(
    <div className="confirm-backdrop confirm-backdrop--top" onClick={onClose}>
      <div
        className="confirm-dialog agenda-dialog agenda-dialog--wide waf"
        role="dialog"
        aria-modal="true"
        aria-labelledby="waf-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="agenda-dialog__head">
          <h2 id="waf-title" className="agenda-dialog__title">
            {readOnly ? "Formulario de este botón" : "Formulario de WhatsApp"}
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar">
            <NavIcon name="x" size={16} />
          </button>
        </header>

        <div className="agenda-dialog__body waf__body">
          <div className="waf__edit">
            <p className="waf__hint">
              Se abre dentro de WhatsApp al pulsar el botón, y las respuestas llegan al chat. Al crear la plantilla,
              Driony lo publica en Meta, que pide tener la empresa verificada.
              {readOnly && " Este ya está publicado: para cambiarlo, crea otra plantilla."}
            </p>
            <fieldset disabled={readOnly} className="waf__fields">
              <div>
                <div style={label}>Título (arriba del formulario)</div>
                <input style={input} maxLength={30} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
              </div>
              <div>
                <div style={label}>Texto antes de las preguntas (opcional)</div>
                <textarea
                  style={{ ...input, minHeight: 56, resize: "vertical", fontFamily: "inherit" }}
                  maxLength={300}
                  value={form.intro ?? ""}
                  placeholder="Te respondemos hoy mismo."
                  onChange={(e) => setForm({ ...form, intro: e.target.value })}
                />
              </div>

              <div style={label}>Preguntas</div>
              {form.fields.map((f, i) => {
                const max = WA_FORM_LABEL_MAX[f.type];
                return (
                  <div key={i} className="waf__q" data-form-field={i + 1}>
                    <div className="waf__q-row">
                      <select
                        style={{ ...input, width: 170, flex: "none" }}
                        value={f.type}
                        aria-label={`Tipo de la pregunta ${i + 1}`}
                        onChange={(e) => setField(i, { type: e.target.value as WaFormFieldType })}
                      >
                        {(Object.keys(TYPE_TEXT) as WaFormFieldType[]).map((t) => (
                          <option key={t} value={t}>
                            {TYPE_TEXT[t]}
                          </option>
                        ))}
                      </select>
                      <input
                        style={{ ...input, flex: 1, minWidth: 140 }}
                        value={f.label}
                        maxLength={max}
                        placeholder={`Pregunta (hasta ${max} caracteres)`}
                        aria-label={`Pregunta ${i + 1}`}
                        onChange={(e) => setField(i, { label: e.target.value })}
                      />
                    </div>
                    {isChoice(f.type) && (
                      <div className="waf__options">
                        {(f.options ?? []).map((o, k) => (
                          <div key={k} className="waf__q-row">
                            <span className={`waf__mark${f.type === "choices" ? " is-box" : ""}`} aria-hidden />
                            <input
                              style={{ ...input, flex: 1 }}
                              value={o}
                              maxLength={WA_FORM_OPTION_MAX}
                              placeholder={`Opción ${k + 1}`}
                              aria-label={`Opción ${k + 1} de la pregunta ${i + 1}`}
                              onChange={(e) => setField(i, { options: (f.options ?? []).map((x, m) => (m === k ? e.target.value : x)) })}
                            />
                            <button
                              type="button"
                              style={ghostBtn}
                              aria-label={`Quitar la opción ${k + 1}`}
                              onClick={() => setField(i, { options: (f.options ?? []).filter((_, m) => m !== k) })}
                            >
                              <NavIcon name="x" size={12} />
                            </button>
                          </div>
                        ))}
                        {(f.options ?? []).length < WA_FORM_MAX_OPTIONS && (
                          <button type="button" style={{ ...ghostBtn, alignSelf: "flex-start" }} onClick={() => setField(i, { options: [...(f.options ?? []), ""] })}>
                            + Opción
                          </button>
                        )}
                      </div>
                    )}
                    <div className="waf__q-row waf__q-tools">
                      <label className="waf__check">
                        <input type="checkbox" checked={f.required} onChange={(e) => setField(i, { required: e.target.checked })} />
                        Obligatoria
                      </label>
                      <span style={{ flex: 1 }} />
                      <button type="button" style={ghostBtn} disabled={i === 0} aria-label={`Subir la pregunta ${i + 1}`} onClick={() => move(i, -1)}>
                        <NavIcon name="arrow-up" size={12} />
                      </button>
                      <button type="button" style={ghostBtn} disabled={i === form.fields.length - 1} aria-label={`Bajar la pregunta ${i + 1}`} onClick={() => move(i, 1)}>
                        <NavIcon name="arrow-down" size={12} />
                      </button>
                      <button
                        type="button"
                        style={{ ...ghostBtn, color: "var(--danger)" }}
                        disabled={form.fields.length === 1}
                        onClick={() => setForm({ ...form, fields: form.fields.filter((_, j) => j !== i) })}
                      >
                        Quitar
                      </button>
                    </div>
                  </div>
                );
              })}
              {form.fields.length < WA_FORM_MAX_FIELDS && (
                <button type="button" style={{ ...ghostBtn, alignSelf: "flex-start" }} onClick={addField}>
                  + Añadir pregunta
                </button>
              )}

              <div>
                <div style={label}>Texto del botón de enviar</div>
                <input style={input} maxLength={35} value={form.submitLabel} onChange={(e) => setForm({ ...form, submitLabel: e.target.value })} />
              </div>
            </fieldset>
          </div>

          <div className="waf__preview" aria-label="Vista previa del formulario">
            <WaFormPreview form={form} />
          </div>
        </div>

        <footer className="agenda-dialog__foot">
          {!readOnly && problem && (
            <span className="waf__problem" role="status">
              {problem}
            </span>
          )}
          <button type="button" style={ghostBtn} onClick={onClose}>
            {readOnly ? "Cerrar" : "Cancelar"}
          </button>
          {!readOnly && (
            <button type="button" style={primaryBtn} disabled={!!problem} onClick={() => onSave(clean(form))}>
              Guardar formulario
            </button>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/** Cómo se verá el formulario en el celular, aproximado. */
export function WaFormPreview({ form }: { form: WaForm }) {
  return (
    <div className="waf-phone">
      <div className="waf-phone__bar">
        <NavIcon name="x" size={14} />
        <span>{form.title || "Formulario"}</span>
      </div>
      <div className="waf-phone__body">
        {form.intro?.trim() && <p className="waf-phone__intro">{form.intro}</p>}
        {form.fields.map((f, i) => (
          <div key={i} className="waf-phone__field">
            {isChoice(f.type) ? (
              <>
                <div className="waf-phone__label">
                  {f.label || "Pregunta"}
                  {!f.required && <span> (opcional)</span>}
                </div>
                {(f.options ?? []).filter((o) => o.trim()).map((o, k) => (
                  <div key={k} className="waf-phone__option">
                    <span className={`waf__mark${f.type === "choices" ? " is-box" : ""}`} aria-hidden />
                    {o}
                  </div>
                ))}
              </>
            ) : (
              <div className={`waf-phone__input${f.type === "textarea" ? " is-tall" : ""}`}>
                {f.label || "Pregunta"}
                {!f.required && " (opcional)"}
                {f.type === "date" && <NavIcon name="calendar" size={14} />}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="waf-phone__submit">{form.submitLabel || "Enviar"}</div>
    </div>
  );
}
