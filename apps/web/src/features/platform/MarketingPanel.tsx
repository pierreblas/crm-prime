"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BUSINESS_TYPES, MARKETING_DAYS, type BusinessType, type MarketingConversionDto, type MarketingDays, type MarketingReport } from "@crm/shared";
import { fetchPlatformMarketing } from "@/lib/bff";
import { NavIcon, type IconName } from "@/components/NavIcons";
import { dateTime, prettyPhone, toCsv, waLink } from "./platformFormat";

const KIND: Record<string, { label: string; icon: IconName }> = {
  signup: { label: "Cuenta creada", icon: "user" },
  implementation: { label: "Pide implementación", icon: "wrench" },
  meeting: { label: "Pide reunión", icon: "calendar" },
  diagnosis: { label: "Pide diagnóstico", icon: "search" },
};
const kindOf = (c: MarketingConversionDto) => KIND[c.kind === "signup" ? "signup" : (c.interest ?? "implementation")]!;
const SLOT: Record<string, string> = { morning: "mañana", afternoon: "tarde" };

/** De dónde vino, en una línea: fuente · medio · campaña · anuncio. */
function adLine(c: Pick<MarketingConversionDto, "utmSource" | "utmMedium" | "utmCampaign" | "utmContent" | "referrer">): string {
  if (!c.utmSource && !c.utmCampaign) {
    if (!c.referrer) return "Directo";
    try {
      return new URL(c.referrer).hostname.replace(/^www\./, "");
    } catch {
      return "Directo";
    }
  }
  return [c.utmSource, c.utmMedium, c.utmCampaign, c.utmContent].filter(Boolean).join(" · ");
}

const META: Record<string, string> = { sent: "enviado", failed: "no llegó", skipped: "sin datos del navegador" };

/**
 * La API de conversiones de Meta: si el servidor también avisa a Meta (además
 * del píxel del navegador) y cómo le va en el periodo.
 */
function MetaCapiStatus({ meta, days }: { meta: MarketingReport["meta"]; days: MarketingDays }) {
  if (!meta.configured) {
    return (
      <p className="pc-ads__warn" role="status" data-meta-capi="off">
        <NavIcon name="alert" size={14} />
        <span>
          Meta solo recibe los avisos del navegador, y los bloqueadores se los comen. Para que también avise el servidor, pon en
          .env.production el número del píxel (NEXT_PUBLIC_META_PIXEL_ID) y la clave de la API de conversiones (META_CAPI_TOKEN) y vuelve a
          construir la API.
        </span>
      </p>
    );
  }
  const head = meta.testMode ? "API de conversiones de Meta en modo prueba: los avisos van a «Probar eventos» y no cuentan." : "API de conversiones de Meta activa.";
  return (
    <p className={meta.failed ? "pc-ads__warn" : "pc-ads__meta"} role="status" data-meta-capi={meta.failed ? "failing" : "on"}>
      <NavIcon name={meta.failed ? "alert" : "check"} size={14} />
      <span>
        {head} En estos {days} días: {meta.sent} {meta.sent === 1 ? "aviso enviado" : "avisos enviados"}
        {meta.failed > 0 && ` y ${meta.failed} que no ${meta.failed === 1 ? "llegó" : "llegaron"}`}.
        {meta.failed > 0 && meta.lastError && ` Motivo del último: ${meta.lastError}`}
      </span>
    </p>
  );
}

/** Consola › Publicidad: qué anuncio trajo cada cuenta y cada solicitud de la landing. */
export function MarketingPanel({ onOpenOrg }: { onOpenOrg: (id: string) => void }) {
  const [days, setDays] = useState<MarketingDays>(30);
  const q = useQuery({ queryKey: ["platform", "marketing", days], queryFn: () => fetchPlatformMarketing(days) });
  const d = q.data;

  function exportCsv() {
    if (!d) return;
    const csv = toCsv(
      d.conversions.map((c) => ({
        fecha: c.createdAt,
        tipo: kindOf(c).label,
        empresa: c.org?.name ?? c.company ?? "",
        subdominio: c.org?.slug ?? "",
        nombre: c.name ?? "",
        whatsapp: c.phone ?? "",
        correo: c.email ?? "",
        rubro: c.businessType ? (BUSINESS_TYPES[c.businessType as BusinessType]?.label ?? c.businessType) : "",
        dia: c.preferredDate ?? "",
        franja: c.preferredSlot ? SLOT[c.preferredSlot] : "",
        mensaje: c.message ?? "",
        utm_source: c.utmSource ?? "",
        utm_medium: c.utmMedium ?? "",
        utm_campaign: c.utmCampaign ?? "",
        utm_content: c.utmContent ?? "",
        utm_term: c.utmTerm ?? "",
        fbclid: c.fbclid ?? "",
        pagina: c.landingPath ?? "",
        venia_de: c.referrer ?? "",
        primera_visita: c.firstSeenAt ?? "",
        recomendado_por: c.referredBy?.name ?? "",
        crm: c.crmUrl ?? "",
        meta: c.meta ? `${META[c.meta]}${c.metaError ? `: ${c.metaError}` : ""}` : "",
      })),
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8" }));
    a.download = `driony-publicidad-${days}d-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <section className="pc-panel pc-ads" data-marketing-panel>
      <div className="pc-panel__head">
        <div>
          <h2>Publicidad</h2>
          <p className="pc-muted pc-ads__lead">Las cuentas creadas y las solicitudes de la landing de anuncios, con el anuncio del que llegaron.</p>
        </div>
        <div className="pc-ads__tools">
          <div className="seg seg-sm" role="group" aria-label="Periodo">
            {MARKETING_DAYS.map((n) => (
              <button key={n} type="button" className={days === n ? "is-active" : undefined} aria-pressed={days === n} onClick={() => setDays(n)}>
                {n} días
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={exportCsv} disabled={!d || d.conversions.length === 0}>
            <NavIcon name="arrow-down" size={14} /> CSV
          </button>
        </div>
      </div>

      {d && !d.crmReady && (
        <p className="pc-ads__warn" role="status">
          <NavIcon name="alert" size={14} />
          <span>
            Las solicitudes no están entrando a tu CRM: elige la empresa propia en Implementaciones › Ajustes del cotizador y revisa que su embudo
            tenga etapas. Mientras tanto se guardan aquí.
          </span>
        </p>
      )}
      {d && <MetaCapiStatus meta={d.meta} days={days} />}
      {q.isError && <p className="pc-ads__error">No se pudo cargar la publicidad.</p>}
      {q.isPending && <div className="skeleton" style={{ height: 120 }} />}

      {d && d.conversions.length === 0 && <p className="pc-empty">Aún no hay cuentas ni solicitudes en estos {days} días.</p>}

      {d && d.campaigns.length > 0 && (
        <div className="pc-ads__block">
          <h3>Por campaña</h3>
          <table className="pc-table pc-ads__campaigns">
            <thead>
              <tr>
                <th>De dónde</th>
                <th className="num">Cuentas</th>
                <th className="num">Solicitudes</th>
              </tr>
            </thead>
            <tbody>
              {d.campaigns.map((c) => (
                <tr key={`${c.source}|${c.medium}|${c.campaign}`}>
                  <td>
                    <span className="pc-ads__source">{c.source === "directo" ? "Directo" : c.source}</span>
                    {(c.medium || c.campaign) && <span className="pc-ads__camp">{[c.medium, c.campaign].filter(Boolean).join(" · ")}</span>}
                  </td>
                  <td className="num">{c.signups}</td>
                  <td className="num">{c.requests}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {d && d.conversions.length > 0 && (
        <div className="pc-ads__block">
          <h3>
            Una por una <span className="pc-muted">· {d.conversions.length === 500 ? "las 500 más nuevas" : d.conversions.length}</span>
          </h3>
          <ul className="pc-ads__list">
            {d.conversions.map((c) => {
              const k = kindOf(c);
              return (
                <li key={c.id} className="pc-ads__row" data-conversion={c.kind}>
                  <span className="pc-ads__when">{dateTime(c.createdAt)}</span>
                  <span className="pc-ads__kind" data-kind={c.kind}>
                    <NavIcon name={k.icon} size={13} />
                    {k.label}
                  </span>
                  <span className="pc-ads__who">
                    <strong>{c.org?.name ?? c.company ?? "—"}</strong>
                    {c.kind === "request" && (
                      <span>
                        {c.name}
                        {c.phone && (
                          <>
                            {" · "}
                            <a href={waLink(c.phone)} target="_blank" rel="noopener noreferrer">
                              {prettyPhone(c.phone)}
                            </a>
                          </>
                        )}
                        {c.preferredDate && ` · ${c.preferredDate}${c.preferredSlot ? `, ${SLOT[c.preferredSlot]}` : ""}`}
                      </span>
                    )}
                  </span>
                  <span className="pc-ads__from" title={c.landingPath ?? undefined}>
                    {adLine(c)}
                    {c.referredBy && (
                      <>
                        {" · "}
                        <button type="button" className="pc-refs__org" data-referred-by onClick={() => onOpenOrg(c.referredBy!.id)}>
                          Recomendado por {c.referredBy.name}
                        </button>
                      </>
                    )}
                  </span>
                  <span className="pc-ads__go">
                    {c.org ? (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenOrg(c.org!.id)}>
                        Ficha
                      </button>
                    ) : c.crmUrl ? (
                      <a className="btn btn-ghost btn-sm" href={c.crmUrl} target="_blank" rel="noopener noreferrer">
                        Ver en el CRM
                      </a>
                    ) : (
                      <span className="pc-muted">Sin CRM</span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
