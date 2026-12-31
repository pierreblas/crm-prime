import { platformEmailStatus, type PlatformEmailGroup, type PlatformEmailRow, type PlatformEmailStatusFilter, type PlatformEmailsDto } from "@crm/shared";
import { TRIAL_STAGE_LABEL } from "./trialsFormat";

/**
 * Consola › Correos: cómo se nombra cada aviso y cómo se lee su resultado.
 * Aparte del panel para poder probarlo sin pantalla.
 */

/** El nombre de cada aviso que el cobro manda por correo. */
export const EMAIL_KIND_LABEL: Record<string, string> = {
  trial_ending: "Prueba: 3 días antes",
  trial_last_day: "Prueba: último día",
  trial_ended: "Prueba: 3 días después",
  paid: "Pago recibido",
  renews_soon: "Su plan se renueva pronto",
  pay_due: "Toca pagar el plan",
  charge_failed: "No se pudo cobrar",
  grace_last_day: "Último día para pagar",
  downgraded: "Pasó a Gratis",
  canceled: "Canceló la renovación",
  referral_first_paid: "Su referido pagó: ganó saldo",
};
export const emailKindLabel = (kind: string): string => EMAIL_KIND_LABEL[kind] ?? (kind ? `Aviso «${kind}»` : "Aviso sin nombre");

export const EMAIL_GROUP_LABEL: Record<PlatformEmailGroup | "all", string> = {
  all: "Todos",
  trial: "Prueba",
  billing: "Pagos y plan",
  referral: "Referidos",
};
export const EMAIL_STATUS_LABEL: Record<PlatformEmailStatusFilter, string> = { all: "Todos", sent: "Enviados", failed: "Con fallo" };

export interface EmailOutcome {
  /** ok: salió a todos · fail: no salió o salió a medias · none: no consta cómo salió. */
  tone: "ok" | "fail" | "none";
  label: string;
  /** Segunda línea, en pequeño: a quién, qué versión o por qué falló. */
  detail: string;
}

/** Qué pasó con un aviso, en dos líneas. */
export function emailOutcome(r: Pick<PlatformEmailRow, "to" | "sent" | "failed" | "error" | "stage">): EmailOutcome {
  switch (platformEmailStatus(r)) {
    // Avisos anteriores a que se apuntara la entrega: consta que se registró, no a cuántos llegó.
    case "unknown":
      return { tone: "none", label: "Registrado", detail: "sin detalle de la entrega" };
    case "failed":
      return { tone: "fail", label: "No salió", detail: r.error ?? "sin motivo apuntado" };
    case "partial":
      return { tone: "fail", label: `Salió a ${r.sent} de ${r.to}`, detail: r.error ?? "" };
    default: {
      const who = r.sent === 1 ? "a 1 administrador" : `a ${r.sent} administradores`;
      return { tone: "ok", label: "Enviado", detail: [who, r.stage ? TRIAL_STAGE_LABEL[r.stage] : ""].filter(Boolean).join(" · ") };
    }
  }
}

/** La segunda línea de la cifra del Resumen («Correos con fallo»): cuántos sí salieron, y en qué periodo. */
export function emailsKpiSub(t: PlatformEmailsDto["totals"], days: number): string {
  if (t.all === 0) return `ningún aviso en ${days} días`;
  return t.sent === 1 ? `1 enviado bien en ${days} días` : `${t.sent.toLocaleString("es")} enviados bien en ${days} días`;
}

/** Lo que sale en el CSV: una fila por aviso. */
export function emailCsvRows(rows: PlatformEmailRow[]): Record<string, string>[] {
  return rows.map((r) => {
    const o = emailOutcome(r);
    return {
      fecha: r.at,
      empresa: r.org.name,
      subdominio: r.org.slug,
      aviso: emailKindLabel(r.kind),
      destinatarios: r.to === null ? "" : String(r.to),
      enviados: r.sent === null ? "" : String(r.sent),
      fallidos: r.failed === null ? "" : String(r.failed),
      resultado: o.label,
      detalle: o.detail,
    };
  });
}
