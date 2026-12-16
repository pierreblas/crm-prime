"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { fetchQuickReplies, fetchTemplates } from "@/lib/bff";
import { NavIcon, type IconName } from "@/components/NavIcons";
import { QuickReplyEditor } from "./QuickReplyEditor";
import { TemplateDetail } from "./TemplateDetail";
import { TemplateEditor } from "./TemplateEditor";

/** Las dos clases de plantilla que se pueden crear. */
export type TemplateType = "meta" | "normal";

function Loading({ error }: { error: boolean }) {
  return <p className="tpls-note">{error ? "No se pudieron cargar las plantillas. Recarga la página." : "Cargando…"}</p>;
}

/**
 * «Nueva plantilla»: primero se elige si es un mensaje normal o una plantilla
 * de Meta. La copia de otra (`?desde=<id>`) ya es de Meta y va directo.
 */
export function NewTemplateScreen({ fromId, type }: { fromId: string | null; type: TemplateType | null }) {
  if (fromId || type === "meta") return <NewMetaTemplate fromId={fromId} />;
  if (type === "normal") return <NewQuickReply />;
  return <TemplateTypeChooser />;
}

function NewMetaTemplate({ fromId }: { fromId: string | null }) {
  const { data, isError } = useQuery({ queryKey: ["templates"], queryFn: fetchTemplates });
  if (!data) return <Loading error={isError} />;
  const from = fromId ? (data.find((t) => t.id === fromId) ?? null) : null;
  return <TemplateEditor key={fromId ?? "new"} from={from} existing={data.map((t) => ({ name: t.name, language: t.language }))} />;
}

function NewQuickReply() {
  const { data, isError } = useQuery({ queryKey: ["quick-replies"], queryFn: fetchQuickReplies });
  if (!data) return <Loading error={isError} />;
  return <QuickReplyEditor taken={data.map((r) => r.shortcut)} />;
}

const TYPES: {
  type: TemplateType;
  icon: IconName;
  name: string;
  lead: string;
  facts: { ok: boolean; text: string }[];
}[] = [
  {
    type: "normal",
    icon: "zap",
    name: "Mensaje normal",
    lead: "Un texto listo para responder rápido en la bandeja.",
    facts: [
      { ok: true, text: "Sirve apenas lo guardas: Meta no lo revisa" },
      { ok: true, text: "Con imagen o documento si quieres" },
      { ok: false, text: "Solo en chats abiertos: el cliente te escribió en las últimas 24 horas" },
    ],
  },
  {
    type: "meta",
    icon: "whatsapp",
    name: "Plantilla de Meta",
    lead: "Para escribir tú primero, o cuando ya pasaron 24 horas.",
    facts: [
      { ok: true, text: "Sirve en difusiones, flujos, seguimientos y recordatorios de la agenda" },
      { ok: true, text: "Botones, carrusel y formularios" },
      { ok: false, text: "Meta la revisa antes: suele tardar minutos, a veces hasta un día" },
    ],
  },
];

/** El primer paso de «Nueva plantilla»: qué clase de mensaje es. */
function TemplateTypeChooser() {
  return (
    <div className="tpl-new">
      <div className="tpe-top">
        <Link href="/plantillas" className="tpe-back">
          <NavIcon name="arrow-left" size={15} />
          Plantillas
        </Link>
        <div className="tpe-top__title">
          <h1>Nueva plantilla</h1>
        </div>
      </div>

      <p className="tpl-new__ask" id="tpl-new-ask">
        ¿Qué vas a crear?
      </p>
      <ul className="tpl-pick" aria-labelledby="tpl-new-ask">
        {TYPES.map((t) => (
          <li key={t.type}>
            <Link href={`/plantillas/nueva?tipo=${t.type}`} className="tpl-pick__opt" data-pick-type={t.type}>
              <span className="tpl-pick__icon" aria-hidden>
                <NavIcon name={t.icon} size={20} />
              </span>
              <span className="tpl-pick__name">{t.name}</span>
              <span className="tpl-pick__lead">{t.lead}</span>
              <span className="tpl-pick__facts">
                {t.facts.map((f) => (
                  <span key={f.text} className={f.ok ? "is-ok" : undefined}>
                    <NavIcon name={f.ok ? "check" : "clock"} size={13} />
                    {f.text}
                  </span>
                ))}
              </span>
              <span className="tpl-pick__go">
                Crear {t.type === "normal" ? "mensaje normal" : "plantilla de Meta"}
                <NavIcon name="arrow-right" size={14} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="tpe-hint tpl-new__help">
        ¿No sabes cuál? Si le vas a escribir a alguien que no te escribió hoy, o a muchos a la vez, necesitas una plantilla de Meta.
      </p>
    </div>
  );
}

/** Un mensaje normal ya guardado. */
export function QuickReplyScreen({ id }: { id: string }) {
  const { data, isError } = useQuery({ queryKey: ["quick-replies"], queryFn: fetchQuickReplies });
  if (!data) return <Loading error={isError} />;
  const reply = data.find((r) => r.id === id);
  if (!reply) return <Gone what="Este mensaje" back="/plantillas?tipo=normal" />;
  return <QuickReplyEditor key={reply.id} reply={reply} taken={data.filter((r) => r.id !== id).map((r) => r.shortcut)} />;
}

function Gone({ what, back }: { what: string; back: string }) {
  return (
    <div className="tpls-empty">
      <p>
        <strong>{what} ya no existe.</strong> Puede que alguien lo haya eliminado.
      </p>
      <Link href={back} className="btn btn-ghost btn-sm">
        Volver a las plantillas
      </Link>
    </div>
  );
}

/** Una plantilla: la ficha si ya está en Meta, el editor si es un borrador. */
export function TemplateScreen({ id }: { id: string }) {
  const { data, isError } = useQuery({ queryKey: ["templates"], queryFn: fetchTemplates });
  if (!data) return <Loading error={isError} />;
  const template = data.find((t) => t.id === id);
  if (!template) return <Gone what="Esta plantilla" back="/plantillas" />;
  if (template.waTemplateId) return <TemplateDetail key={template.id} template={template} />;
  return <TemplateEditor key={template.id} template={template} existing={data.map((t) => ({ name: t.name, language: t.language }))} />;
}
