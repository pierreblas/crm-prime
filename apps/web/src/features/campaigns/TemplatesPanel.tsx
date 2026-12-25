"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QuickReplyDto, TemplateDto } from "@crm/shared";
import { fetchQuickReplies, fetchTemplates, syncTemplates } from "@/lib/bff";
import { toast } from "@/lib/toast";
import { NavIcon } from "@/components/NavIcons";
import { StageChip } from "./StageChip";
import { MarketingApiNotice } from "./MarketingApiNotice";
import {
  CATEGORY_LABEL,
  KIND_ICON,
  KIND_LABEL,
  STAGE_FILTERS,
  languageName,
  matchesSearch,
  templateIssue,
  templateKind,
  templateStage,
  type TemplateStage,
} from "./templateFormat";
import { matchesQuickSearch } from "./quickReplyFormat";
import type { TemplateType } from "./TemplateScreens";

/**
 * Las plantillas de WhatsApp, una por fila, en dos pestañas: las de Meta y los
 * mensajes normales (respuestas rápidas). Cada una abre su propia pantalla.
 */
export function TemplatesPanel({ type }: { type: TemplateType }) {
  const queryClient = useQueryClient();
  const { data: templates } = useQuery({ queryKey: ["templates"], queryFn: fetchTemplates });
  const { data: replies } = useQuery({ queryKey: ["quick-replies"], queryFn: fetchQuickReplies });

  const sync = useMutation({
    mutationFn: syncTemplates,
    onSuccess: (r) => {
      toast.success(`Listo: ${r.imported} nueva(s) y ${r.updated} actualizada(s) desde Meta.`);
      void queryClient.invalidateQueries({ queryKey: ["templates"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });

  return (
    <div className="tpls">
      <header className="tpls-head">
        <nav className="tpls-types" aria-label="Tipo de plantilla">
          <Link href="/plantillas" className={type === "meta" ? "is-on" : undefined} aria-current={type === "meta" ? "page" : undefined} data-type-tab="meta">
            <NavIcon name="whatsapp" size={14} />
            De Meta{templates ? ` · ${templates.length}` : ""}
          </Link>
          <Link
            href="/plantillas?tipo=normal"
            className={type === "normal" ? "is-on" : undefined}
            aria-current={type === "normal" ? "page" : undefined}
            data-type-tab="normal"
          >
            <NavIcon name="zap" size={14} />
            Mensajes normales{replies ? ` · ${replies.length}` : ""}
          </Link>
        </nav>
        <div className="tpls-head__actions">
          {type === "meta" && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => sync.mutate()} disabled={sync.isPending} data-import-meta>
              <NavIcon name="arrow-down" size={14} />
              {sync.isPending ? "Importando…" : "Importar de Meta"}
            </button>
          )}
          <Link href="/plantillas/nueva" className="btn btn-primary btn-sm" data-new-template>
            <NavIcon name="plus" size={14} />
            Nueva plantilla
          </Link>
        </div>
      </header>

      {type === "meta" ? (
        <MetaTemplates onImport={() => sync.mutate()} importing={sync.isPending} />
      ) : (
        <NormalMessages />
      )}
    </div>
  );
}

/** Las plantillas de Meta, con su estado. */
function MetaTemplates({ onImport, importing }: { onImport: () => void; importing: boolean }) {
  const { data: templates, isPending, isError } = useQuery({ queryKey: ["templates"], queryFn: fetchTemplates });
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState<TemplateStage | "all">("all");

  const all = templates ?? [];
  const counts = useMemo(() => {
    const c: Partial<Record<TemplateStage, number>> = {};
    for (const t of all) c[templateStage(t)] = (c[templateStage(t)] ?? 0) + 1;
    return c;
  }, [all]);
  const shown = all.filter((t) => (stage === "all" || templateStage(t) === stage) && matchesSearch(t, query));
  // Un filtro que se quedó sin plantillas (se borró la última) vuelve a «Todas».
  const activeStage = stage !== "all" && !counts[stage] ? "all" : stage;

  return (
    <>
      <p className="tpls-lead">
        Mensajes que Meta aprueba antes de usarlos. Son lo único que puedes mandar a quien no te escribió en las últimas 24 horas:
        salen en las difusiones, la bandeja, la agenda, los flujos y los seguimientos.
      </p>

      <MarketingApiNotice />

      {all.length > 0 && (
        <div className="tpls-bar">
          <label className="tpls-search">
            <NavIcon name="search" size={15} />
            <input
              className="field field-sm"
              type="search"
              value={query}
              placeholder="Buscar por nombre o por lo que dice"
              aria-label="Buscar plantillas"
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="flt-chips" role="group" aria-label="Filtrar por estado">
            <button type="button" className={`flt-chip${activeStage === "all" ? " is-on" : ""}`} aria-pressed={activeStage === "all"} onClick={() => setStage("all")}>
              Todas · {all.length}
            </button>
            {STAGE_FILTERS.filter((f) => counts[f.stage]).map((f) => (
              <button
                key={f.stage}
                type="button"
                className={`flt-chip${activeStage === f.stage ? " is-on" : ""}`}
                aria-pressed={activeStage === f.stage}
                onClick={() => setStage(f.stage)}
              >
                {f.label} · {counts[f.stage]}
              </button>
            ))}
          </div>
        </div>
      )}

      {isPending && <p className="tpls-note">Cargando plantillas…</p>}
      {isError && <p className="tpls-note">No se pudieron cargar las plantillas. Recarga la página.</p>}

      {templates && all.length === 0 && (
        <div className="tpls-empty">
          <NavIcon name="template" size={22} />
          <p>
            <strong>Aún no hay plantillas.</strong> Crea la primera, o impórtalas si ya las tienes en el panel de Meta.
          </p>
          <div className="tpls-empty__actions">
            <Link href="/plantillas/nueva?tipo=meta" className="btn btn-primary btn-sm">
              Nueva plantilla de Meta
            </Link>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onImport} disabled={importing}>
              Importar de Meta
            </button>
          </div>
        </div>
      )}

      {all.length > 0 && shown.length === 0 && (
        <p className="tpls-note">
          Ninguna plantilla coincide.{" "}
          <button type="button" className="tpls-link" onClick={() => (setQuery(""), setStage("all"))}>
            Ver todas
          </button>
        </p>
      )}

      {shown.length > 0 && (
        <ul className="tpls-list" aria-label="Plantillas de WhatsApp">
          {shown.map((t) => (
            <li key={t.id}>
              <TemplateRow template={t} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Los mensajes normales: respuestas rápidas para los chats abiertos. */
function NormalMessages() {
  const { data: replies, isPending, isError } = useQuery({ queryKey: ["quick-replies"], queryFn: fetchQuickReplies });
  const [query, setQuery] = useState("");
  const all = replies ?? [];
  const shown = all.filter((r) => matchesQuickSearch(r, query));

  return (
    <>
      <p className="tpls-lead">
        Textos listos para responder en chats abiertos, cuando el cliente te escribió en las últimas 24 horas. No pasan por Meta:
        en la bandeja los insertas con su atajo o desde «Respuestas rápidas».
      </p>

      {all.length > 0 && (
        <div className="tpls-bar">
          <label className="tpls-search">
            <NavIcon name="search" size={15} />
            <input
              className="field field-sm"
              type="search"
              value={query}
              placeholder="Buscar por nombre, atajo o lo que dice"
              aria-label="Buscar mensajes normales"
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>
      )}

      {isPending && <p className="tpls-note">Cargando mensajes…</p>}
      {isError && <p className="tpls-note">No se pudieron cargar los mensajes. Recarga la página.</p>}

      {replies && all.length === 0 && (
        <div className="tpls-empty">
          <NavIcon name="zap" size={22} />
          <p>
            <strong>Aún no hay mensajes normales.</strong> Guarda lo que tu equipo responde a diario (precios, horarios, cómo pagar) y lo
            insertan en un toque.
          </p>
          <div className="tpls-empty__actions">
            <Link href="/plantillas/nueva?tipo=normal" className="btn btn-primary btn-sm">
              Nuevo mensaje normal
            </Link>
          </div>
        </div>
      )}

      {all.length > 0 && shown.length === 0 && (
        <p className="tpls-note">
          Ningún mensaje coincide.{" "}
          <button type="button" className="tpls-link" onClick={() => setQuery("")}>
            Ver todos
          </button>
        </p>
      )}

      {shown.length > 0 && (
        <ul className="tpls-list" aria-label="Mensajes normales">
          {shown.map((r) => (
            <li key={r.id}>
              <QuickReplyRow reply={r} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function QuickReplyRow({ reply: r }: { reply: QuickReplyDto }) {
  return (
    <Link href={`/plantillas/normal/${r.id}`} className="tpl-row" data-quick-row={r.shortcut}>
      <span className="tpl-row__kind" aria-hidden>
        <NavIcon name="zap" size={16} />
      </span>
      <span className="tpl-row__main">
        <span className="tpl-row__name">{r.title}</span>
        <span className="tpl-row__excerpt">{r.body.replace(/\s*\n+\s*/g, " ")}</span>
      </span>
      <span className="tpl-row__meta">
        Mensaje normal{r.mediaType === "IMAGE" ? " · con imagen" : r.mediaType === "DOCUMENT" ? " · con documento" : ""}
      </span>
      <span className="tpl-row__state">
        <code className="tpl-shortcut">{r.shortcut}</code>
      </span>
      <span className="tpl-row__go" aria-hidden>
        <NavIcon name="chevron-right" size={16} />
      </span>
    </Link>
  );
}

function TemplateRow({ template: t }: { template: TemplateDto }) {
  const kind = templateKind(t);
  const issue = templateIssue(t);
  return (
    <Link href={`/plantillas/${t.id}`} className="tpl-row" data-template-row={t.name}>
      <span className="tpl-row__kind" title={KIND_LABEL[kind]} aria-hidden>
        <NavIcon name={KIND_ICON[kind]} size={16} />
      </span>
      <span className="tpl-row__main">
        <span className="tpl-row__name">{t.name}</span>
        <span className="tpl-row__excerpt">{t.body.replace(/\s*\n+\s*/g, " ")}</span>
      </span>
      <span className="tpl-row__meta">
        {KIND_LABEL[kind]} · {CATEGORY_LABEL[t.category] ?? t.category} · {languageName(t.language)}
      </span>
      <span className="tpl-row__state">
        <StageChip template={t} />
        {issue && (
          <span className="tpl-row__issue">
            <NavIcon name="alert" size={12} />
            {issue}
          </span>
        )}
      </span>
      <span className="tpl-row__go" aria-hidden>
        <NavIcon name="chevron-right" size={16} />
      </span>
    </Link>
  );
}
