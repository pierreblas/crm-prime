"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { isMediaHeader, type TemplateDto } from "@crm/shared";
import { deleteTemplate, setTemplateHeaderMedia, syncTemplates, updateTemplate, uploadMedia } from "@/lib/bff";
import { confirmDialog } from "@/lib/confirm";
import { toast } from "@/lib/toast";
import { NavIcon, type IconName } from "@/components/NavIcons";
import { StageChip } from "./StageChip";
import { TemplatePreview } from "./TemplatePreview";
import { useHeaderMedia } from "./useHeaderMedia";
import { CATEGORY_LABEL, KIND_LABEL, languageName, templateKind, templateStage, type TemplateStage } from "./templateFormat";

/** Los motivos de rechazo que Meta manda como código, dichos en palabras. */
const REJECTION: Record<string, string> = {
  INVALID_FORMAT: "el formato no es válido. Suele ser una variable sin ejemplo, dos variables seguidas o una al principio o al final del texto.",
  INCORRECT_CATEGORY: "la categoría no corresponde con lo que dice el texto.",
  TAG_CONTENT_MISMATCH: "la categoría no corresponde con lo que dice el texto.",
  ABUSIVE_CONTENT: "el contenido no cumple sus políticas.",
  SCAM: "el contenido le pareció engañoso.",
};

const NOTICE: Record<TemplateStage, { icon: IconName; tone: string; title: string; text: string }> = {
  approved: {
    icon: "check",
    tone: "ok",
    title: "Lista para usar",
    text: "Meta la aprobó: ya sale en las difusiones, la bandeja, la agenda, los flujos y los seguimientos.",
  },
  review: {
    icon: "hourglass",
    tone: "wait",
    title: "Meta la está revisando",
    text: "Suele tardar unos minutos; a veces hasta un día. Mientras tanto no se puede enviar.",
  },
  rejected: {
    icon: "x",
    tone: "bad",
    title: "Meta la rechazó",
    text: "Duplícala, corrige lo que pide Meta y mándala otra vez: se revisa como una plantilla nueva.",
  },
  paused: {
    icon: "pause",
    tone: "wait",
    title: "Meta la pausó",
    text: "Pasa cuando muchos clientes la bloquean o la marcan como spam. No se envía hasta que Meta la reactive; si urge, duplícala con otro texto.",
  },
  off: {
    icon: "minus",
    tone: "neutral",
    title: "No se puede usar",
    text: "Meta la deshabilitó o la está borrando. Si la necesitas, duplícala y mándala de nuevo.",
  },
  draft: { icon: "pencil", tone: "neutral", title: "Borrador", text: "" },
};

/**
 * La ficha de una plantilla que ya está en Meta. El texto no se edita aquí: lo
 * aprobó Meta, y un cambio solo en Driony no le llega al cliente. Para cambiarla
 * se duplica, que es como Meta la vuelve a revisar.
 */
export function TemplateDetail({ template: t }: { template: TemplateDto }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const stage = templateStage(t);
  const notice = NOTICE[stage];
  const kind = templateKind(t);
  const canCopy = !t.readOnly && t.category !== "AUTHENTICATION";
  const [showSample, setShowSample] = useState(true);
  const sample = Object.fromEntries(t.variables.filter((v) => !v.name).map((v) => [v.index, v.label]));

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["templates"] });
  const sync = useMutation({
    mutationFn: syncTemplates,
    onSuccess: async () => {
      await refresh();
      toast.success("Estado actualizado desde Meta");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: () => deleteTemplate(t.id),
    onSuccess: async () => {
      toast.success("Plantilla eliminada");
      await refresh();
      router.push("/plantillas");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  return (
    <div className="tpe" data-template-detail>
      <div className="tpe-top">
        <Link href="/plantillas" className="tpe-back">
          <NavIcon name="arrow-left" size={15} />
          Plantillas
        </Link>
        <div className="tpe-top__title">
          <h1>{t.name}</h1>
          <StageChip template={t} />
        </div>
        <div className="tpe-top__actions">
          <button
            type="button"
            className="btn btn-danger btn-sm"
            disabled={remove.isPending}
            onClick={() =>
              void confirmDialog({
                message: `¿Eliminar «${t.name}»? También se borra en Meta, y Meta no deja usar ese nombre otra vez durante un tiempo.`,
                confirmLabel: "Eliminar",
                danger: true,
              }).then((ok) => ok && remove.mutate())
            }
          >
            Eliminar
          </button>
          {canCopy && (
            <Link href={`/plantillas/nueva?desde=${encodeURIComponent(t.id)}`} className={`btn btn-sm ${stage === "rejected" ? "btn-primary" : "btn-ghost"}`} data-duplicate>
              <NavIcon name="copy" size={14} />
              {stage === "rejected" ? "Duplicar y corregir" : "Duplicar"}
            </Link>
          )}
        </div>
      </div>

      <div className="tpe-grid">
        <div className="tpe-form">
          <div className="tpe-notice" data-tone={notice.tone} data-stage={stage}>
            <NavIcon name={notice.icon} size={16} />
            <div>
              <strong>{notice.title}</strong>
              {stage === "rejected" && t.rejectedReason && t.rejectedReason !== "NONE" && (
                <p>Motivo: {REJECTION[t.rejectedReason] ?? t.rejectedReason}</p>
              )}
              <p>{notice.text}</p>
              {stage === "review" && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => sync.mutate()} disabled={sync.isPending}>
                  {sync.isPending ? "Preguntando a Meta…" : "Ver si ya respondió"}
                </button>
              )}
            </div>
          </div>

          {t.readOnly && (
            <div className="tpe-notice" data-tone="wait">
              <NavIcon name="alert" size={16} />
              <div>
                <strong>Solo se envía desde Meta</strong>
                <p>
                  Usa partes que Driony aún no sabe enviar (un catálogo, un código de verificación o variables en las tarjetas): la ves aquí, pero no
                  se puede elegir en los envíos.
                </p>
              </div>
            </div>
          )}

          <section className="tpe-sec" aria-labelledby="tpd-datos">
            <h2 id="tpd-datos">Datos</h2>
            <dl className="tpd-facts">
              <div>
                <dt>Tipo</dt>
                <dd>{KIND_LABEL[kind]}</dd>
              </div>
              <div>
                <dt>Categoría</dt>
                <dd>{CATEGORY_LABEL[t.category] ?? t.category}</dd>
              </div>
              <div>
                <dt>Idioma</dt>
                <dd>{languageName(t.language)}</dd>
              </div>
              {t.syncedAt && (
                <div>
                  <dt>Último dato de Meta</dt>
                  <dd>{new Date(t.syncedAt).toLocaleString("es", { dateStyle: "medium", timeStyle: "short" })}</dd>
                </div>
              )}
            </dl>
          </section>

          {isMediaHeader(t.header) && <HeaderMediaSection template={t} />}

          {!t.readOnly && t.variables.length > 0 && <VariablesSection template={t} />}

          {canCopy && (stage === "approved" || stage === "paused") && (
            <section className="tpe-sec" aria-labelledby="tpd-cambiar">
              <h2 id="tpd-cambiar">¿Quieres cambiar el texto?</h2>
              <p className="tpe-text">
                Lo que Meta aprobó es lo que recibe el cliente, así que el texto no se edita aquí. Duplícala: se abre una copia con todo lo de esta, la
                ajustas y Meta la revisa como nueva. Cuando la apruebe, puedes eliminar esta.
              </p>
            </section>
          )}
        </div>

        <aside className="tpe-side" aria-label="Vista previa">
          <div className="tpe-side__in">
            <div className="tpe-side__head">
              <span className="label">Así lo ve el cliente</span>
              {Object.keys(sample).length > 0 && (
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
            <TemplatePreview chrome header={t.header} body={t.body} footer={t.footer} buttons={t.buttons} cards={t.cards} sample={showSample ? sample : null} />
            {t.cards?.some((c) => !c.header.example) && (
              <p className="tpe-hint is-bad">Faltan los archivos de algunas tarjetas: pulsa «Importar de Meta» en la lista de plantillas.</p>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

const MEDIA_TEXT = { IMAGE: "La imagen", VIDEO: "El video", DOCUMENT: "El documento" } as const;
const MEDIA_ACCEPT = { IMAGE: "image/jpeg,image/png", VIDEO: "video/mp4", DOCUMENT: "application/pdf,.doc,.docx,.xls,.xlsx" } as const;

/**
 * El archivo del encabezado que sale en los envíos que no eligen uno: flujos,
 * seguimientos, citas y la bienvenida de los formularios. Sin él, Meta los rechaza.
 */
function HeaderMediaSection({ template }: { template: TemplateDto }) {
  const queryClient = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const header = isMediaHeader(template.header) ? template.header : null;
  const { loading } = useHeaderMedia(template);
  const save = useMutation({
    mutationFn: async (file: File) => setTemplateHeaderMedia(template.id, (await uploadMedia(file)).mediaUrl),
    onSuccess: (t) => {
      queryClient.setQueryData<TemplateDto[]>(["templates"], (old) => old?.map((x) => (x.id === t.id ? t : x)));
      toast.success("Archivo del encabezado guardado.");
    },
    onError: (e) => toast.error((e as Error).message),
    onSettled: () => {
      if (picker.current) picker.current.value = "";
    },
  });
  if (!header) return null;
  const what = MEDIA_TEXT[header.format];
  return (
    <section className="tpe-sec" aria-labelledby="tpd-media">
      <h2 id="tpd-media">Archivo del encabezado</h2>
      <div className={`tpl-media${header.example || loading ? "" : " is-missing"}`} data-header-media={header.example ? "ok" : "missing"}>
        <span>
          {loading && !header.example
            ? "Trayendo de Meta el archivo del encabezado…"
            : header.example
              ? `${what} está lista: sale en los flujos, seguimientos, citas y bienvenidas que usen esta plantilla.`
              : `Falta ${what.toLowerCase()}: los flujos, seguimientos, citas y bienvenidas que usen esta plantilla fallarán. Súbelo aquí.`}
        </span>
        <button type="button" className="btn btn-ghost btn-sm" disabled={save.isPending} onClick={() => picker.current?.click()}>
          {save.isPending ? "Subiendo…" : header.example ? "Cambiar" : "Subir"}
        </button>
        <input
          ref={picker}
          type="file"
          hidden
          accept={MEDIA_ACCEPT[header.format]}
          aria-label={`${what} del encabezado de ${template.name}`}
          onChange={(e) => e.target.files?.[0] && save.mutate(e.target.files[0])}
        />
      </div>
    </section>
  );
}

/** Qué va en cada variable: lo ve el equipo al enviarla desde la bandeja. No cambia nada en Meta. */
function VariablesSection({ template }: { template: TemplateDto }) {
  const queryClient = useQueryClient();
  const initial = Object.fromEntries(template.variables.map((v) => [v.index, v.label]));
  const [labels, setLabels] = useState<Record<number, string>>(initial);
  const changed = template.variables.some((v) => (labels[v.index] ?? "").trim() !== v.label);
  const save = useMutation({
    mutationFn: () =>
      updateTemplate(template.id, {
        variables: template.variables.map((v) => ({ ...v, label: labels[v.index]?.trim() || v.label })),
      }),
    onSuccess: (t) => {
      queryClient.setQueryData<TemplateDto[]>(["templates"], (old) => old?.map((x) => (x.id === t.id ? t : x)));
      toast.success("Guardado");
    },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <section className="tpe-sec" aria-labelledby="tpd-vars">
      <h2 id="tpd-vars">Qué va en cada variable</h2>
      <span className="tpe-hint">Lo ve tu equipo al enviarla desde la bandeja. No cambia nada en Meta.</span>
      <div className="tpe-vars">
        {template.variables.map((v) => (
          <label key={v.index} className="tpe-var">
            <span className="tpe-var__tag">{v.name ? `{{${v.name}}}` : `{{${v.index}}}`}</span>
            <input
              className="field field-sm"
              value={labels[v.index] ?? ""}
              maxLength={200}
              aria-label={`Qué va en la variable ${v.index}`}
              onChange={(e) => setLabels((prev) => ({ ...prev, [v.index]: e.target.value }))}
            />
          </label>
        ))}
      </div>
      {changed && (
        <div className="tpe-inline-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLabels(initial)} disabled={save.isPending}>
            Deshacer
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => save.mutate()} disabled={save.isPending}>
            {save.isPending ? "Guardando…" : "Guardar"}
          </button>
        </div>
      )}
    </section>
  );
}
