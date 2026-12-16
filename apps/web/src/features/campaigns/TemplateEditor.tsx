"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  CreateTemplateInput,
  HeaderFormat,
  TemplateButton,
  TemplateCard,
  TemplateCategory,
  TemplateDto,
  TemplateHeader,
  WaForm,
} from "@crm/shared";
import { createTemplate, deleteTemplate, mediaSrc, submitTemplate, updateTemplate, uploadMedia } from "@/lib/bff";
import { confirmDialog } from "@/lib/confirm";
import { toast } from "@/lib/toast";
import { NavIcon, type IconName } from "@/components/NavIcons";
import { CarouselEditor, NEW_CARDS } from "./CarouselEditor";
import { NEW_FORM, WaFormBuilder } from "./WaFormBuilder";
import { StageChip } from "./StageChip";
import { TemplatePreview } from "./TemplatePreview";
import { LANGUAGES, buttonProblem, copyName, extractVars, nextVar, readiness } from "./templateFormat";

const HEADER_OPTIONS: { value: HeaderFormat | "NONE"; text: string; icon: IconName }[] = [
  { value: "NONE", text: "Ninguno", icon: "minus" },
  { value: "TEXT", text: "Texto", icon: "note" },
  { value: "IMAGE", text: "Imagen", icon: "image" },
  { value: "VIDEO", text: "Video", icon: "video" },
  { value: "DOCUMENT", text: "Documento", icon: "file" },
  { value: "LOCATION", text: "Ubicación", icon: "map-pin" },
];

const MEDIA = {
  IMAGE: { what: "una imagen", accept: "image/jpeg,image/png", kinds: "JPG o PNG" },
  VIDEO: { what: "un video", accept: "video/mp4", kinds: "MP4" },
  DOCUMENT: { what: "un documento", accept: ".pdf,.doc,.docx,.xls,.xlsx,.txt,.csv", kinds: "PDF, Word o Excel" },
} as const;

const BUTTON_OPTIONS: { value: TemplateButton["type"]; text: string; icon: IconName; max: number }[] = [
  { value: "QUICK_REPLY", text: "Respuesta rápida", icon: "reply", max: 10 },
  { value: "URL", text: "Ir a una web", icon: "link", max: 2 },
  { value: "PHONE_NUMBER", text: "Llamar", icon: "phone", max: 1 },
  { value: "COPY_CODE", text: "Copiar código", icon: "copy", max: 1 },
  { value: "FLOW", text: "Abrir formulario", icon: "note", max: 1 },
];

const CATEGORIES: { value: TemplateCategory; text: string; help: string }[] = [
  { value: "MARKETING", text: "Marketing", help: "Promociones, novedades y ofertas." },
  { value: "UTILITY", text: "Utilidad", help: "Avisos de algo que el cliente pidió: pedidos, citas, pagos." },
];

/** Lo que Meta no exige para guardar un borrador, pero sí para revisarlo. */
const ONLY_FOR_META = new Set(["examples", "header-file", "cards"]);

function newButton(type: TemplateButton["type"]): TemplateButton {
  switch (type) {
    case "QUICK_REPLY":
      return { type, text: "" };
    case "URL":
      return { type, text: "", url: "https://" };
    case "PHONE_NUMBER":
      return { type, text: "", phoneNumber: "" };
    case "COPY_CODE":
      return { type, example: "" };
    case "FLOW":
      return { type, text: "Llenar formulario", flowId: null, form: NEW_FORM };
  }
}

/** Los botones de la copia: un formulario de Driony se vuelve a publicar con la plantilla nueva. */
function copyButtons(buttons: TemplateButton[]): TemplateButton[] {
  return buttons.map((b) => (b.type === "FLOW" && b.form ? { ...b, flowId: null } : b));
}

/**
 * El editor de una plantilla de WhatsApp, en su propia pantalla: el formulario a
 * la izquierda y, a la derecha, cómo se verá en el celular y lo que falta para
 * mandarla a Meta. Sirve para una nueva, para la copia de otra y para un borrador.
 */
export function TemplateEditor({
  template,
  from = null,
  existing,
}: {
  /** Un borrador ya guardado (todavía no está en Meta). */
  template?: TemplateDto;
  /** La plantilla de la que se hace una copia. */
  from?: TemplateDto | null;
  /** Nombre e idioma de las que ya existen: Meta no deja repetir los dos. */
  existing: { name: string; language: string }[];
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const editing = !!template;
  const src = template ?? from;

  const [name, setName] = useState(() => template?.name ?? (from ? copyName(from.name, existing.map((e) => e.name)) : ""));
  const [language, setLanguage] = useState(src?.language ?? "es");
  const [category, setCategory] = useState<TemplateCategory>(src?.category ?? "MARKETING");
  const [header, setHeader] = useState<TemplateHeader | null>(src?.header ?? null);
  const [headerFileName, setHeaderFileName] = useState<string | null>(null);
  const [body, setBody] = useState(src?.body ?? "");
  const [footer, setFooter] = useState(src?.footer ?? "");
  const [buttons, setButtons] = useState<TemplateButton[]>(() => (from ? copyButtons(from.buttons) : (template?.buttons ?? [])));
  const [cards, setCards] = useState<TemplateCard[] | null>(src?.cards ?? null);
  const [examples, setExamples] = useState<Record<number, string>>(() =>
    Object.fromEntries((src?.variables ?? []).map((v) => [v.index, v.name ? "" : v.label])),
  );
  const [formOf, setFormOf] = useState<number | null>(null);
  const [showSample, setShowSample] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const isCarousel = cards !== null;
  const hasFlow = buttons.some((b) => b.type === "FLOW");
  const vars = useMemo(() => extractVars(body), [body]);
  const headerIsMedia = header?.format === "IMAGE" || header?.format === "VIDEO" || header?.format === "DOCUMENT";
  const nameTaken = !editing && existing.some((e) => e.name === name && e.language === language);

  const payload = {
    language,
    category,
    header,
    body,
    footer: footer.trim() || null,
    buttons,
    cards,
    variables: vars.map((index) => ({ index, label: examples[index]?.trim() || `Variable ${index}` })),
  };
  // Lo guardado, para saber si hay cambios sin guardar.
  const [saved, setSaved] = useState(() => (editing ? JSON.stringify(payload) : ""));
  const dirty = editing ? JSON.stringify(payload) !== saved : !!(name || body.trim());

  const checks = readiness(
    { name, category, header, body, footer, buttons, cards, examples },
    { editing },
  );
  if (nameTaken) checks.unshift({ key: "name-taken", ok: false, text: `Ya tienes una plantilla «${name}» en ese idioma` });
  const readyForMeta = checks.every((c) => c.ok);
  const savable = checks.every((c) => c.ok || ONLY_FOR_META.has(c.key));
  const firstMissing = checks.find((c) => !c.ok)?.text ?? null;

  // Cerrar la pestaña con cambios sin guardar pregunta antes.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const upload = useMutation({
    mutationFn: (file: File) => uploadMedia(file),
    onSuccess: (media) => {
      setHeaderFileName(media.fileName);
      setHeader((h) => (h && h.format !== "TEXT" && h.format !== "LOCATION" ? { ...h, example: media.mediaUrl } : h));
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["templates"] });

  const create = useMutation({
    mutationFn: (toMeta: boolean) => createTemplate({ ...payload, name, submitToMeta: toMeta } as CreateTemplateInput),
    onSuccess: async (t, toMeta) => {
      setSaved(JSON.stringify(payload));
      toast.success(toMeta ? "Enviada a Meta. Suele revisarla en unos minutos." : "Borrador guardado. Mándalo a Meta cuando esté listo.");
      await refresh();
      router.replace(`/plantillas/${t.id}`);
    },
    onError: (e) => setError((e as Error).message),
  });

  const save = useMutation({
    mutationFn: () => updateTemplate(template!.id, payload),
    onSuccess: async () => {
      setSaved(JSON.stringify(payload));
      toast.success("Borrador guardado");
      await refresh();
    },
    onError: (e) => setError((e as Error).message),
  });

  const submit = useMutation({
    mutationFn: async () => {
      if (dirty) await updateTemplate(template!.id, payload);
      return submitTemplate(template!.id);
    },
    onSuccess: async () => {
      setSaved(JSON.stringify(payload));
      toast.success("Enviada a Meta. Suele revisarla en unos minutos.");
      await refresh();
    },
    onError: (e) => setError((e as Error).message),
  });

  const remove = useMutation({
    mutationFn: () => deleteTemplate(template!.id),
    onSuccess: async () => {
      setSaved(JSON.stringify(payload));
      toast.success("Borrador eliminado");
      await refresh();
      router.push("/plantillas");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const busy = create.isPending || save.isPending || submit.isPending || remove.isPending;

  function setHeaderFormat(value: HeaderFormat | "NONE") {
    setHeaderFileName(null);
    if (value === "NONE") setHeader(null);
    else if (value === "TEXT") setHeader({ format: "TEXT", text: header?.format === "TEXT" ? header.text : "" });
    else if (value === "LOCATION") setHeader({ format: "LOCATION" });
    else setHeader({ format: value });
  }

  function setKind(carousel: boolean) {
    if (carousel === isCarousel) return;
    if (carousel) {
      // Meta: el carrusel es de Marketing y lleva solo el texto de arriba y las tarjetas.
      setCategory("MARKETING");
      setHeader(null);
      setHeaderFileName(null);
      setFooter("");
      setButtons([]);
      setCards(NEW_CARDS());
    } else {
      setCards(null);
    }
  }

  /** Pone el texto elegido entre dos marcas de formato, o deja el cursor entre ellas. */
  function wrap(mark: string) {
    const el = bodyRef.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b } = el;
    const next = body.slice(0, a) + mark + body.slice(a, b) + mark + body.slice(b);
    if (next.length > 1024) return;
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(a + mark.length, b + mark.length);
    });
  }

  function insertVar() {
    const el = bodyRef.current;
    const token = `{{${nextVar(body)}}}`;
    const at = el ? el.selectionEnd : body.length;
    const next = body.slice(0, at) + token + body.slice(at);
    if (next.length > 1024) return;
    setBody(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  }

  async function leave(e: React.MouseEvent) {
    if (!dirty) return;
    e.preventDefault();
    const ok = await confirmDialog({ message: "Tienes cambios sin guardar. ¿Salir igual?", confirmLabel: "Salir sin guardar", danger: true });
    if (ok) {
      setSaved(JSON.stringify(payload));
      router.push("/plantillas");
    }
  }

  function primary() {
    setError(null);
    if (editing) submit.mutate();
    else create.mutate(true);
  }

  function secondary() {
    setError(null);
    if (editing) save.mutate();
    else create.mutate(false);
  }

  const title = editing ? template.name : from ? `Copia de ${from.name}` : "Nueva plantilla";

  return (
    <form
      className="tpe"
      data-template-editor
      onSubmit={(e) => {
        e.preventDefault();
        if (readyForMeta && !busy) primary();
      }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          if (savable && !busy && (dirty || !editing)) secondary();
        }
      }}
    >
      <div className="tpe-top">
        <Link href="/plantillas" className="tpe-back" onClick={leave}>
          <NavIcon name="arrow-left" size={15} />
          Plantillas
        </Link>
        <div className="tpe-top__title">
          <h1>{title}</h1>
          {editing ? <StageChip template={template} /> : null}
          {dirty && editing && <span className="tpe-dirty">Cambios sin guardar</span>}
        </div>
        <div className="tpe-top__actions">
          {editing && (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busy}
              onClick={() =>
                void confirmDialog({ message: `¿Eliminar el borrador «${template.name}»?`, confirmLabel: "Eliminar", danger: true }).then((ok) => ok && remove.mutate())
              }
            >
              Eliminar
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy || !savable || (editing && !dirty)}
            title={!savable ? (firstMissing ?? undefined) : undefined}
            onClick={secondary}
            data-save-draft
          >
            {save.isPending || (create.isPending && create.variables === false) ? "Guardando…" : editing ? "Guardar" : "Guardar borrador"}
          </button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !readyForMeta} title={firstMissing ?? undefined} data-send-meta>
            <NavIcon name="send" size={14} />
            {submit.isPending || (create.isPending && create.variables === true) ? "Enviando…" : editing ? "Enviar a Meta" : "Crear y enviar a Meta"}
          </button>
        </div>
      </div>

      {error && (
        <div className="tpe-error" role="alert">
          <NavIcon name="alert" size={15} />
          <span>{error}</span>
          <button type="button" className="tpe-error__x" aria-label="Cerrar el aviso" onClick={() => setError(null)}>
            <NavIcon name="x" size={13} />
          </button>
        </div>
      )}

      <div className="tpe-grid">
        <div className="tpe-form">
          {/* ── Datos ── */}
          <section className="tpe-sec" aria-labelledby="tpe-datos">
            <h2 id="tpe-datos">Datos</h2>
            <div className="tpe-row">
              <div className="tpe-field tpe-field--grow">
                <label className="label" htmlFor="tpe-name">
                  Nombre
                </label>
                {editing ? (
                  <div className="tpe-static" id="tpe-name">
                    {name}
                  </div>
                ) : (
                  <input
                    id="tpe-name"
                    className="field"
                    value={name}
                    maxLength={512}
                    placeholder="promo_diciembre"
                    autoFocus={!from}
                    aria-invalid={nameTaken || undefined}
                    onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"))}
                    data-template-name
                  />
                )}
                <span className={`tpe-hint${nameTaken ? " is-bad" : ""}`}>
                  {nameTaken
                    ? "Ya existe una con este nombre en ese idioma: cambia el nombre."
                    : editing
                      ? "El nombre y el idioma no se cambian después de guardarla."
                      : "Minúsculas, números y _. Lo ve tu equipo; el cliente no."}
                </span>
              </div>
              <div className="tpe-field">
                <label className="label" htmlFor="tpe-lang">
                  Idioma
                </label>
                <select id="tpe-lang" className="field" value={language} disabled={editing} onChange={(e) => setLanguage(e.target.value)}>
                  {!LANGUAGES.some((l) => l.code === language) && <option value={language}>{language}</option>}
                  {LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="tpe-field">
              <span className="label" id="tpe-cat">
                Categoría
              </span>
              <div className="tpe-choices" role="radiogroup" aria-labelledby="tpe-cat">
                {CATEGORIES.map((c) => {
                  const locked = c.value !== "MARKETING" && (isCarousel || hasFlow);
                  return (
                    <button
                      key={c.value}
                      type="button"
                      role="radio"
                      aria-checked={category === c.value}
                      className={`tpe-choice${category === c.value ? " is-on" : ""}`}
                      disabled={locked}
                      onClick={() => setCategory(c.value)}
                    >
                      <strong>{c.text}</strong>
                      <span>{c.help}</span>
                    </button>
                  );
                })}
                {category === "AUTHENTICATION" && (
                  <button type="button" role="radio" aria-checked className="tpe-choice is-on">
                    <strong>Autenticación</strong>
                    <span>Códigos de un solo uso. Su texto lo pone Meta.</span>
                  </button>
                )}
              </div>
              {(isCarousel || hasFlow) && (
                <span className="tpe-hint">{isCarousel ? "El carrusel" : "El botón de formulario"} solo existe en Marketing.</span>
              )}
            </div>
          </section>

          {/* ── Tipo ── */}
          {!editing && (
            <section className="tpe-sec" aria-labelledby="tpe-tipo">
              <h2 id="tpe-tipo">Tipo de mensaje</h2>
              <div className="tpl-kind" role="radiogroup" aria-labelledby="tpe-tipo">
                <button type="button" role="radio" aria-checked={!isCarousel} className={`tpl-kind__opt${!isCarousel ? " is-on" : ""}`} onClick={() => setKind(false)}>
                  <strong>Mensaje</strong>
                  <span>Encabezado, texto, pie y botones</span>
                </button>
                <button type="button" role="radio" aria-checked={isCarousel} className={`tpl-kind__opt${isCarousel ? " is-on" : ""}`} onClick={() => setKind(true)}>
                  <strong>Carrusel</strong>
                  <span>De 2 a 10 tarjetas con foto o video que se deslizan</span>
                </button>
              </div>
            </section>
          )}

          {/* ── Encabezado ── */}
          {!isCarousel && (
            <section className="tpe-sec" aria-labelledby="tpe-head">
              <h2 id="tpe-head">
                Encabezado <span className="tpe-opt">opcional</span>
              </h2>
              <div className="seg tpe-seg" role="radiogroup" aria-labelledby="tpe-head">
                {HEADER_OPTIONS.map((o) => {
                  const on = (header?.format ?? "NONE") === o.value;
                  return (
                    <button key={o.value} type="button" role="radio" aria-checked={on} className={on ? "is-active" : undefined} onClick={() => setHeaderFormat(o.value)}>
                      <NavIcon name={o.icon} size={14} />
                      {o.text}
                    </button>
                  );
                })}
              </div>

              {header?.format === "TEXT" && (
                <div className="tpe-field">
                  <input
                    className="field"
                    maxLength={60}
                    value={header.text}
                    aria-label="Texto del encabezado"
                    placeholder="Tu pedido está en camino"
                    onChange={(e) => setHeader({ format: "TEXT", text: e.target.value })}
                  />
                  <span className="tpe-count">{header.text.length}/60</span>
                </div>
              )}

              {headerIsMedia && (
                <div className="tpe-field">
                  <label className={`tpe-drop${header.example ? " has-file" : ""}`} data-header-file={header.example ? "ok" : "missing"}>
                    {header.format === "IMAGE" && header.example && mediaSrc(header.example) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={mediaSrc(header.example)!} alt="" className="tpe-drop__thumb" />
                    ) : (
                      <span className="tpe-drop__icon">
                        <NavIcon name={header.format === "VIDEO" ? "video" : header.format === "DOCUMENT" ? "file" : "image"} size={20} />
                      </span>
                    )}
                    <span className="tpe-drop__text">
                      <strong>
                        {upload.isPending
                          ? "Subiendo…"
                          : header.example
                            ? (headerFileName ?? "Archivo listo")
                            : `Sube ${MEDIA[header.format].what} de ejemplo`}
                      </strong>
                      <span>{header.example ? "Pulsa para cambiarlo" : MEDIA[header.format].kinds}</span>
                    </span>
                    <input
                      type="file"
                      className="tpe-drop__input"
                      accept={MEDIA[header.format].accept}
                      aria-label={`Archivo del encabezado (${MEDIA[header.format].kinds})`}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) upload.mutate(file);
                        e.target.value = "";
                      }}
                    />
                  </label>
                  <span className="tpe-hint">Meta lo usa para revisarla y sale en los envíos automáticos. Al enviarla a mano puedes poner otro.</span>
                </div>
              )}
              {header?.format === "LOCATION" && <span className="tpe-hint">La ubicación se elige en cada envío.</span>}
            </section>
          )}

          {/* ── Texto ── */}
          <section className="tpe-sec" aria-labelledby="tpe-body">
            <h2 id="tpe-body">{isCarousel ? "Texto de arriba" : "Texto"}</h2>
            <div className="tpe-editor">
              <div className="tpe-tools" role="toolbar" aria-label="Formato del texto">
                <button type="button" className="tpe-tool" onClick={() => wrap("*")} aria-label="Negrita" title="Negrita: *texto*">
                  <strong>N</strong>
                </button>
                <button type="button" className="tpe-tool" onClick={() => wrap("_")} aria-label="Cursiva" title="Cursiva: _texto_">
                  <em>C</em>
                </button>
                <button type="button" className="tpe-tool" onClick={() => wrap("~")} aria-label="Tachado" title="Tachado: ~texto~">
                  <s>T</s>
                </button>
                <span className="tpe-tools__sep" aria-hidden />
                <button type="button" className="tpe-tool tpe-tool--wide" onClick={insertVar} data-insert-var>
                  <NavIcon name="plus" size={13} />
                  Variable
                </button>
                <span className="tpe-tools__hint">Lo que cambia en cada envío, como el nombre</span>
              </div>
              <textarea
                ref={bodyRef}
                className="tpe-body"
                value={body}
                maxLength={1024}
                rows={6}
                aria-labelledby="tpe-body"
                placeholder={isCarousel ? "Mira lo nuevo de la temporada 👟" : "Hola {{1}}, tu pedido ya está en camino."}
                onChange={(e) => setBody(e.target.value)}
                data-template-body
              />
            </div>
            <span className="tpe-count">{body.length}/1024</span>

            {vars.length > 0 && (
              <div className="tpe-vars" data-template-vars>
                <span className="label">Ejemplo de cada variable</span>
                <span className="tpe-hint">Meta revisa la plantilla con estos ejemplos. Al enviarla, cada variable lleva el dato real del cliente.</span>
                {vars.map((v) => (
                  <label key={v} className="tpe-var">
                    <span className="tpe-var__tag">{`{{${v}}}`}</span>
                    <input
                      className="field field-sm"
                      value={examples[v] ?? ""}
                      maxLength={200}
                      placeholder={v === 1 ? "Ana" : "Escribe un ejemplo"}
                      aria-label={`Ejemplo de la variable ${v}`}
                      onChange={(e) => setExamples((prev) => ({ ...prev, [v]: e.target.value }))}
                    />
                  </label>
                ))}
              </div>
            )}
          </section>

          {/* ── Tarjetas ── */}
          {cards && (
            <section className="tpe-sec" aria-labelledby="tpe-cards">
              <h2 id="tpe-cards">Tarjetas</h2>
              <CarouselEditor cards={cards} onChange={setCards} />
            </section>
          )}

          {/* ── Pie ── */}
          {!isCarousel && (
            <section className="tpe-sec" aria-labelledby="tpe-foot">
              <h2 id="tpe-foot">
                Pie <span className="tpe-opt">opcional</span>
              </h2>
              <div className="tpe-field">
                <input
                  className="field"
                  maxLength={60}
                  value={footer}
                  aria-labelledby="tpe-foot"
                  placeholder="Responde STOP para no recibir más mensajes"
                  onChange={(e) => setFooter(e.target.value)}
                />
                <span className="tpe-count">{footer.length}/60</span>
              </div>
            </section>
          )}

          {/* ── Botones ── */}
          {!isCarousel && (
            <section className="tpe-sec" aria-labelledby="tpe-btns">
              <h2 id="tpe-btns">
                Botones <span className="tpe-opt">opcional, hasta 10</span>
              </h2>
              {buttons.length > 0 && (
                <ul className="tpe-buttons">
                  {buttons.map((b, i) => (
                    <li key={i}>
                      <ButtonRow
                        index={i}
                        button={b}
                        onEditForm={() => setFormOf(i)}
                        onChange={(next) => setButtons((prev) => prev.map((x, j) => (j === i ? next : x)))}
                        onRemove={() => setButtons((prev) => prev.filter((_, j) => j !== i))}
                      />
                    </li>
                  ))}
                </ul>
              )}
              <div className="tpe-add" role="group" aria-label="Añadir un botón">
                {BUTTON_OPTIONS.map((o) => {
                  const count = buttons.filter((b) => b.type === o.value).length;
                  const why =
                    buttons.length >= 10
                      ? "Meta deja 10 botones como mucho"
                      : count >= o.max
                        ? o.max === 1
                          ? "Meta deja uno solo de este tipo"
                          : `Meta deja ${o.max} de este tipo`
                        : o.value === "FLOW" && category !== "MARKETING"
                          ? "Meta solo admite formularios en plantillas de Marketing"
                          : null;
                  return (
                    <button
                      key={o.value}
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={!!why}
                      title={why ?? undefined}
                      onClick={() => {
                        const next = newButton(o.value);
                        setButtons((prev) => [...prev, next]);
                        if (next.type === "FLOW") setFormOf(buttons.length);
                      }}
                    >
                      <NavIcon name={o.icon} size={13} />
                      {o.text}
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        <aside className="tpe-side" aria-label="Vista previa">
          <div className="tpe-side__in">
            <div className="tpe-side__head">
              <span className="label">Así lo verá el cliente</span>
              {vars.length > 0 && (
                <div className="seg seg-sm" role="group" aria-label="Qué mostrar en las variables">
                  <button type="button" className={showSample ? "is-active" : undefined} aria-pressed={showSample} onClick={() => setShowSample(true)}>
                    Con ejemplos
                  </button>
                  <button type="button" className={!showSample ? "is-active" : undefined} aria-pressed={!showSample} onClick={() => setShowSample(false)}>
                    Con variables
                  </button>
                </div>
              )}
            </div>
            <TemplatePreview chrome header={header} body={body} footer={footer} buttons={buttons} cards={cards} sample={showSample ? examples : null} />

            <div className="tpe-check" data-template-checks>
              <h3>Para mandarla a Meta</h3>
              <ul>
                {checks.map((c) => (
                  <li key={c.key} className={c.ok ? "is-ok" : undefined} data-check={c.key} data-ok={c.ok}>
                    <NavIcon name={c.ok ? "check" : "minus"} size={13} />
                    {c.text}
                  </li>
                ))}
              </ul>
              <p className="tpe-hint">Meta suele responder en minutos; a veces tarda hasta un día. Te avisamos con el estado aquí mismo.</p>
            </div>
          </div>
        </aside>
      </div>

      {formOf !== null && buttons[formOf]?.type === "FLOW" && (
        <WaFormBuilder
          form={(buttons[formOf] as { form: WaForm | null }).form ?? NEW_FORM}
          onClose={() => setFormOf(null)}
          onSave={(form) => {
            setButtons((prev) => prev.map((b, j) => (j === formOf && b.type === "FLOW" ? { ...b, form } : b)));
            setFormOf(null);
          }}
        />
      )}
    </form>
  );
}

const BUTTON_TEXT: Record<TemplateButton["type"], { text: string; icon: IconName }> = {
  QUICK_REPLY: { text: "Respuesta rápida", icon: "reply" },
  URL: { text: "Ir a una web", icon: "link" },
  PHONE_NUMBER: { text: "Llamar", icon: "phone" },
  COPY_CODE: { text: "Copiar código", icon: "copy" },
  FLOW: { text: "Abrir formulario", icon: "note" },
};

function ButtonRow({
  index,
  button,
  onEditForm,
  onChange,
  onRemove,
}: {
  index: number;
  button: TemplateButton;
  onEditForm: () => void;
  onChange: (b: TemplateButton) => void;
  onRemove: () => void;
}) {
  const kind = BUTTON_TEXT[button.type];
  const problem = buttonProblem(button);
  const n = index + 1;
  return (
    <div className="tpe-btn" data-button={button.type}>
      <span className="tpe-btn__type">
        <NavIcon name={kind.icon} size={14} />
        {kind.text}
      </span>
      <div className="tpe-btn__fields">
        {button.type !== "COPY_CODE" && (
          <input
            className="field field-sm"
            maxLength={25}
            value={button.text}
            placeholder="Lo que dice el botón"
            aria-label={`Texto del botón ${n}`}
            onChange={(e) => onChange({ ...button, text: e.target.value })}
          />
        )}
        {button.type === "URL" && (
          <input
            className="field field-sm tpe-btn__wide"
            value={button.url}
            placeholder="https://tusitio.com/promo"
            aria-label={`Enlace del botón ${n}`}
            onChange={(e) => onChange({ ...button, url: e.target.value })}
          />
        )}
        {button.type === "PHONE_NUMBER" && (
          <input
            className="field field-sm"
            value={button.phoneNumber}
            placeholder="51987654321"
            inputMode="tel"
            aria-label={`Teléfono del botón ${n}, con el código de país`}
            onChange={(e) => onChange({ ...button, phoneNumber: e.target.value })}
          />
        )}
        {button.type === "COPY_CODE" && (
          <input
            className="field field-sm"
            maxLength={15}
            value={button.example}
            placeholder="PROMO25"
            aria-label={`Código de ejemplo del botón ${n}`}
            onChange={(e) => onChange({ ...button, example: e.target.value })}
          />
        )}
        {button.type === "FLOW" &&
          (button.form ? (
            <button type="button" className="btn btn-soft btn-sm" onClick={onEditForm} data-edit-form>
              Armar el formulario · {button.form.fields.length} {button.form.fields.length === 1 ? "pregunta" : "preguntas"}
            </button>
          ) : (
            <span className="tpe-hint">Formulario hecho en Meta</span>
          ))}
        {problem && button.type !== "FLOW" && <span className="tpe-btn__problem">Falta: {problem}</span>}
      </div>
      <button type="button" className="icon-btn tpe-btn__x" onClick={onRemove} aria-label={`Quitar el botón ${n}`} title="Quitar">
        <NavIcon name="x" size={14} />
      </button>
    </div>
  );
}
