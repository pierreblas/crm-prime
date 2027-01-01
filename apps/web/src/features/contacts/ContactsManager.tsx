"use client";

import { readableInk } from "@/lib/readable-ink";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "@/lib/toast";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { confirmDialog } from "@/lib/confirm";
import {
  CONTACT_PAGE_SIZES,
  contactOriginLabels,
  phoneLabel,
  type ContactListItem,
  type SourceDto,
} from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { Pagination } from "@/components/Pagination";
import { CustomFieldsEditor } from "./CustomFieldsEditor";
import { ImportContactsDialog } from "./ImportContactsDialog";
import { ExportContactsDialog } from "./ExportContactsDialog";
import { contactFieldsOnly } from "@/lib/custom-fields";
import { useCan } from "@/lib/use-can";
import { confirmAndDeleteContacts, refreshAfterContactDeletion } from "./delete-contacts";
import {
  ContactDrawer,
  ORIGIN_COLORS,
  hasAttribution,
  initials,
} from "./ContactDrawer";
import {
  createContact,
  createDeal,
  fetchContactDirectory,
  fetchCustomFields,
  fetchMe,
  fetchSources,
  setContactSource,
  updateContact,
} from "@/lib/bff";

export function ContactsManager() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [showFields, setShowFields] = useState(false);
  const [showWebhook, setShowWebhook] = useState(false);
  const [importing, setImporting] = useState(false);
  // Exportar la lista entera es cosa del administrador (la API lo comprueba igual).
  const [exporting, setExporting] = useState(false);
  const { data: me } = useQuery({ queryKey: ["me"], queryFn: fetchMe, staleTime: 60_000 });
  const isAdmin = me?.role === "ADMIN";
  const [openId, setOpenId] = useState<string | null>(null);

  // Por páginas: una empresa con miles de contactos (importados, de anuncios)
  // no cabe en una sola lista.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(CONTACT_PAGE_SIZES[0]);
  const { data, isPending, isPlaceholderData } = useQuery({
    queryKey: ["contact-directory", search, page, pageSize],
    queryFn: () => fetchContactDirectory({ search, page, pageSize }),
    // Al cambiar de página se ve la anterior hasta que llega la nueva.
    placeholderData: keepPreviousData,
  });
  const contacts = data?.items;
  const total = data?.total ?? 0;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  // Si la página pedida ya no existe (se eliminaron contactos), llega la última.
  useEffect(() => {
    if (data && !isPlaceholderData && data.page !== page) setPage(data.page);
  }, [data, isPlaceholderData, page]);
  const resultsRef = useRef<HTMLTableElement>(null);
  const goPage = (p: number) => {
    setPage(p);
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    resultsRef.current?.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  };
  const from = data && total ? (data.page - 1) * data.pageSize + 1 : 0;
  const to = data ? from + data.items.length - 1 : 0;
  const { data: sources = [] } = useQuery({
    queryKey: ["sources"],
    queryFn: fetchSources,
  });
  const { data: fields = [] } = useQuery({
    queryKey: ["custom-fields"],
    queryFn: fetchCustomFields,
    select: contactFieldsOnly,
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["contact-directory"] });

  // El panel lee del listado, así que al guardar se refresca solo.
  const openContact = (contacts ?? []).find((c) => c.id === openId) ?? null;

  // Elegir varios para eliminarlos: solo con permiso, y solo de lo que se ve
  // (si la búsqueda esconde alguno elegido, no entra).
  const canDelete = useCan("delete");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const visibleIds = (contacts ?? []).map((c) => c.id);
  const picked = visibleIds.filter((id) => selected.has(id));
  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const clearSelection = () => setSelected(new Set());
  const remove = useMutation({
    mutationFn: (ids: string[]) => confirmAndDeleteContacts(ids),
    onSuccess: (n, ids) => {
      if (n === null) return;
      toast.success(n === 1 ? "Contacto eliminado" : `${n.toLocaleString("es")} contactos eliminados`);
      clearSelection();
      if (openId && ids.includes(openId)) setOpenId(null);
      refreshAfterContactDeletion(queryClient);
    },
    onError: (e) => toast.error((e as Error).message),
  });

  return (
    <div style={{ maxWidth: 1200, margin: "0 auto", padding: 24, paddingBottom: picked.length ? 110 : 24 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <input
          style={searchInput}
          value={search}
          placeholder="Buscar por nombre o teléfono…"
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <button onClick={() => setShowWebhook((v) => !v)} style={toolBtn}>
          <NavIcon name="globe" size={15} />
          Webhook
        </button>
        <button onClick={() => setShowFields((v) => !v)} style={toolBtn}>
          <NavIcon name="settings" size={15} />
          Campos
        </button>
        <button onClick={() => setImporting(true)} style={toolBtn} data-open-import>
          <NavIcon name="arrow-up" size={15} />
          Importar
        </button>
        {isAdmin && (
          <button onClick={() => setExporting(true)} style={toolBtn} data-open-export>
            <NavIcon name="arrow-down" size={15} />
            Exportar
          </button>
        )}
        <button onClick={() => setCreating((v) => !v)} style={primaryBtn}>
          Nuevo contacto
        </button>
      </div>
      {importing && <ImportContactsDialog onClose={() => setImporting(false)} />}
      {exporting && <ExportContactsDialog search={search} matching={total} onClose={() => setExporting(false)} />}

      {showWebhook && <WebhookInfo />}
      {showFields && (
        <div style={infoBox}>
          <CustomFieldsEditor />
        </div>
      )}

      {creating && (
        <NewContactForm
          sources={sources}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            refresh();
          }}
        />
      )}

      {isPending && <p style={muted}>Cargando…</p>}
      {data && total > 0 && (
        <p style={countLine} aria-live="polite" data-contacts-count>
          {total <= data.items.length
            ? `${total.toLocaleString("es")} ${total === 1 ? "contacto" : "contactos"}`
            : `${from.toLocaleString("es")}–${to.toLocaleString("es")} de ${total.toLocaleString("es")} contactos`}
        </p>
      )}

      <table ref={resultsRef} style={{ ...table, opacity: isPlaceholderData ? 0.6 : 1 }} aria-busy={isPlaceholderData}>
        <thead>
          <tr>
            {canDelete && (
              <th style={checkCell}>
                <SelectAllBox
                  state={!picked.length ? "none" : picked.length === visibleIds.length ? "all" : "some"}
                  disabled={!visibleIds.length}
                  onToggle={() => (picked.length === visibleIds.length ? clearSelection() : setSelected(new Set(visibleIds)))}
                />
              </th>
            )}
            <Th>Contacto</Th>
            <Th>Llegó por</Th>
            <Th>Fuente</Th>
            <Th>Etiquetas</Th>
            <Th>Opt-in</Th>
            <Th>Último mensaje</Th>
          </tr>
        </thead>
        <tbody>
          {(contacts ?? []).map((c) => (
            <ContactRow
              key={c.id}
              contact={c}
              onOpen={() => setOpenId(c.id)}
              selectable={canDelete}
              checked={selected.has(c.id)}
              onToggle={() => toggle(c.id)}
            />
          ))}
        </tbody>
      </table>
      {data && total > CONTACT_PAGE_SIZES[0] && (
        <div className="list-foot" data-contacts-pager>
          <Pagination page={data.page} pages={pages} onPage={goPage} label="Páginas de contactos" />
          <label className="list-foot__size">
            <span>Mostrar</span>
            <select
              className="field field-sm"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              aria-label="Contactos por página"
            >
              {CONTACT_PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <span>por página</span>
          </label>
        </div>
      )}

      {contacts && contacts.length === 0 && !isPending && (
        <div style={emptyState}>
          <NavIcon name="user" size={28} />
          <p style={{ margin: "10px 0 0", fontWeight: 600 }}>
            {search.trim() ? "Sin resultados" : "Todavía no hay contactos"}
          </p>
          <p style={{ ...muted, margin: "4px 0 0", fontSize: 13 }}>
            {search.trim()
              ? `Ningún contacto coincide con «${search.trim()}».`
              : "Llegarán solos en cuanto alguien escriba a tu WhatsApp, o créalos a mano."}
          </p>
        </div>
      )}

      {canDelete && picked.length > 0 && (
        <div className="kb-bulk" role="toolbar" aria-label="Acciones con los contactos elegidos" data-contacts-bulk>
          <div className="kb-bulk__count">
            <strong>{picked.length.toLocaleString("es")}</strong> {picked.length === 1 ? "elegido" : "elegidos"}
            {picked.length < visibleIds.length && (
              <button type="button" className="kb-bulk__link" onClick={() => setSelected(new Set(visibleIds))} data-select-all>
                Elegir los {visibleIds.length.toLocaleString("es")} {pages > 1 ? "de esta página" : "de la lista"}
              </button>
            )}
          </div>
          <div className="kb-bulk__actions">
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={remove.isPending}
              onClick={() => remove.mutate(picked)}
              data-bulk="delete"
            >
              <NavIcon name="trash" size={13} /> {remove.isPending ? "Eliminando…" : "Eliminar"}
            </button>
          </div>
          <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={clearSelection} aria-label="Quitar la selección" title="Quitar la selección">
            <NavIcon name="x" size={14} />
          </button>
        </div>
      )}

      {openContact && (
        <ContactDrawer
          contact={openContact}
          sources={sources}
          fields={fields}
          onClose={() => setOpenId(null)}
          onSaved={refresh}
        />
      )}
    </div>
  );
}

function WebhookInfo() {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const url = `${origin}/api/v1/webhooks/lead`;
  const example = `curl -X POST ${url} \\
  -H "x-webhook-token: TU_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"phone":"+51999...","name":"Ana","source":"Facebook Ads","tags":["nuevo"],"fields":{"ciudad":"Lima"}}'`;
  return (
    <div style={infoBox}>
      <strong>Webhook para recibir leads</strong>
      <p style={{ ...muted, margin: "6px 0" }}>
        Envía leads desde landing pages, anuncios, n8n o Zapier con un{" "}
        <code>POST</code> a esta URL y el header{" "}
        <code>x-webhook-token</code> = tu <code>LEAD_WEBHOOK_TOKEN</code>. Crea o
        actualiza el contacto por teléfono (fuente, etiquetas y campos incluidos).
      </p>
      <code style={urlBox}>{url}</code>
      <pre style={pre}>{example}</pre>
    </div>
  );
}

/** La casilla de la cabecera: todos, ninguno o algunos (raya). */
function SelectAllBox({ state, disabled, onToggle }: { state: "all" | "some" | "none"; disabled: boolean; onToggle: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === "some";
  }, [state]);
  return (
    <label style={checkLabel}>
      <input
        ref={ref}
        type="checkbox"
        checked={state === "all"}
        disabled={disabled}
        onChange={onToggle}
        aria-label={state === "all" ? "Quitar la selección" : "Elegir todos los de la lista"}
        data-select-page
      />
    </label>
  );
}

function ContactRow({
  contact: c,
  onOpen,
  selectable,
  checked,
  onToggle,
}: {
  contact: ContactListItem;
  onOpen: () => void;
  selectable: boolean;
  checked: boolean;
  onToggle: () => void;
}) {
  const last = c.lastMessageAt ? new Date(c.lastMessageAt) : null;

  return (
    <tr style={tr} onClick={onOpen} className={`contact-row${checked ? " is-checked" : ""}`}>
      {selectable && (
        <td style={checkCell} onClick={(e) => e.stopPropagation()}>
          <label style={checkLabel}>
            <input
              type="checkbox"
              checked={checked}
              onChange={onToggle}
              aria-label={`Elegir ${c.name || phoneLabel(c.phone, c.waUsername)}`}
              data-contact-check
            />
          </label>
        </td>
      )}
      <td style={td}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={avatar}>{initials(c.name ?? phoneLabel(c.phone, c.waUsername))}</span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600 }}>{c.name || "Sin nombre"}</div>
            <div style={{ ...muted, fontSize: 12.5 }}>{phoneLabel(c.phone, c.waUsername)}</div>
          </div>
        </div>
      </td>

      <td style={td}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span style={badge(ORIGIN_COLORS[c.origin])}>
            {contactOriginLabels[c.origin]}
          </span>
          {/* Un contacto con campaña detrás merece verse desde la tabla. */}
          {hasAttribution(c) && (
            <span style={campaignChip} title="Tiene datos de campaña">
              <NavIcon name="megaphone" size={11} />
              campaña
            </span>
          )}
        </div>
        {c.originDetail && (
          <div style={{ ...muted, fontSize: 11.5, marginTop: 3 }}>
            {c.originDetail.length > 26
              ? `${c.originDetail.slice(0, 26)}…`
              : c.originDetail}
          </div>
        )}
      </td>

      <td style={td}>
        {c.source ? (
          <span style={badge(c.source.color ?? "var(--surface-3)")}>{c.source.name}</span>
        ) : (
          <span style={muted}>—</span>
        )}
      </td>

      <td style={td}>
        <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
          {c.tags.slice(0, 3).map((t) => (
            <span key={t.name} style={badge(t.color ?? "var(--surface-3)")}>
              {t.name}
            </span>
          ))}
          {c.tags.length > 3 && (
            <span style={{ ...muted, fontSize: 12 }}>+{c.tags.length - 3}</span>
          )}
          {c.tags.length === 0 && <span style={muted}>—</span>}
        </div>
      </td>

      <td style={td}>
        {c.optIn ? (
          <span style={{ ...okMark, color: "var(--positive)" }}>
            <NavIcon name="check" size={14} /> Sí
          </span>
        ) : (
          <span style={{ ...okMark, color: "var(--danger)" }}>
            <NavIcon name="x" size={14} /> No
          </span>
        )}
      </td>

      <td style={{ ...td, ...muted, fontSize: 12.5, whiteSpace: "nowrap" }}>
        {last ? relativeDay(last) : "—"}
      </td>
    </tr>
  );
}

// "hace 3 h" / "ayer" / "12 sep": orientación sin saturar la columna.
function relativeDay(d: Date): string {
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 60) return `hace ${Math.max(1, mins)} min`;
  if (mins < 60 * 24) return `hace ${Math.round(mins / 60)} h`;
  if (mins < 60 * 48) return "ayer";
  return d.toLocaleDateString("es", { day: "numeric", month: "short" });
}

function NewContactForm({
  sources,
  onClose,
  onSaved,
}: {
  sources: SourceDto[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [sourceId, setSourceId] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      createContact({ name: name.trim() || null, phone: phone.trim(), sourceId }),
    onSuccess: () => {
      toast.success("Contacto creado");
      onSaved();
    },
  });

  return (
    <div style={formBox}>
      <input style={input} value={name} placeholder="Nombre" onChange={(e) => setName(e.target.value)} />
      <input style={input} value={phone} placeholder="Teléfono (+51…)" onChange={(e) => setPhone(e.target.value)} />
      <select style={input} value={sourceId ?? ""} onChange={(e) => setSourceId(e.target.value || null)}>
        <option value="">— Sin fuente —</option>
        {sources.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
      {save.isError && (
        <span style={{ color: "var(--danger)", fontSize: 13, alignSelf: "center" }}>
          {(save.error as Error).message}
        </span>
      )}
      <button onClick={onClose} style={ghostBtn}>Cancelar</button>
      <button
        onClick={() => save.mutate()}
        disabled={!phone.trim() || save.isPending}
        style={primaryBtn}
      >
        {save.isPending ? "Guardando…" : "Crear"}
      </button>
    </div>
  );
}

// Procedencia técnica: por qué vía entró el contacto. `detail` precisa cuál
// (el número de WhatsApp que lo recibió, la integración del webhook…).

const avatar: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: 34,
  height: 34,
  flexShrink: 0,
  borderRadius: "50%",
  background: "rgba(37,211,102,0.12)",
  color: "var(--positive, var(--positive))",
  fontSize: 12,
  fontWeight: 700,
};

const campaignChip: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  fontSize: 10.5,
  fontWeight: 600,
  padding: "2px 7px",
  borderRadius: 999,
  background: "rgba(122,95,176,0.18)",
  color: "light-dark(#563b8f, #c9b6f0)",
};

const okMark: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  fontSize: 13,
};

const toolBtn: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 7,
  padding: "9px 14px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "transparent",
  color: "var(--text)",
  cursor: "pointer",
  fontSize: 13.5,
};

function badge(bg: string): React.CSSProperties {
  return {
    fontSize: 11,
    padding: "3px 9px",
    borderRadius: 999,
    background: bg,
    color: readableInk(bg),
    whiteSpace: "nowrap",
  };
}

const emptyState: React.CSSProperties = {
  textAlign: "center",
  color: "var(--muted)",
  padding: "48px 24px",
};

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th style={{ textAlign: "left", padding: "10px 12px", fontSize: 12, color: "var(--muted)", fontWeight: 600, borderBottom: "1px solid var(--border)" }}>
      {children}
    </th>
  );
}

const table: React.CSSProperties = {
  width: "100%",
  borderCollapse: "collapse",
  marginTop: 18,
  background: "var(--panel)",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-lg)",
  overflow: "hidden",
  boxShadow: "var(--shadow-card)",
};

const tr: React.CSSProperties = { borderBottom: "1px solid var(--border)" };
const countLine: React.CSSProperties = { margin: "14px 2px -8px", fontSize: 13, color: "var(--muted)", fontVariantNumeric: "tabular-nums" };
// La casilla ocupa toda la celda: atinarle no debe abrir la ficha.
const checkCell: React.CSSProperties = { width: 44, padding: 0, borderBottom: "1px solid var(--border)", verticalAlign: "middle" };
const checkLabel: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "center", width: 44, minHeight: 44, cursor: "pointer" };
const td: React.CSSProperties = { padding: "12px", fontSize: 14, verticalAlign: "middle" };
const muted: React.CSSProperties = { color: "var(--muted)", fontSize: 14 };

const searchInput: React.CSSProperties = {
  flex: 1,
  padding: "10px 12px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "var(--field)",
  color: "var(--text)",
  fontSize: 14,
  boxSizing: "border-box",
};

const formBox: React.CSSProperties = {
  display: "flex",
  gap: 10,
  alignItems: "center",
  marginTop: 12,
  padding: 14,
  background: "var(--panel)",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-lg)",
  flexWrap: "wrap",
};

const input: React.CSSProperties = {
  flex: 1,
  minWidth: 140,
  padding: "9px 11px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "var(--field)",
  color: "var(--text)",
  fontSize: 14,
  boxSizing: "border-box",
};

const miniInput: React.CSSProperties = {
  padding: "4px 8px",
  borderRadius: 6,
  border: "1px solid var(--border)",
  background: "var(--field)",
  color: "var(--text)",
  fontSize: 13,
};

const select: React.CSSProperties = {
  padding: "6px 9px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "var(--field)",
  color: "var(--text)",
  fontSize: 13,
};


const primaryBtn: React.CSSProperties = {
  padding: "9px 16px",
  borderRadius: "var(--r-sm)",
  border: "none",
  background: "var(--accent)",
  color: "var(--accent-ink)",
  fontWeight: 600,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

const ghostBtn: React.CSSProperties = {
  padding: "7px 12px",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  background: "transparent",
  color: "var(--muted)",
  cursor: "pointer",
  fontSize: 13,
  whiteSpace: "nowrap",
};

const miniBtn: React.CSSProperties = {
  padding: "2px 8px",
  borderRadius: 6,
  border: "none",
  background: "var(--accent)",
  color: "var(--accent-ink)",
  cursor: "pointer",
  fontWeight: 700,
};

const linkBtn: React.CSSProperties = {
  fontSize: 13,
  color: "var(--accent-text)",
  textDecoration: "none",
};

const infoBox: React.CSSProperties = {
  marginTop: 12,
  padding: 16,
  background: "var(--panel)",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-lg)",
};

const urlBox: React.CSSProperties = {
  display: "block",
  padding: "8px 10px",
  background: "var(--field)",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  fontSize: 13,
  color: "var(--positive)",
  wordBreak: "break-all",
};

const pre: React.CSSProperties = {
  marginTop: 10,
  padding: 12,
  background: "var(--field)",
  borderRadius: "var(--r-sm)",
  border: "1px solid var(--border)",
  fontSize: 12,
  color: "var(--muted)",
  overflowX: "auto",
  whiteSpace: "pre-wrap",
};

function chip(color: string | null): React.CSSProperties {
  const bg =
    color && /^#?[0-9a-fA-F]{3,8}$/.test(color)
      ? color.startsWith("#")
        ? color
        : `#${color}`
      : "#2c4b7a";
  return {
    fontSize: 11,
    padding: "2px 9px",
    borderRadius: 999,
    background: bg,
    color: readableInk(bg),
  };
}
