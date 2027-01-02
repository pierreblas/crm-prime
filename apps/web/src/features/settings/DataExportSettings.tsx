"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ACCOUNT_EXPORT_PART_ROWS,
  Role,
  accountExportFileName,
  accountExportReadme,
  buildXlsx,
  contactExportCsv,
  contactExportTable,
  dealEventsExportTable,
  dealsExportTable,
  exportTableCsv,
  knowledgeDocFile,
  messagesExportTable,
  notesExportTable,
  sortContactsForExport,
  sortMessagesForExport,
  uniqueFileNames,
  zipFiles,
  type AccountExportKind,
  type AccountExportNumber,
  type AccountExportReadmeEntry,
  type AccountExportSummary,
  type ContactListItem,
  type ExportDeal,
  type ExportDealEvent,
  type ExportKnowledgeDoc,
  type ExportMessage,
  type ExportNote,
  type ExportTable,
} from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import {
  fetchAccountExportPage,
  fetchAccountExportSummary,
  fetchContactExportPage,
  fetchCustomFields,
  fetchFlow,
  fetchFlows,
  fetchMe,
  fetchWhatsappChannels,
} from "@/lib/bff";
import { contactFieldsOnly, leadFieldsOnly } from "@/lib/custom-fields";
import { flowExportFile } from "@/features/flows/flowTransfer";

type Format = "xlsx" | "csv";
type Section = "contacts" | "chats" | "deals" | "knowledge" | "flows";
const SECTIONS: Section[] = ["contacts", "chats", "deals", "knowledge", "flows"];

interface Step {
  done: number;
  total: number;
  state: "wait" | "run" | "ok";
}

interface Done {
  fileName: string;
  files: number;
  /** Dirección del archivo ya armado, para volver a bajarlo sin repetir todo. */
  url: string;
}

const n = (value: number) => value.toLocaleString("es");
const plural = (count: number, one: string, many: string) => `${n(count)} ${count === 1 ? one : many}`;

/** Cuántas filas va a leer cada parte (para el avance). */
function rowsOf(section: Section, s: AccountExportSummary): number {
  if (section === "contacts") return s.contacts;
  if (section === "chats") return s.messages + s.notes;
  if (section === "deals") return s.deals + s.dealEvents;
  if (section === "knowledge") return s.knowledgeDocs;
  return s.flows;
}

const TITLES: Record<Section, string> = {
  contacts: "Contactos",
  chats: "Conversaciones",
  deals: "Oportunidades",
  knowledge: "Documentos de conocimiento",
  flows: "Flujos",
};

function describe(section: Section, s: AccountExportSummary): string {
  switch (section) {
    case "contacts":
      return s.contacts ? `${plural(s.contacts, "contacto", "contactos")}, con sus etiquetas y campos` : "No hay contactos";
    case "chats":
      return s.messages
        ? `${plural(s.messages, "mensaje", "mensajes")} de ${plural(s.conversations, "chat", "chats")}` +
            (s.notes ? ` y ${plural(s.notes, "nota interna", "notas internas")}` : "")
        : "No hay mensajes";
    case "deals":
      return s.deals
        ? `${plural(s.deals, "oportunidad", "oportunidades")}, con su etapa` + (s.dealEvents ? ` y su historial (${plural(s.dealEvents, "movimiento", "movimientos")})` : "")
        : "No hay oportunidades";
    case "knowledge":
      return s.knowledgeDocs ? `${plural(s.knowledgeDocs, "documento", "documentos")}, con su texto` : "No hay documentos";
    case "flows":
      return s.flows ? `${plural(s.flows, "flujo", "flujos")}, en el mismo archivo que da «Exportar» en Flujos` : "No hay flujos";
  }
}

/**
 * Ajustes › Copia de tus datos. El administrador se descarga, en un solo
 * archivo comprimido, lo que su empresa tiene en Driony: contactos,
 * conversaciones con sus notas, oportunidades con su historial, documentos de
 * conocimiento y flujos. Vale en cualquier plan.
 *
 * Cada lista se pide al servidor por tramos y los archivos se arman aquí, en
 * el navegador, igual que al exportar contactos.
 */
export function DataExportSettings() {
  const { data: me } = useQuery({ queryKey: ["me"], queryFn: fetchMe });
  const isAdmin = me?.role === Role.ADMIN;
  const summaryQuery = useQuery({ queryKey: ["account-export-summary"], queryFn: fetchAccountExportSummary, enabled: isAdmin });
  const summary = summaryQuery.data;
  const { data: customFields = [] } = useQuery({ queryKey: ["custom-fields"], queryFn: fetchCustomFields, enabled: isAdmin });

  const [picked, setPicked] = useState<Record<Section, boolean>>({ contacts: true, chats: true, deals: true, knowledge: true, flows: true });
  const [format, setFormat] = useState<Format>("xlsx");
  const [steps, setSteps] = useState<Partial<Record<Section, Step>>>({});
  const [building, setBuilding] = useState(false);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const urlRef = useRef<string | null>(null);

  // Al salir de la pantalla: se corta lo que esté a medias y se suelta el archivo.
  useEffect(
    () => () => {
      abort.current?.abort();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  const available = (s: Section) => !!summary && rowsOf(s, summary) > 0;
  const chosen = SECTIONS.filter((s) => picked[s] && available(s));

  async function run() {
    if (!summary || chosen.length === 0) return;
    const controller = new AbortController();
    abort.current = controller;
    const { signal } = controller;
    const stop = () => {
      if (signal.aborted) throw new DOMException("Cancelado", "AbortError");
    };
    setError(null);
    setDone(null);
    setBuilding(false);
    setRunning(true);
    setSteps(Object.fromEntries(chosen.map((s) => [s, { done: 0, total: rowsOf(s, summary), state: "wait" } satisfies Step])));
    const advance = (s: Section, by: number) =>
      setSteps((prev) => {
        const step = prev[s];
        return step ? { ...prev, [s]: { ...step, done: step.done + by, total: Math.max(step.total, step.done + by), state: "run" } } : prev;
      });
    const finish = (s: Section) =>
      setSteps((prev) => {
        const step = prev[s];
        return step ? { ...prev, [s]: { ...step, done: Math.max(step.done, step.total), state: "ok" } } : prev;
      });

    /** Toda una lista, tramo a tramo. `onPage` recibe cada tramo según llega. */
    async function readAll<T>(kind: AccountExportKind, onPage: (items: T[]) => void | Promise<void>) {
      let after: string | null = null;
      // Tope de vueltas por si el servidor devolviera siempre «hay más».
      for (let turn = 0; turn < 20_000; turn++) {
        const page: { items: T[]; next: string | null } = await fetchAccountExportPage<T>(kind, after, signal);
        await onPage(page.items);
        if (!page.next) return;
        after = page.next;
      }
      throw new Error("La lista no termina nunca. Vuelve a intentarlo.");
    }

    try {
      const text = new TextEncoder();
      const files: { name: string; data: Uint8Array }[] = [];
      const entries: AccountExportReadmeEntry[] = [];
      const notes: string[] = [];
      const addTable = async (base: string, sheet: string, table: ExportTable, what: string) => {
        const name = `${base}.${format}`;
        const data = format === "xlsx" ? await buildXlsx({ name: sheet, columns: table.columns, rows: table.rows }) : text.encode(exportTableCsv(table));
        files.push({ name, data });
        entries.push({ file: name, what });
      };

      if (chosen.includes("contacts")) {
        const all: ContactListItem[] = [];
        let after: string | null = null;
        for (let turn = 0; turn < 20_000; turn++) {
          const page = await fetchContactExportPage({ after }, signal);
          all.push(...page.items);
          advance("contacts", page.items.length);
          if (!page.next) break;
          after = page.next;
        }
        if (all.length) {
          const table = contactExportTable(sortContactsForExport(all), contactFieldsOnly(customFields));
          const name = `contactos.${format}`;
          files.push({
            name,
            data: format === "xlsx" ? await buildXlsx({ name: "Contactos", columns: table.columns, rows: table.rows }) : text.encode(contactExportCsv(table)),
          });
          entries.push({ file: name, what: `${plural(all.length, "contacto", "contactos")}. Se puede volver a subir con «Importar» en Contactos.` });
        }
        finish("contacts");
      }

      if (chosen.includes("chats")) {
        // Una cuenta grande sale en varios archivos, por fechas: cada uno se
        // arma y se suelta antes de seguir leyendo.
        const inParts = summary.messages > ACCOUNT_EXPORT_PART_ROWS;
        let part: ExportMessage[] = [];
        let partNumber = 0;
        let messages = 0;
        let stored = 0;
        let purged = 0;
        const flush = async () => {
          if (!part.length) return;
          partNumber++;
          const sorted = sortMessagesForExport(part);
          const from = part[0]!.at.slice(0, 10);
          const to = part[part.length - 1]!.at.slice(0, 10);
          await addTable(
            inParts ? `conversaciones-${String(partNumber).padStart(2, "0")}` : "conversaciones",
            "Conversaciones",
            messagesExportTable(sorted),
            `${plural(part.length, "mensaje", "mensajes")}, uno por fila: un chat detrás de otro y cada uno en orden` + (inParts ? ` (del ${from} al ${to})` : "") + ".",
          );
          part = [];
        };
        await readAll<ExportMessage>("messages", async (items) => {
          for (const m of items) {
            if (m.attachment === "stored") stored++;
            else if (m.attachment === "purged") purged++;
          }
          messages += items.length;
          part.push(...items);
          advance("chats", items.length);
          if (part.length >= ACCOUNT_EXPORT_PART_ROWS) await flush();
        });
        await flush();
        const allNotes: ExportNote[] = [];
        await readAll<ExportNote>("notes", (items) => {
          allNotes.push(...items);
          advance("chats", items.length);
        });
        if (allNotes.length) await addTable("notas", "Notas", notesExportTable(allNotes), `${plural(allNotes.length, "nota interna", "notas internas")} de los chats.`);
        if (messages) {
          notes.push(
            "Archivos adjuntos (fotos, audios, documentos): no van en esta copia. La",
            "columna «Adjunto» de las conversaciones dice qué mensajes tenían uno.",
            `  Siguen guardados en Driony: ${n(stored)}`,
            `  Borrados por antigüedad: ${n(purged)}`,
          );
        }
        finish("chats");
      }

      if (chosen.includes("deals")) {
        const deals: ExportDeal[] = [];
        await readAll<ExportDeal>("deals", (items) => {
          deals.push(...items);
          advance("deals", items.length);
        });
        if (deals.length) {
          await addTable("oportunidades", "Oportunidades", dealsExportTable(deals, leadFieldsOnly(customFields)), `${plural(deals.length, "oportunidad", "oportunidades")}, con su etapa de ahora.`);
        }
        const events: ExportDealEvent[] = [];
        await readAll<ExportDealEvent>("deal-events", (items) => {
          events.push(...items);
          advance("deals", items.length);
        });
        if (events.length) {
          await addTable("oportunidades-historial", "Historial", dealEventsExportTable(events), `${plural(events.length, "movimiento", "movimientos")}: cambios de etapa, de vendedor, de valor…`);
        }
        finish("deals");
      }

      if (chosen.includes("knowledge")) {
        const docs: ExportKnowledgeDoc[] = [];
        await readAll<ExportKnowledgeDoc>("knowledge", (items) => {
          docs.push(...items);
          advance("knowledge", items.length);
        });
        docs.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
        const docFiles = docs.map((d, i) => knowledgeDocFile(d, i));
        const names = uniqueFileNames(docFiles.map((f) => f.name));
        docFiles.forEach((f, i) => files.push({ name: `documentos/${names[i]}`, data: text.encode(f.content) }));
        if (docs.length) entries.push({ file: "documentos/", what: `${plural(docs.length, "documento", "documentos")} de conocimiento, cada uno en un archivo de texto.` });
        finish("knowledge");
      }

      if (chosen.includes("flows")) {
        const list = (await fetchFlows()).flows;
        const flowFiles: { fileName: string; content: string }[] = [];
        for (const f of list) {
          stop();
          flowFiles.push(flowExportFile(await fetchFlow(f.id)));
          advance("flows", 1);
        }
        const names = uniqueFileNames(flowFiles.map((f) => f.fileName));
        flowFiles.forEach((f, i) => files.push({ name: `flujos/${names[i]}`, data: text.encode(f.content) }));
        if (list.length) entries.push({ file: "flujos/", what: `${plural(list.length, "flujo", "flujos")}. Cada archivo se vuelve a subir con «Importar» en Flujos.` });
        finish("flows");
      }

      stop();
      setBuilding(true);
      // Los números conectados van en el LÉEME; si no se pueden leer, la copia sale igual.
      let numbers: AccountExportNumber[] | null = null;
      try {
        numbers = (await fetchWhatsappChannels()).map((c) => ({
          display: c.displayPhoneNumber,
          label: c.label,
          phoneNumberId: c.phoneNumberId,
          accountId: c.wabaId,
          mode: c.mode,
          active: c.isActive,
        }));
      } catch {
        numbers = null;
      }
      const now = new Date();
      const readme = accountExportReadme({
        company: summary.company,
        now,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? "",
        entries,
        numbers,
        notes,
      });
      const zip = await zipFiles([{ name: "LEEME.txt", data: text.encode(readme) }, ...files]);
      stop();
      const fileName = accountExportFileName(now);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: "application/zip" }));
      urlRef.current = url;
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setDone({ fileName, files: files.length + 1, url });
    } catch (e) {
      if (signal.aborted) return;
      setError((e as Error).message || "No se pudo armar la copia");
    } finally {
      if (abort.current === controller) {
        setRunning(false);
        setBuilding(false);
      }
    }
  }

  function cancel() {
    abort.current?.abort();
    abort.current = null;
    setRunning(false);
    setBuilding(false);
    setSteps({});
  }

  const totals = Object.values(steps).reduce((acc, s) => ({ done: acc.done + (s?.done ?? 0), total: acc.total + (s?.total ?? 0) }), { done: 0, total: 0 });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-data-export>
      <header>
        <h3 style={{ margin: "0 0 4px" }}>Copia de tus datos</h3>
        <p style={muted}>
          Descarga en un solo archivo lo que tu empresa tiene en Driony, para guardarlo o llevarlo a otra herramienta. Tus datos son tuyos: puedes
          hacerlo cuando quieras y en cualquier plan.
        </p>
      </header>

      {me && !isAdmin ? (
        <p style={card} role="note" data-export-forbidden>
          Solo un administrador puede descargar la copia: lleva todos los contactos y las conversaciones de la empresa.
        </p>
      ) : summaryQuery.isError ? (
        <p style={card} role="alert">
          No se pudo leer qué hay para copiar.{" "}
          <button type="button" className="btn btn-ghost" onClick={() => void summaryQuery.refetch()}>
            Reintentar
          </button>
        </p>
      ) : !summary ? (
        <div className="skeleton" style={{ height: 220, borderRadius: "var(--r-md)" }} />
      ) : done ? (
        <section style={card} role="status" data-export-done>
          <p style={doneLine}>
            <NavIcon name="check" size={14} />
            <span>
              Se descargó <strong>{done.fileName}</strong>, con {plural(done.files, "archivo", "archivos")} dentro. Si no lo ves en tus descargas,{" "}
              <a href={done.url} download={done.fileName} style={linkStyle} data-export-again>
                bájalo otra vez
              </a>
              .
            </span>
          </p>
          <p className="imp__note" style={{ marginTop: 10 }}>
            Ábrelo y empieza por LEEME.txt: explica qué trae cada archivo. Lleva datos personales de tus clientes: guárdalo en un lugar seguro.
          </p>
          <div style={{ marginTop: 12 }}>
            <button type="button" className="btn btn-ghost" onClick={() => setDone(null)}>
              Hacer otra copia
            </button>
          </div>
        </section>
      ) : (
        <>
          <section style={card} aria-label="Qué incluir">
            <h4 style={secTitle}>Qué incluir</h4>
            <div className="imp__opts">
              {SECTIONS.map((s) => {
                const can = available(s);
                return (
                  <label key={s} className="imp__check" style={can ? undefined : { cursor: "default" }}>
                    <input
                      type="checkbox"
                      checked={can && picked[s]}
                      disabled={!can || running}
                      onChange={(e) => setPicked((p) => ({ ...p, [s]: e.target.checked }))}
                      data-export-pick={s}
                    />
                    <span>
                      {TITLES[s]}
                      <span style={hint}>{describe(s, summary)}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </section>

          <section style={card} role="radiogroup" aria-label="Formato de las tablas">
            <h4 style={secTitle}>Formato de las tablas</h4>
            <div className="imp__opts">
              <label className="imp__check">
                <input type="radio" name="data-export-format" checked={format === "xlsx"} disabled={running} onChange={() => setFormat("xlsx")} data-export-format="xlsx" />
                <span>
                  Excel (.xlsx)
                  <span style={hint}>Se abre con doble clic, con filtros y fechas listas para ordenar.</span>
                </span>
              </label>
              <label className="imp__check">
                <input type="radio" name="data-export-format" checked={format === "csv"} disabled={running} onChange={() => setFormat("csv")} data-export-format="csv" />
                <span>
                  CSV
                  <span style={hint}>Texto separado por comas, para subirlo a otra herramienta.</span>
                </span>
              </label>
            </div>
          </section>

          <p className="imp__note">
            Los archivos adjuntos (fotos, audios, documentos) no van en la copia: en cada mensaje se indica si tenía uno. Las plantillas de WhatsApp
            están en tu cuenta de Meta, no en Driony.
          </p>

          {running && (
            <section style={card} role="status" aria-live="polite" data-export-progress>
              <div className="imp__progress">
                <progress value={building ? 1 : totals.done} max={building ? 1 : Math.max(totals.total, 1)} />
                <span>{building ? "Armando el archivo…" : `${n(totals.done)} de ${n(totals.total)}`}</span>
              </div>
              <ul style={stepList}>
                {chosen.map((s) => {
                  const step = steps[s];
                  if (!step) return null;
                  return (
                    <li key={s} style={stepRow} data-export-step={s} data-state={step.state}>
                      <span>{TITLES[s]}</span>
                      <span style={{ color: "var(--muted)", fontVariantNumeric: "tabular-nums" }}>
                        {step.state === "ok" ? "Listo" : step.state === "run" ? `${n(step.done)} de ${n(step.total)}` : "En espera"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {error && (
            <p className="imp__error" role="alert" data-export-error>
              No se pudo armar la copia: {error}
            </p>
          )}

          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" className="btn btn-primary" disabled={running || chosen.length === 0} onClick={() => void run()} data-export-run>
              {running ? "Armando la copia…" : error ? "Reintentar" : "Descargar copia"}
            </button>
            {running && (
              <button type="button" className="btn btn-ghost" onClick={cancel} data-export-cancel>
                Cancelar
              </button>
            )}
            {!running && chosen.length === 0 && <span className="imp__note">Marca al menos una cosa para copiar.</span>}
          </div>
        </>
      )}
    </div>
  );
}

const muted: React.CSSProperties = { color: "var(--muted)", fontSize: 14, marginTop: 0, maxWidth: "68ch" };
const card: React.CSSProperties = {
  background: "var(--panel)",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-md)",
  padding: 14,
  margin: 0,
  fontSize: 13,
};
const secTitle: React.CSSProperties = { margin: "0 0 10px", fontSize: 13, color: "var(--muted)", fontWeight: 600 };
const hint: React.CSSProperties = { display: "block", color: "var(--muted)", fontSize: 12.5, marginTop: 1 };
const doneLine: React.CSSProperties = { display: "flex", gap: 8, alignItems: "flex-start", margin: 0, fontSize: 13 };
const linkStyle: React.CSSProperties = { color: "inherit", textDecoration: "underline" };
const stepList: React.CSSProperties = { listStyle: "none", margin: "12px 0 0", padding: 0, display: "flex", flexDirection: "column", gap: 6 };
const stepRow: React.CSSProperties = { display: "flex", justifyContent: "space-between", gap: 12, fontSize: 13 };
