"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CreateQuickReplyInput, QuickReplyDto, TemplateHeader } from "@crm/shared";
import { createQuickReply, deleteQuickReply, mediaSrc, updateQuickReply, uploadMedia } from "@/lib/bff";
import { confirmDialog } from "@/lib/confirm";
import { toast } from "@/lib/toast";
import { NavIcon } from "@/components/NavIcons";
import { TemplatePreview } from "./TemplatePreview";
import {
  QUICK_BODY_MAX,
  QUICK_FIELDS,
  QUICK_TITLE_MAX,
  cleanShortcut,
  fillQuickSample,
  shortcutFromName,
  shortcutProblem,
  usesQuickFields,
} from "./quickReplyFormat";

type MediaKind = NonNullable<QuickReplyDto["mediaType"]>;
const FILE_ACCEPT = "image/jpeg,image/png,image/webp,application/pdf,.doc,.docx,.xls,.xlsx,.txt,.csv";

/**
 * Un «mensaje normal», en su propia pantalla como las plantillas de Meta: el
 * formulario a la izquierda y, a la derecha, cómo lo verá el cliente. Por
 * dentro es una respuesta rápida, la misma que se ve en Ajustes.
 */
export function QuickReplyEditor({ reply, taken }: { reply?: QuickReplyDto; taken: string[] }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const editing = !!reply;

  const [title, setTitle] = useState(reply?.title ?? "");
  const [shortcut, setShortcut] = useState(reply?.shortcut ?? "/");
  // Mientras no lo toquen, el atajo sigue al nombre.
  const [ownShortcut, setOwnShortcut] = useState(editing);
  const [body, setBody] = useState(reply?.body ?? "");
  const [media, setMedia] = useState<{ url: string; kind: MediaKind; name: string | null } | null>(
    reply?.mediaUrl && reply.mediaType ? { url: reply.mediaUrl, kind: reply.mediaType, name: null } : null,
  );
  const [showSample, setShowSample] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const payload: CreateQuickReplyInput = {
    shortcut,
    title: title.trim(),
    body,
    mediaUrl: media?.url ?? null,
    mediaType: media?.kind ?? null,
  };
  const [saved, setSaved] = useState(() => (editing ? JSON.stringify(payload) : ""));
  const dirty = editing ? JSON.stringify(payload) !== saved : !!(title.trim() || body.trim() || media);

  const shortcutIssue = shortcutProblem(shortcut, taken);
  const missing = !title.trim() ? "Ponle un nombre" : shortcutIssue ? shortcutIssue : !body.trim() ? "Escribe el mensaje" : null;
  const fields = usesQuickFields(body);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["quick-replies"] });

  const upload = useMutation({
    mutationFn: (file: File) => uploadMedia(file),
    onSuccess: (m) => {
      if (m.kind !== "IMAGE" && m.kind !== "DOCUMENT") {
        toast.error("Un mensaje normal lleva una imagen o un documento. Para video o audio, mándalo desde la bandeja.");
        return;
      }
      setMedia({ url: m.mediaUrl, kind: m.kind, name: m.fileName });
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const save = useMutation({
    mutationFn: () => (editing ? updateQuickReply(reply.id, payload) : createQuickReply(payload)),
    onSuccess: async (r) => {
      setSaved(JSON.stringify(payload));
      await refresh();
      if (editing) {
        toast.success("Guardado");
        return;
      }
      toast.success(`Listo. En la bandeja escribe ${r.shortcut} para usarlo.`);
      router.push("/plantillas?tipo=normal");
    },
    onError: (e) => setError((e as Error).message),
  });

  const remove = useMutation({
    mutationFn: () => deleteQuickReply(reply!.id),
    onSuccess: async () => {
      setSaved(JSON.stringify(payload));
      toast.success("Mensaje eliminado");
      await refresh();
      router.push("/plantillas?tipo=normal");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const busy = save.isPending || remove.isPending || upload.isPending;

  function changeTitle(value: string) {
    setTitle(value);
    if (!ownShortcut) setShortcut(shortcutFromName(value));
  }

  /** Pone algo donde está el cursor, o envuelve lo elegido entre dos marcas. */
  function insertAt(before: string, after = "") {
    const el = bodyRef.current;
    const a = el?.selectionStart ?? body.length;
    const b = el?.selectionEnd ?? body.length;
    const next = body.slice(0, a) + before + body.slice(a, b) + after + body.slice(b);
    if (next.length > QUICK_BODY_MAX) return;
    setBody(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(a + before.length, b + before.length);
    });
  }

  async function leave(e: React.MouseEvent) {
    if (!dirty) return;
    e.preventDefault();
    const ok = await confirmDialog({ message: "Tienes cambios sin guardar. ¿Salir igual?", confirmLabel: "Salir sin guardar", danger: true });
    if (ok) {
      setSaved(JSON.stringify(payload));
      router.push("/plantillas?tipo=normal");
    }
  }

  function submit() {
    setError(null);
    if (!missing && !busy && (dirty || !editing)) save.mutate();
  }

  const header: TemplateHeader | null = media
    ? media.kind === "IMAGE"
      ? { format: "IMAGE", example: media.url }
      : { format: "DOCUMENT" }
    : null;
  const thumb = media?.kind === "IMAGE" ? mediaSrc(media.url) : null;

  return (
    <form
      className="tpe"
      data-quick-editor
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          submit();
        }
      }}
    >
      <div className="tpe-top">
        <Link href="/plantillas?tipo=normal" className="tpe-back" onClick={leave}>
          <NavIcon name="arrow-left" size={15} />
          Plantillas
        </Link>
        <div className="tpe-top__title">
          <h1>{editing ? reply.title : "Nuevo mensaje normal"}</h1>
          <span className="tpl-stage" data-tone="neutral">
            <NavIcon name="zap" size={13} />
            Mensaje normal
          </span>
          {dirty && editing && <span className="tpe-dirty">Cambios sin guardar</span>}
        </div>
        <div className="tpe-top__actions">
          {editing && (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busy}
              onClick={() =>
                void confirmDialog({
                  message: `¿Eliminar «${reply.title}»? Deja de aparecer en la bandeja.`,
                  confirmLabel: "Eliminar",
                  danger: true,
                }).then((ok) => ok && remove.mutate())
              }
            >
              Eliminar
            </button>
          )}
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={busy || !!missing || (editing && !dirty)}
            title={missing ?? undefined}
            data-save-quick
          >
            <NavIcon name="check" size={14} />
            {save.isPending ? "Guardando…" : editing ? "Guardar" : "Crear mensaje"}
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
          <section className="tpe-sec" aria-labelledby="qre-datos">
            <h2 id="qre-datos">Datos</h2>
            <div className="tpe-row">
              <div className="tpe-field tpe-field--grow">
                <label className="label" htmlFor="qre-title">
                  Nombre
                </label>
                <input
                  id="qre-title"
                  className="field"
                  value={title}
                  maxLength={QUICK_TITLE_MAX}
                  placeholder="Lista de precios"
                  autoFocus={!editing}
                  onChange={(e) => changeTitle(e.target.value)}
                  data-quick-title
                />
                <span className="tpe-hint">Lo ve tu equipo; el cliente no.</span>
              </div>
              <div className="tpe-field">
                <label className="label" htmlFor="qre-shortcut">
                  Atajo
                </label>
                <input
                  id="qre-shortcut"
                  className="field"
                  value={shortcut}
                  placeholder="/precio"
                  aria-invalid={(shortcut.length > 1 && !!shortcutIssue) || undefined}
                  onChange={(e) => {
                    setOwnShortcut(true);
                    setShortcut(cleanShortcut(e.target.value));
                  }}
                  data-quick-shortcut
                />
                <span className={`tpe-hint${shortcut.length > 1 && shortcutIssue ? " is-bad" : ""}`}>
                  {shortcut.length > 1 && shortcutIssue ? shortcutIssue : "En la bandeja lo escribes para insertarlo."}
                </span>
              </div>
            </div>
          </section>

          {/* ── Mensaje ── */}
          <section className="tpe-sec" aria-labelledby="qre-body">
            <h2 id="qre-body">Mensaje</h2>
            <div className="tpe-editor">
              <div className="tpe-tools" role="toolbar" aria-label="Formato del texto">
                <button type="button" className="tpe-tool" onClick={() => insertAt("*", "*")} aria-label="Negrita" title="Negrita: *texto*">
                  <strong>N</strong>
                </button>
                <button type="button" className="tpe-tool" onClick={() => insertAt("_", "_")} aria-label="Cursiva" title="Cursiva: _texto_">
                  <em>C</em>
                </button>
                <button type="button" className="tpe-tool" onClick={() => insertAt("~", "~")} aria-label="Tachado" title="Tachado: ~texto~">
                  <s>T</s>
                </button>
                <span className="tpe-tools__sep" aria-hidden />
                {QUICK_FIELDS.map((f) => (
                  <button key={f.key} type="button" className="tpe-tool tpe-tool--wide" onClick={() => insertAt(f.token)} data-insert-field={f.key}>
                    <NavIcon name="plus" size={13} />
                    {f.label}
                  </button>
                ))}
              </div>
              <textarea
                ref={bodyRef}
                className="tpe-body"
                value={body}
                maxLength={QUICK_BODY_MAX}
                rows={7}
                aria-labelledby="qre-body"
                placeholder="Hola {{nombre}}, te paso nuestra lista de precios 👇"
                onChange={(e) => setBody(e.target.value)}
                data-quick-body
              />
            </div>
            <span className="tpe-count">
              {body.length}/{QUICK_BODY_MAX}
            </span>
            {fields && <span className="tpe-hint">Al insertarlo en un chat, los datos se cambian por los de ese cliente.</span>}
          </section>

          {/* ── Archivo ── */}
          <section className="tpe-sec" aria-labelledby="qre-file">
            <h2 id="qre-file">
              Archivo <span className="tpe-opt">opcional</span>
            </h2>
            <div className="tpe-field">
              <label className={`tpe-drop${media ? " has-file" : ""}`} data-quick-file={media ? "ok" : "none"}>
                {thumb ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={thumb} alt="" className="tpe-drop__thumb" />
                ) : (
                  <span className="tpe-drop__icon">
                    <NavIcon name={media?.kind === "DOCUMENT" ? "file" : "image"} size={20} />
                  </span>
                )}
                <span className="tpe-drop__text">
                  <strong>{upload.isPending ? "Subiendo…" : media ? (media.name ?? (media.kind === "IMAGE" ? "Imagen lista" : "Documento listo")) : "Adjunta una imagen o un documento"}</strong>
                  <span>{media ? "Pulsa para cambiarlo" : "JPG, PNG, PDF, Word o Excel. Sale junto con el texto."}</span>
                </span>
                <input
                  type="file"
                  className="tpe-drop__input"
                  accept={FILE_ACCEPT}
                  aria-label="Imagen o documento del mensaje"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) upload.mutate(file);
                    e.target.value = "";
                  }}
                />
              </label>
              {media && (
                <button type="button" className="tpls-link qre-remove" onClick={() => setMedia(null)}>
                  Quitar el archivo
                </button>
              )}
            </div>
          </section>
        </div>

        <aside className="tpe-side" aria-label="Vista previa">
          <div className="tpe-side__in">
            <div className="tpe-side__head">
              <span className="label">Así lo verá el cliente</span>
              {fields && (
                <div className="seg seg-sm" role="group" aria-label="Qué mostrar en los datos del cliente">
                  <button type="button" className={showSample ? "is-active" : undefined} aria-pressed={showSample} onClick={() => setShowSample(true)}>
                    Con ejemplos
                  </button>
                  <button type="button" className={!showSample ? "is-active" : undefined} aria-pressed={!showSample} onClick={() => setShowSample(false)}>
                    Con variables
                  </button>
                </div>
              )}
            </div>
            <TemplatePreview chrome header={header} body={showSample ? fillQuickSample(body) : body} buttons={[]} />

            <div className="tpe-check" data-quick-rules>
              <h3>Cómo se usa</h3>
              <ul>
                <li className="is-ok">
                  <NavIcon name="check" size={13} />
                  Sirve apenas lo guardas: no pasa por la revisión de Meta.
                </li>
                <li className="is-ok">
                  <NavIcon name="check" size={13} />
                  En la bandeja, escribe {shortcut.length > 1 ? shortcut : "su atajo"} o elígelo en «Respuestas rápidas».
                </li>
                <li>
                  <NavIcon name="clock" size={13} />
                  Solo en chats abiertos: si el cliente no te escribió en las últimas 24 horas, WhatsApp pide una plantilla de Meta.
                </li>
              </ul>
            </div>
          </div>
        </aside>
      </div>
    </form>
  );
}
