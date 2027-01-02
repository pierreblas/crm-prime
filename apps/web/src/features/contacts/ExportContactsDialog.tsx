"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import {
  buildXlsx,
  contactExportCsv,
  contactExportFileName,
  contactExportTable,
  sortContactsForExport,
  type ContactListItem,
} from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { fetchContactExportPage, fetchCustomFields } from "@/lib/bff";
import { contactFieldsOnly } from "@/lib/custom-fields";

type Format = "xlsx" | "csv";
type Scope = "search" | "all";

interface Done {
  count: number;
  columns: number;
  fileName: string;
  /** Dirección del archivo ya armado, para volver a bajarlo sin repetir todo. */
  url: string;
}

const MIME: Record<Format, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv;charset=utf-8",
};

const n = (value: number) => value.toLocaleString("es");
const contactsWord = (count: number) => (count === 1 ? "contacto" : "contactos");

/**
 * Exporta los contactos a Excel o CSV. La lista se pide al servidor por
 * tramos y el archivo se arma en el navegador, igual que «Importar» lo lee
 * aquí: así sirve con treinta contactos y con treinta mil.
 */
export function ExportContactsDialog({
  search,
  matching,
  onClose,
}: {
  /** La búsqueda que hay puesta en la lista (vacía si no hay). */
  search: string;
  /** Cuántos contactos muestra la lista con esa búsqueda. */
  matching: number;
  onClose: () => void;
}) {
  const query = search.trim();
  const { data: fields = [] } = useQuery({ queryKey: ["custom-fields"], queryFn: fetchCustomFields, select: contactFieldsOnly });
  const [scope, setScope] = useState<Scope>(query ? "search" : "all");
  const [format, setFormat] = useState<Format>("xlsx");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [building, setBuilding] = useState(false);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Al cerrar: se corta lo que esté a medias y se suelta el archivo.
  useEffect(
    () => () => {
      abort.current?.abort();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  async function run() {
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setDone(null);
    setProgress(null);
    setBuilding(false);
    setRunning(true);
    try {
      const all: ContactListItem[] = [];
      let after: string | null = null;
      let total = 0;
      // Tope de vueltas por si el servidor devolviera siempre «hay más».
      for (let turn = 0; turn < 5000; turn++) {
        const page = await fetchContactExportPage({ search: scope === "search" ? query : "", after }, controller.signal);
        if (page.total !== null) total = page.total;
        all.push(...page.items);
        setProgress({ done: all.length, total: Math.max(total, all.length) });
        if (!page.next) break;
        after = page.next;
      }
      if (controller.signal.aborted) return;
      if (all.length === 0) {
        setDone({ count: 0, columns: 0, fileName: "", url: "" });
        return;
      }
      setBuilding(true);
      const table = contactExportTable(sortContactsForExport(all), fields);
      const fileName = contactExportFileName(format);
      const content: BlobPart =
        format === "xlsx"
          ? ((await buildXlsx({ name: "Contactos", columns: table.columns, rows: table.rows })) as BlobPart)
          : contactExportCsv(table);
      if (controller.signal.aborted) return;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      const url = URL.createObjectURL(new Blob([content], { type: MIME[format] }));
      urlRef.current = url;
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setDone({ count: all.length, columns: table.columns.length, fileName, url });
    } catch (e) {
      if (controller.signal.aborted) return;
      setError((e as Error).message || "No se pudo exportar");
    } finally {
      if (abort.current === controller) {
        setRunning(false);
        setBuilding(false);
      }
    }
  }

  if (typeof document === "undefined") return null;
  const exportLabel =
    scope === "search" && query ? `Exportar ${n(matching)} ${contactsWord(matching)}` : "Exportar todos los contactos";

  return createPortal(
    <>
      <div className="imp-backdrop" onClick={onClose} />
      <div
        className="imp"
        style={{ width: "min(560px, calc(100vw - 32px))" }}
        role="dialog"
        aria-modal="true"
        aria-label="Exportar contactos"
        data-export-contacts
      >
        <header className="imp__head">
          <div>
            <h3>Exportar contactos</h3>
            <p>Descarga tu lista en un archivo, para guardarla o llevarla a otra herramienta.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar">
            <NavIcon name="x" size={15} />
          </button>
        </header>

        <div className="imp__body">
          {done ? (
            done.count === 0 ? (
              <p className="imp__note" role="status" data-export-empty>
                No hay contactos para exportar{scope === "search" && query ? ` con «${query}»` : ""}.
              </p>
            ) : (
              <div className="imp__result" role="status" data-export-done>
                <div className="imp__stats">
                  <div><strong>{n(done.count)}</strong><span>{contactsWord(done.count)}</span></div>
                  <div><strong>{done.columns}</strong><span>columnas</span></div>
                </div>
                <p style={doneLine}>
                  <NavIcon name="check" size={14} />
                  <span>
                    Se descargó <strong>{done.fileName}</strong>. Si no lo ves en tus descargas,{" "}
                    <a href={done.url} download={done.fileName} style={linkStyle} data-export-again>
                      bájalo otra vez
                    </a>
                    .
                  </span>
                </p>
                <p className="imp__note">Lleva datos personales de tus clientes: guárdalo en un lugar seguro.</p>
              </div>
            )
          ) : (
            <>
              {query && (
                <section className="imp__sec imp__opts" role="radiogroup" aria-label="Qué contactos">
                  <h4>Qué contactos</h4>
                  <label className="imp__check">
                    <input type="radio" name="export-scope" checked={scope === "search"} disabled={running} onChange={() => setScope("search")} data-export-scope="search" />
                    <span>
                      Solo {matching === 1 ? "el" : `los ${n(matching)}`} que coincide{matching === 1 ? "" : "n"} con «{query}»
                    </span>
                  </label>
                  <label className="imp__check">
                    <input type="radio" name="export-scope" checked={scope === "all"} disabled={running} onChange={() => setScope("all")} data-export-scope="all" />
                    <span>Todos los contactos</span>
                  </label>
                </section>
              )}

              <section className="imp__sec imp__opts" role="radiogroup" aria-label="Formato">
                <h4>Formato</h4>
                <label className="imp__check">
                  <input type="radio" name="export-format" checked={format === "xlsx"} disabled={running} onChange={() => setFormat("xlsx")} data-export-format="xlsx" />
                  <span>
                    Excel (.xlsx)
                    <span style={hint}>Se abre con doble clic. Los teléfonos quedan como texto, con su «+».</span>
                  </span>
                </label>
                <label className="imp__check">
                  <input type="radio" name="export-format" checked={format === "csv"} disabled={running} onChange={() => setFormat("csv")} data-export-format="csv" />
                  <span>
                    CSV
                    <span style={hint}>Texto separado por comas, para subirlo a otra herramienta.</span>
                  </span>
                </label>
              </section>

              <p className="imp__note">
                Lleva teléfono, nombre, etiquetas, fuente y tus campos, en las mismas columnas que lee «Importar»: puedes volver a
                subirlo aquí. Las conversaciones no van en este archivo: la copia completa está en{" "}
                <a href="/settings?tab=data" style={linkStyle}>
                  Ajustes › Copia de tus datos
                </a>
                .
              </p>

              {running && (
                <div className="imp__progress" role="status" aria-live="polite" data-export-progress>
                  <progress value={building ? 1 : (progress?.done ?? 0)} max={building ? 1 : Math.max(progress?.total ?? 0, 1)} />
                  <span>
                    {building
                      ? "Armando el archivo…"
                      : progress
                        ? `${n(progress.done)} de ${n(progress.total)} ${contactsWord(progress.total)}`
                        : "Leyendo contactos…"}
                  </span>
                </div>
              )}
              {error && (
                <p className="imp__error" role="alert" data-export-error>
                  No se pudo exportar: {error}
                </p>
              )}
            </>
          )}
        </div>

        <footer className="imp__foot">
          {done ? (
            <button type="button" className="btn btn-primary" onClick={onClose} autoFocus>
              Listo
            </button>
          ) : (
            <>
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                Cancelar
              </button>
              <button type="button" className="btn btn-primary" disabled={running} onClick={() => void run()} autoFocus data-export-run>
                {running ? "Exportando…" : error ? "Reintentar" : exportLabel}
              </button>
            </>
          )}
        </footer>
      </div>
    </>,
    document.body,
  );
}

const hint: React.CSSProperties = { display: "block", color: "var(--muted)", fontSize: 12.5, marginTop: 1 };
const doneLine: React.CSSProperties = { display: "flex", gap: 8, alignItems: "flex-start", margin: 0, fontSize: 13 };
const linkStyle: React.CSSProperties = { color: "inherit", textDecoration: "underline" };
