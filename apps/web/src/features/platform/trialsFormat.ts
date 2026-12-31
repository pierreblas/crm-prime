import { TRIAL_EMAIL_KINDS, trialEmailDueAt, type PlatformTrialRow, type TrialEmailKind, type TrialEmailStage } from "@crm/shared";
import { date, dateTime } from "./platformFormat";

/**
 * Consola › Pruebas: cómo se lee cada prueba y cada uno de sus correos. Aparte
 * del panel para poder probarlo sin pantalla.
 */

export const TRIAL_EMAIL_LABEL: Record<TrialEmailKind, string> = {
  trial_ending: "3 días antes",
  trial_last_day: "Último día",
  trial_ended: "3 días después",
};

/** La versión de un correo de la prueba, según lo que la empresa llegó a usar. */
export const TRIAL_STAGE_LABEL: Record<TrialEmailStage, string> = {
  used: "con sus resultados",
  no_chats: "versión «sin chats»",
  no_channel: "versión «sin canal»",
};

export const TRIAL_STATE_LABEL: Record<PlatformTrialRow["state"], string> = {
  trial: "En prueba",
  paid: "Con plan",
  free: "Sigue en Gratis",
  off: "Suspendida",
};

/** «en 2 d», «hoy», «hace 3 d»: cuánto falta o cuánto hace que terminó. */
export function untilOrSince(iso: string, now: Date = new Date()): string {
  const ms = new Date(iso).getTime() - now.getTime();
  const hours = Math.abs(ms) / 3_600_000;
  if (hours < 24) return ms >= 0 ? `en ${Math.max(1, Math.round(hours))} h` : `hace ${Math.max(1, Math.round(hours))} h`;
  const days = Math.round(hours / 24);
  return ms >= 0 ? `en ${days} d` : `hace ${days} d`;
}

/** Lo que la empresa llegó a usar, en una línea. */
export function trialUseLabel(r: Pick<PlatformTrialRow, "channels" | "chats" | "aiChats">): string {
  if (r.chats === 0) return r.channels === 0 ? "Sin canal conectado" : "Canal conectado, sin chats";
  const chats = r.chats === 1 ? "1 chat" : `${r.chats.toLocaleString("es")} chats`;
  return r.aiChats > 0 ? `${chats} · ${r.aiChats.toLocaleString("es")} con el agente` : `${chats} · ninguno con el agente`;
}

export interface TrialEmailCell {
  /** ok: salió · fail: no salió o salió a medias · wait: le toca más adelante · none: no le toca o ya pasó. */
  tone: "ok" | "fail" | "wait" | "none";
  label: string;
  /** Segunda línea, en pequeño: a quién, qué versión o por qué falló. */
  detail: string;
}

/** Una casilla de la tabla: qué pasó (o pasará) con ese correo de esa prueba. */
export function trialEmailCell(r: PlatformTrialRow, kind: TrialEmailKind, now: Date = new Date()): TrialEmailCell {
  const mail = r.emails.find((e) => e.kind === kind);
  if (mail) {
    const version = mail.stage ? TRIAL_STAGE_LABEL[mail.stage] : "";
    // Avisos anteriores a que se apuntara la entrega: consta que se registró, no a cuántos llegó.
    if (mail.sent === null) return { tone: "none", label: `Registrado · ${dateTime(mail.at)}`, detail: "sin detalle de la entrega" };
    if (mail.sent === 0) return { tone: "fail", label: `No salió · ${dateTime(mail.at)}`, detail: mail.error ?? "sin motivo apuntado" };
    if ((mail.failed ?? 0) > 0) {
      return { tone: "fail", label: `Salió a ${mail.sent} de ${mail.to} · ${dateTime(mail.at)}`, detail: mail.error ?? "" };
    }
    const who = mail.sent === 1 ? "a 1 administrador" : `a ${mail.sent} administradores`;
    return { tone: "ok", label: `Enviado · ${dateTime(mail.at)}`, detail: [who, version].filter(Boolean).join(" · ") };
  }
  if (r.state === "paid") return { tone: "none", label: "—", detail: "ya tiene un plan" };
  if (r.state === "off") return { tone: "none", label: "—", detail: "empresa suspendida" };
  if (r.next) {
    if (r.next.kind === kind) {
      const due = new Date(r.next.at).getTime() <= now.getTime();
      return { tone: "wait", label: due ? "Sale en unos minutos" : `Toca el ${dateTime(r.next.at)}`, detail: "" };
    }
    // Uno posterior al que toca ahora: todavía no es su momento.
    if (TRIAL_EMAIL_KINDS.indexOf(kind) > TRIAL_EMAIL_KINDS.indexOf(r.next.kind)) {
      return { tone: "wait", label: `Toca el ${date(trialEmailDueAt(kind, r.endsAt).toISOString())}`, detail: "" };
    }
  }
  return { tone: "none", label: "No se envió", detail: "pasó su momento" };
}

export const TRIAL_FILTERS = ["all", "trial", "paid", "free", "failed"] as const;
export type TrialFilter = (typeof TRIAL_FILTERS)[number];
export const TRIAL_FILTER_LABEL: Record<TrialFilter, string> = {
  all: "Todas",
  trial: "En prueba",
  paid: "Con plan",
  free: "Sin comprar",
  failed: "Con fallo",
};

const mailFailed = (r: PlatformTrialRow) => r.emails.some((e) => e.sent === 0 || (e.failed ?? 0) > 0);

/** La lista con el filtro y el texto de búsqueda (nombre o subdominio de la empresa). */
export function filterTrials(rows: PlatformTrialRow[], f: { filter: TrialFilter; q: string }): PlatformTrialRow[] {
  const q = f.q.trim().toLowerCase();
  return rows.filter((r) => {
    if (q && !r.org.name.toLowerCase().includes(q) && !r.org.slug.toLowerCase().includes(q)) return false;
    switch (f.filter) {
      case "trial":
        return r.state === "trial";
      case "paid":
        return r.state === "paid";
      case "free":
        return r.state === "free" || r.state === "off";
      case "failed":
        return mailFailed(r);
      default:
        return true;
    }
  });
}

/** Lo que sale en el CSV: una fila por prueba y una columna por correo. */
export function trialCsvRows(rows: PlatformTrialRow[], now: Date = new Date()): Record<string, string>[] {
  return rows.map((r) => {
    const cell = (kind: TrialEmailKind) => {
      const c = trialEmailCell(r, kind, now);
      return [c.label, c.detail].filter((x) => x && x !== "—").join(" · ");
    };
    return {
      empresa: r.org.name,
      subdominio: r.org.slug,
      alta: r.startedAt.slice(0, 10),
      prueba_termina: r.endsAt.slice(0, 10),
      estado: TRIAL_STATE_LABEL[r.state],
      plan: r.planName,
      canales: String(r.channels),
      chats: String(r.chats),
      chats_con_agente: String(r.aiChats),
      correo_3_dias_antes: cell("trial_ending"),
      correo_ultimo_dia: cell("trial_last_day"),
      correo_3_dias_despues: cell("trial_ended"),
    };
  });
}
