"use client";

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import Link from "next/link";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { formatMoney, type AdSalesCounts, type AdSalesRow, type DashboardPeriod } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { fetchAdSales } from "@/lib/bff";
import {
  AD_COL,
  AD_COLUMNS,
  DEFAULT_VIEW,
  MIN_CHATS,
  barShare,
  highlights,
  isDefaultView,
  readView,
  sortAds,
  sortBy,
  toggleCol,
  toggleSort,
  type AdCol,
  type AdView,
} from "./ad-sales-view";

const CHANNEL: Record<string, string> = { whatsapp: "WhatsApp", instagram: "Instagram", messenger: "Messenger", tiktok: "TikTok" };
const rate = (part: number, of: number) => (of > 0 ? `${Math.round((part / of) * 100)} %` : "—");
const sales = (n: number) => (n === 1 ? "1 venta" : `${n} ventas`);
/** Dónde se guarda cómo quiere ver la tabla cada persona (en su navegador). */
const VIEW_KEY = "driony.panel.anuncios";

/**
 * Ventas por anuncio: qué anuncio de Meta trae clientes que compran, no solo
 * mensajes. Cada cliente cuenta para el último anuncio por el que escribió, y
 * los que llegaron sin anuncio van aparte para comparar.
 *
 * Arriba, tres respuestas (el que más vende, el que mejor convierte y el que
 * trae chats sin ventas). Debajo, la tabla: se ordena por cualquier variable y
 * cada persona elige qué columnas ver.
 */
export function AdSales({ period }: { period: DashboardPeriod }) {
  const { data, isPending, isError } = useQuery({
    queryKey: ["dashboard-ads", period],
    queryFn: () => fetchAdSales(period),
    placeholderData: keepPreviousData,
    refetchInterval: 300_000,
  });
  const [view, setView] = useState<AdView>(DEFAULT_VIEW);
  const [choosing, setChoosing] = useState(false);
  // Lo guardado se lee tras montar: en el servidor no hay navegador.
  useEffect(() => {
    try {
      setView(readView(window.localStorage.getItem(VIEW_KEY)));
    } catch {
      /* navegación privada: se queda la vista de fábrica */
    }
  }, []);
  const update = (next: AdView) => {
    setView(next);
    try {
      window.localStorage.setItem(VIEW_KEY, JSON.stringify(next));
    } catch {
      /* sin almacenamiento: vale para esta visita */
    }
  };

  const money = (n: number) => (data ? formatMoney(n, data.currency) : String(n));
  const cols = view.cols.map((k) => AD_COL[k]);
  const sortCol = AD_COL[view.sort];
  const ads = useMemo(() => (data ? sortAds(data.ads, view.sort, view.dir) : []), [data, view.sort, view.dir]);
  const max = Math.max(0, ...ads.map((a) => sortCol.value(a) ?? 0));
  const marks = data ? highlights(data.ads) : null;
  const best = data ? bestRate(data.ads) : 0;

  return (
    <section className="dash__card dash__wide ad-sales" data-ad-sales>
      <div className="dash__cardhead">
        <div className="ad-sales__title">
          <h3>
            <NavIcon name="megaphone" size={15} /> Ventas por anuncio
          </h3>
          <p>
            Los clientes que escribieron desde un anuncio de Meta en este periodo (WhatsApp, Instagram o Messenger) y lo que pasó después con
            ellos. Cada uno cuenta para el último anuncio por el que escribió.
          </p>
        </div>
      </div>

      {isPending && <p className="dash__empty">Cargando…</p>}
      {isError && <p className="dash__empty">No se pudo cargar.</p>}
      {data && data.totals.chats === 0 && (
        <p className="dash__empty" data-ad-sales-empty>
          Nadie escribió desde un anuncio en este periodo. Cuando alguien toque un anuncio de Click to WhatsApp, Instagram o Messenger y te
          escriba, verás aquí cuántos llegan a potencial y cuántos compran.
        </p>
      )}

      {data && data.totals.chats > 0 && (
        <>
          <div className="ad-sales__totals">
            <Total label="Chats de anuncios" value={String(data.totals.chats)} />
            <Total label="Potenciales" value={String(data.totals.qualified)} sub={rate(data.totals.qualified, data.totals.chats)} />
            <Total label="Ventas" value={String(data.totals.won)} sub={rate(data.totals.won, data.totals.chats)} />
            <Total label="Vendido" value={money(data.totals.wonValue)} sub={data.otherCurrencies ? `solo ${data.currency}` : undefined} />
            <Total
              label="Por cerrar"
              value={money(data.totals.openValue)}
              sub={data.totals.open === 1 ? "1 cliente en curso" : `${data.totals.open} clientes en curso`}
            />
          </div>

          <MetaLine sent={data.totals.sentToMeta} won={data.totals.won} reportable={data.totals.reportable} />

          {marks && (marks.top || marks.best || marks.leak) && (
            <ul className="ad-sales__answers" aria-label="Lo que destaca en el periodo" data-ad-answers>
              {marks.top && (
                <Answer
                  kind="top"
                  icon="trophy"
                  title="El que más vende"
                  ad={marks.top}
                  detail={marks.top.wonValue > 0 ? `${money(marks.top.wonValue)} en ${sales(marks.top.won)}` : sales(marks.top.won)}
                />
              )}
              {marks.best && (
                <Answer
                  kind="best"
                  icon="target"
                  title="El que mejor convierte"
                  ad={marks.best}
                  detail={`${rate(marks.best.won, marks.best.chats)} compran (${marks.best.won} de ${marks.best.chats})`}
                />
              )}
              {marks.leak && (
                <Answer
                  kind="leak"
                  icon="alert"
                  title="Chats sin ventas"
                  ad={marks.leak}
                  detail={`${marks.leak.chats} chats, ninguna venta${marks.leak.open > 0 ? ` · ${marks.leak.open} en curso` : ""}`}
                />
              )}
            </ul>
          )}

          <div className="ad-sales__tools">
            <label className="ad-sales__sort">
              <span>Ordenar por</span>
              <select
                className="field field-sm"
                value={view.sort}
                onChange={(e) => update(sortBy(view, e.target.value as AdView["sort"]))}
                data-ad-sort
              >
                {AD_COLUMNS.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => update(toggleSort(view, view.sort))} data-ad-dir={view.dir}>
              <NavIcon name={view.dir === "desc" ? "arrow-down" : "arrow-up"} size={13} />
              {view.dir === "desc" ? "De mayor a menor" : "De menor a mayor"}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm ad-sales__colsbtn"
              aria-expanded={choosing}
              aria-controls="ad-sales-cols"
              onClick={() => setChoosing((v) => !v)}
              data-ad-cols-toggle
            >
              <NavIcon name="rows" size={13} />
              Columnas
            </button>
          </div>

          {choosing && (
            <fieldset id="ad-sales-cols" className="ad-sales__cols" data-ad-cols>
              <legend>Qué columnas ver</legend>
              {AD_COLUMNS.map((c) => {
                const on = view.cols.includes(c.key);
                return (
                  <label key={c.key} title={c.hint}>
                    <input
                      type="checkbox"
                      checked={on}
                      // La última no se puede quitar: la tabla no se queda vacía.
                      disabled={on && view.cols.length === 1}
                      onChange={() => update(toggleCol(view, c.key))}
                      data-ad-col={c.key}
                    />
                    {c.label}
                  </label>
                );
              })}
              {!isDefaultView(view) && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => update(DEFAULT_VIEW)} data-ad-reset>
                  Restablecer
                </button>
              )}
            </fieldset>
          )}

          <div className="ad-sales__scroll">
            <div className="ad-sales__table" role="table" aria-label="Ventas por anuncio" style={{ "--ad-cols": cols.length } as CSSProperties}>
              <div className="ad-sales__row ad-sales__row--head" role="row">
                <span role="columnheader">Anuncio</span>
                {cols.map((c) => (
                  <span
                    key={c.key}
                    role="columnheader"
                    aria-sort={view.sort === c.key ? (view.dir === "desc" ? "descending" : "ascending") : "none"}
                  >
                    <button type="button" className="ad-sales__th" title={c.hint} onClick={() => update(toggleSort(view, c.key))} data-ad-th={c.key}>
                      {c.label}
                      {view.sort === c.key && <NavIcon name={view.dir === "desc" ? "arrow-down" : "arrow-up"} size={11} />}
                    </button>
                  </span>
                ))}
              </div>
              {ads.map((a) => (
                <AdRow
                  key={a.key}
                  ad={a}
                  cols={cols}
                  sorted={view.sort}
                  max={max}
                  money={money}
                  best={a.won > 0 && a.chats >= MIN_CHATS && a.won / a.chats === best}
                />
              ))}
              <Counts
                label="Sin anuncio"
                hint="Empezaron a escribir en el periodo sin venir de un anuncio"
                counts={data.organic}
                cols={cols}
                money={money}
              />
            </div>
          </div>
        </>
      )}
    </section>
  );
}

/** La mejor proporción de clientes que compran, entre los anuncios con chats suficientes. */
function bestRate(ads: AdSalesRow[]): number {
  return Math.max(0, ...ads.filter((a) => a.chats >= MIN_CHATS).map((a) => a.won / a.chats));
}

function Total({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="ad-sales__total">
      <span>{label}</span>
      <strong>{value}</strong>
      {sub && <small>{sub}</small>}
    </div>
  );
}

/** Una de las tres respuestas de arriba: qué anuncio y por qué. */
function Answer({
  kind,
  icon,
  title,
  ad,
  detail,
}: {
  kind: "top" | "best" | "leak";
  icon: "trophy" | "target" | "alert";
  title: string;
  ad: AdSalesRow;
  detail: string;
}) {
  return (
    <li data-ad-answer={kind}>
      <span className={`ad-sales__answer-icon${kind === "leak" ? " is-warn" : ""}`} aria-hidden="true">
        <NavIcon name={icon} size={16} />
      </span>
      <div>
        <span className="ad-sales__answer-title">{title}</span>
        <strong title={ad.label}>{ad.label}</strong>
        <span className="ad-sales__answer-detail">{detail}</span>
      </div>
    </li>
  );
}

/** Lo que se avisó a Meta: es lo que le enseña a la campaña qué cliente buscar. */
function MetaLine({ sent, won, reportable }: { sent: number; won: number; reportable: number }) {
  if (reportable === 0) return null;
  if (sent > 0)
    return (
      <p className="ad-sales__meta" data-ad-sales-meta="on">
        <NavIcon name="check" size={13} /> {sent === 1 ? "1 cliente se avisó" : `${sent} clientes se avisaron`} a Meta como lead o venta: tus
        campañas aprenden a buscar más como ellos.
      </p>
    );
  return (
    <p className="ad-sales__meta is-off" data-ad-sales-meta="off">
      <NavIcon name="alert" size={13} />
      <span>
        {won > 0 ? `Tienes ${won === 1 ? "1 venta" : `${won} ventas`} de anuncios que Meta no conoce.` : "Meta no sabe quién de estos chats compra."}{" "}
        Activa las conversiones para que tus campañas busquen clientes como los que compran.{" "}
        <Link href="/settings?tab=integrations">Activar conversiones</Link>
      </span>
    </p>
  );
}

function AdRow({
  ad,
  cols,
  sorted,
  max,
  money,
  best,
}: {
  ad: AdSalesRow;
  cols: AdCol[];
  sorted: AdCol["key"];
  max: number;
  money: (n: number) => string;
  best: boolean;
}) {
  const [broken, setBroken] = useState(false);
  return (
    <div className={`ad-sales__row${best ? " is-best" : ""}`} role="row" data-ad-sales-row={ad.key}>
      <span className="ad-sales__ad" role="cell">
        {ad.imageUrl && !broken ? (
          // Las miniaturas de Meta caducan: si ya no carga, el icono.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={ad.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
        ) : (
          <span className="ad-sales__thumb" aria-hidden="true">
            <NavIcon name="megaphone" size={16} />
          </span>
        )}
        <span className="ad-sales__name">
          <strong title={ad.label}>{ad.label}</strong>
          <small>
            {ad.channels.map((c) => CHANNEL[c] ?? c).join(" · ")}
            {ad.sourceType === "post" ? " · publicación" : ""}
            {best && <b className="ad-sales__best"> · el que mejor convierte</b>}
            {ad.sourceUrl && (
              <>
                {" · "}
                <a href={ad.sourceUrl} target="_blank" rel="noopener noreferrer">
                  Ver anuncio
                </a>
              </>
            )}
          </small>
        </span>
      </span>
      <Cells counts={ad} cols={cols} sorted={sorted} max={max} money={money} />
    </div>
  );
}

function Counts({
  label,
  hint,
  counts,
  cols,
  money,
}: {
  label: string;
  hint: string;
  counts: AdSalesCounts;
  cols: AdCol[];
  money: (n: number) => string;
}) {
  return (
    <div className="ad-sales__row ad-sales__row--organic" role="row" data-ad-sales-organic>
      <span className="ad-sales__ad" role="cell">
        <span className="ad-sales__thumb" aria-hidden="true">
          <NavIcon name="message" size={16} />
        </span>
        <span className="ad-sales__name">
          <strong>{label}</strong>
          <small>{hint}</small>
        </span>
      </span>
      <Cells counts={counts} cols={cols} money={money} />
    </div>
  );
}

/** El valor de una celda como se lee: «—» cuando no hay dato o no hay nada que contar en dinero. */
function show(col: AdCol, counts: AdSalesCounts, money: (n: number) => string): string {
  const v = col.value(counts);
  if (v === null) return "—";
  if (col.kind === "money") return v > 0 ? money(v) : "—";
  if (col.kind === "percent") return `${Math.round(v * 100)} %`;
  if (col.kind === "days") return `${v.toLocaleString("es", { maximumFractionDigits: 1 })} d`;
  return String(v);
}

/**
 * Las celdas de una fila, en las columnas elegidas. En la columna por la que se
 * ordena, una barra dice cuánto es esa fila frente a la mayor.
 */
function Cells({
  counts,
  cols,
  sorted,
  max = 0,
  money,
}: {
  counts: AdSalesCounts;
  cols: AdCol[];
  sorted?: AdCol["key"];
  max?: number;
  money: (n: number) => string;
}) {
  return (
    <>
      {cols.map((c) => {
        const isSorted = sorted === c.key;
        const share = isSorted ? barShare(c.value(counts), max) : 0;
        return (
          <span
            key={c.key}
            role="cell"
            data-label={c.label}
            data-ad-cell={c.key}
            className={[c.key === "rate" ? "ad-sales__rate" : "", isSorted ? "is-sorted" : ""].filter(Boolean).join(" ") || undefined}
          >
            {show(c, counts, money)}
            {share > 0 && <i className="ad-sales__bar" style={{ "--share": share } as CSSProperties} aria-hidden="true" />}
          </span>
        );
      })}
    </>
  );
}
