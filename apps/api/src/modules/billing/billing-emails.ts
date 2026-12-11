import { asSentence } from "@crm/shared";
import { renderSystemEmail, type RenderedEmail } from "../auth/system-email";

/**
 * Los correos del cobro, a los administradores de la empresa. Van en español:
 * Ajustes › Plan aún no está traducido y el correo del sistema no sabe el
 * idioma de cada persona. Aparte del servicio para poder verlos y probarlos.
 */
export const BILLING_NOTICE_KINDS = ["paid", "renews_soon", "pay_due", "charge_failed", "grace_last_day", "downgraded", "canceled", "trial_ending", "referral_first_paid"] as const;
export type BillingNoticeKind = (typeof BILLING_NOTICE_KINDS)[number];

export interface BillingNoticeData {
  orgName: string;
  /** «Pro», o «Tokens extra, 20 M» para un paquete. */
  planName: string;
  /** «USD 49». */
  amount: string;
  /** «30 de diciembre». */
  date: string;
  /** El motivo de un cobro fallido, como lo dio la pasarela. */
  reason?: string;
  /** Ajustes › Plan en el subdominio de la empresa. */
  url: string;
  /** El pago fue de tokens extra: `date` es hasta cuándo valen. */
  isPack?: boolean;
  /** Cobro fallido con otro intento programado: «5 de enero». Sin él, no se promete otro. */
  retryDate?: string;
  /** Saldo de referidos que se descuenta: «USD 15». `amount` es entonces lo que queda por cobrar. */
  credit?: string;
  /** El saldo cubrió el pago entero: no se cobró nada. */
  coveredByCredit?: boolean;
  /** Referidos: la empresa recomendada que empezó a pagar. `amount` es el saldo ganado. */
  referredName?: string;
  /** Referidos: lo que se gana por cada mes que el referido siga pagando («USD 5»). */
  monthlyReward?: string;
}

export function billingEmail(kind: BillingNoticeKind, d: BillingNoticeData): RenderedEmail {
  const reason = `Te llega este correo porque eres administrador de ${d.orgName} en Driony.`;
  const action = { url: d.url, label: "Ir a mi plan" };
  const base = { locale: "es" as const, context: d.orgName, reason };
  // Con saldo de referidos, una frase más; sin saldo, los correos quedan como siempre.
  const withCredit = (paragraphs: string[], line: string) => (d.credit ? [...paragraphs, line] : paragraphs);
  switch (kind) {
    case "paid":
      if (d.coveredByCredit && d.credit) {
        return renderSystemEmail({
          ...base,
          subject: `Tu plan ${d.planName} se pagó con tu saldo`,
          preheader: "No se cobró nada.",
          title: "Pagado con tu saldo",
          paragraphs: [`Tu plan ${d.planName} se pagó con ${d.credit} de tu saldo de referidos. No se cobró nada.`, `Tu plan está pagado hasta el ${d.date}.`],
          action: { ...action, label: "Ver mis pagos" },
        });
      }
      return renderSystemEmail({
        ...base,
        subject: `Recibimos tu pago de ${d.amount}`,
        preheader: `${d.planName}: listo.`,
        title: "Pago recibido",
        paragraphs: d.isPack
          ? [`Recibimos tu pago de ${d.amount} por ${d.planName}.`, `Los tokens ya están en tu cuenta y valen hasta el ${d.date}. Se gastan cuando se acaba el cupo de tu plan.`]
          : withCredit([`Recibimos tu pago de ${d.amount} por ${d.planName}. Ya está activo.`, `Tu plan está pagado hasta el ${d.date}.`], `Además se usaron ${d.credit} de tu saldo de referidos.`),
        action: { ...action, label: "Ver mis pagos" },
      });
    case "renews_soon":
      return renderSystemEmail({
        ...base,
        subject: `Tu plan ${d.planName} se renueva el ${d.date}`,
        preheader: `Se cobrarán ${d.amount} a tu tarjeta.`,
        title: "Tu plan se renueva pronto",
        paragraphs: withCredit(
          [`El ${d.date} se renueva tu plan ${d.planName} y se cobrarán ${d.amount} a la tarjeta guardada.`, "Si quieres cambiar de plan o de tarjeta, o cancelar la renovación, hazlo antes de esa fecha."],
          `Ya está descontado: se usarán ${d.credit} de tu saldo de referidos.`,
        ),
        action,
      });
    case "pay_due":
      return renderSystemEmail({
        ...base,
        subject: `Toca pagar tu plan ${d.planName}`,
        preheader: `Vence el ${d.date}: ${d.amount}.`,
        title: "Toca pagar tu plan",
        paragraphs: withCredit(
          [`Tu plan ${d.planName} vence el ${d.date}. Para seguir con él, paga ${d.amount} desde Driony.`, "Si guardas una tarjeta, la próxima vez se renueva sola."],
          `Ya está descontado: se usarán ${d.credit} de tu saldo de referidos.`,
        ),
        action: { ...action, label: "Pagar ahora" },
      });
    case "charge_failed":
      return renderSystemEmail({
        ...base,
        subject: `No pudimos cobrar tu plan ${d.planName}`,
        preheader: d.reason ?? "Revisa tu tarjeta.",
        title: "No pudimos cobrar tu plan",
        paragraphs: [
          `Intentamos cobrar ${d.amount} por tu plan ${d.planName} y no se pudo.${d.reason ? ` ${asSentence(d.reason)}` : ""}`,
          d.retryDate
            ? `Sigues con tu plan hasta el ${d.date}. Volveremos a intentarlo el ${d.retryDate}; también puedes pagar ahora o cambiar de tarjeta.`
            : `Sigues con tu plan hasta el ${d.date}. Para no pasar a Gratis, paga antes de esa fecha desde Driony, con otra tarjeta o con pago único.`,
        ],
        action: { ...action, label: "Pagar ahora" },
      });
    case "grace_last_day":
      return renderSystemEmail({
        ...base,
        subject: `Hoy es el último día para pagar tu plan ${d.planName}`,
        preheader: `Si no, tu empresa pasa a Gratis el ${d.date}.`,
        title: "Último día para pagar",
        paragraphs: [`Tu plan ${d.planName} sigue sin pagar (${d.amount}). Si no se paga, el ${d.date} tu empresa pasa al plan Gratis.`, "No se borra nada: tus chats, contactos y agentes se quedan."],
        action: { ...action, label: "Pagar ahora" },
      });
    case "downgraded":
      return renderSystemEmail({
        ...base,
        subject: "Tu empresa pasó al plan Gratis",
        preheader: "No se borró nada.",
        title: "Pasaste al plan Gratis",
        paragraphs: [`Desde el ${d.date} tu empresa está en el plan Gratis: tu plan ${d.planName} terminó sin renovarse.`, "No se borró nada. Lo que superaba el plan Gratis se queda; solo se frena añadir más. Puedes volver a tu plan cuando quieras."],
        action: { ...action, label: "Volver a mi plan" },
      });
    case "trial_ending":
      return renderSystemEmail({
        ...base,
        subject: `Tu prueba de ${d.planName} termina el ${d.date}`,
        preheader: "Elige tu plan para seguir con todo.",
        title: "Tu prueba termina pronto",
        paragraphs: withCredit(
          [
            `Hasta el ${d.date} tienes todo ${d.planName} sin costo. Para seguir con él (${d.amount}), elige tu plan en Driony antes de esa fecha.`,
            "Si no eliges ninguno, sigues en Gratis sin perder nada: tus chats, contactos y agentes se quedan como están.",
          ],
          `Tienes ${d.credit} de saldo: se descuenta solo de tu primer pago.`,
        ),
        action: { ...action, label: "Elegir mi plan" },
      });
    case "referral_first_paid": {
      const who = d.referredName ?? "Una empresa que recomendaste";
      return renderSystemEmail({
        ...base,
        subject: `${who} ya paga su plan: ganaste ${d.amount} de saldo`,
        preheader: "Se descuenta solo de tu plan.",
        title: "Tu recomendación ya da saldo",
        paragraphs: [
          `${who} llegó a Driony con tu enlace y ya paga su plan. Ganaste ${d.amount} de saldo${d.monthlyReward ? `, y ganarás ${d.monthlyReward} por cada mes que siga pagando` : ""}.`,
          "El saldo se descuenta solo de tu próximo pago del plan: no tienes que hacer nada.",
        ],
        action: { ...action, label: "Ver mis referidos" },
      });
    }
    case "canceled":
      return renderSystemEmail({
        ...base,
        subject: `Cancelaste la renovación de tu plan ${d.planName}`,
        preheader: `Sigue activo hasta el ${d.date}.`,
        title: "Renovación cancelada",
        paragraphs: [`Tu plan ${d.planName} sigue activo hasta el ${d.date} y ese día pasa a Gratis. No se cobrará nada más.`, "Si cambias de idea, puedes reactivar la renovación antes de esa fecha."],
        action: { ...action, label: "Reactivar" },
      });
  }
}
