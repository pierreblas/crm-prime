import { asSentence, type TrialEmailStage } from "@crm/shared";
import { renderSystemEmail, type RenderedEmail } from "../auth/system-email";

/**
 * Los correos del cobro, a los administradores de la empresa. Van en español:
 * Ajustes › Plan aún no está traducido y el correo del sistema no sabe el
 * idioma de cada persona. Aparte del servicio para poder verlos y probarlos.
 */
export const BILLING_NOTICE_KINDS = ["paid", "renews_soon", "pay_due", "charge_failed", "grace_last_day", "downgraded", "canceled", "trial_ending", "trial_last_day", "trial_ended", "referral_first_paid"] as const;
export type BillingNoticeKind = (typeof BILLING_NOTICE_KINDS)[number];

/**
 * Lo que la empresa hizo en su prueba, ya contado: con esto cada correo de la
 * prueba habla de su caso y no dice lo mismo a quien la usó a fondo que a quien
 * no llegó a conectar un canal. Lo arma `trialEmailFacts` con sus datos.
 */
export interface TrialEmailFacts {
  /** used: entraron chats · no_chats: canal conectado y ningún chat · no_channel: nada conectado. */
  stage: TrialEmailStage;
  /** Desde el alta: chats que entraron, los que atendió el agente, sus respuestas y oportunidades creadas. */
  chats: number;
  aiChats: number;
  aiReplies: number;
  deals: number;
  /** El plan de pago más barato en el que cabe lo que usó: «Inicial» y «USD 19 al mes». */
  fit: { key: string; name: string; price: string } | null;
  /** Lo que cambia al pasar a Gratis, en frases completas. */
  changes: string[];
  /** Ya gastó este mes más IA de la que trae Gratis: cuánto lleva, cuánto trae y cuándo vuelve el cupo. */
  aiOver: { used: string; free: string; until: string } | null;
  /** El correo del último día: ¿la prueba termina hoy o mañana? */
  when: "hoy" | "mañana";
}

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
  /** La prueba: lo que la empresa usó. Sin esto, los correos de la prueba salen con el texto general. */
  trial?: TrialEmailFacts;
  /** La prueba: el plan se puede pagar en línea (hay pasarela). */
  canPay?: boolean;
  /** La prueba: el panel de la empresa, para «Conectar mi WhatsApp» y «Abrir Driony». */
  orgUrl?: string;
  /** La prueba: la página para agendar la sesión de diagnóstico gratis. */
  helpUrl?: string;
  /** La prueba: a dónde escribir para contar qué faltó. */
  contactEmail?: string;
}

const num = (v: number) => v.toLocaleString("es");
const count = (v: number, one: string, many: string) => `${num(v)} ${v === 1 ? one : many}`;

/** «tu agente de IA atendió 132 chats y envió 418 respuestas, y se crearon 9 oportunidades». */
function trialResults(t: TrialEmailFacts): string {
  const deals = t.deals > 0 ? (t.deals === 1 ? "se creó 1 oportunidad" : `se crearon ${num(t.deals)} oportunidades`) : "";
  if (t.aiChats > 0) {
    const replies = t.aiReplies > 0 ? ` y envió ${count(t.aiReplies, "respuesta", "respuestas")}` : "";
    return `tu agente de IA atendió ${count(t.aiChats, "chat", "chats")}${replies}${deals ? `, y ${deals}` : ""}`;
  }
  return `${t.chats === 1 ? "entró 1 chat" : `entraron ${num(t.chats)} chats`} a tu bandeja${deals ? ` y ${deals}` : ""}`;
}

type TrialKind = "trial_ending" | "trial_last_day" | "trial_ended";

/**
 * La prueba de quien no llegó a usarla: en vez de pedirle que pague, se le
 * ayuda a ponerla en marcha (conectar su WhatsApp o agendar la sesión gratis).
 */
function trialIdleEmail(kind: TrialKind, d: BillingNoticeData, t: TrialEmailFacts, base: { locale: "es"; context: string; reason: string }): RenderedEmail {
  const noChannel = t.stage === "no_channel";
  const home = d.orgUrl ?? d.url;
  const connect = { url: d.orgUrl ? `${d.orgUrl}/settings?tab=channels` : d.url, label: "Conectar mi WhatsApp" };
  const open = { url: home, label: "Abrir Driony" };
  const help = d.helpUrl
    ? {
        title: "¿Lo vemos contigo?",
        text: "Agenda una sesión de diagnóstico gratis: revisamos tu caso contigo y te guiamos para dejarlo andando.",
        action: { url: d.helpUrl, label: "Agendar sesión gratis" },
      }
    : undefined;
  const pending = noChannel
    ? "tu agente de IA aún no ha podido atender a nadie: falta conectar tu WhatsApp"
    : "ya conectaste tu canal, pero todavía no entró ningún chat a Driony";
  const coexistence = "puedes conectarlo sin dejar de usar WhatsApp Business en tu celular. Esa forma de conectar no está en el plan Gratis.";
  const tryIt = "Escríbele a tu número desde otro celular: el chat aparece en tu bandeja y tu agente puede atenderlo.";

  if (kind === "trial_ended") {
    return renderSystemEmail({
      ...base,
      subject: `Tu prueba de ${d.planName} terminó`,
      preheader: "Tu cuenta sigue abierta en Gratis.",
      title: "Tu prueba terminó",
      paragraphs: [
        `Tu prueba de ${d.planName} terminó el ${d.date} sin que tu agente de IA llegara a atender un chat. Tu cuenta sigue abierta en el plan Gratis: no se borró nada.`,
        d.helpUrl
          ? "Si quieres retomarlo, agenda una sesión de diagnóstico gratis: revisamos tu caso contigo y vemos qué puede atender un agente de IA en tu negocio."
          : "Puedes retomarlo cuando quieras desde tu panel.",
      ],
      action: d.helpUrl ? { url: d.helpUrl, label: "Agendar sesión gratis" } : open,
      note: "Es el último correo sobre tu prueba.",
    });
  }
  if (kind === "trial_last_day") {
    return renderSystemEmail({
      ...base,
      subject: noChannel ? `Último día de tu prueba de ${d.planName}: tu WhatsApp aún no está conectado` : `Último día de tu prueba de ${d.planName}`,
      preheader: noChannel ? "Conéctalo antes de que termine." : "Todavía puedes ver a tu agente atender un chat.",
      title: `Tu prueba termina ${t.when}`,
      paragraphs: [
        noChannel
          ? `Tu prueba de ${d.planName} termina ${t.when}, ${d.date}, y ${pending}.`
          : `Tu prueba de ${d.planName} termina ${t.when}, ${d.date}: ${pending}.`,
        noChannel ? `Si lo haces antes de que termine, ${coexistence}` : tryIt,
        "Después tu cuenta sigue abierta en Gratis: no se borra nada.",
      ],
      action: noChannel ? connect : open,
      callout: help,
    });
  }
  return renderSystemEmail({
    ...base,
    subject: noChannel ? `Tu prueba de ${d.planName} termina el ${d.date} y tu WhatsApp aún no está conectado` : `Tu prueba de ${d.planName} termina el ${d.date}`,
    preheader: noChannel ? "Conéctalo en unos minutos o lo vemos contigo." : "Todavía puedes ver a tu agente atender un chat.",
    title: noChannel ? "Todavía no conectas tu WhatsApp" : "Tu prueba termina pronto",
    paragraphs: [
      noChannel
        ? `Tu prueba de ${d.planName} termina el ${d.date} y ${pending}.`
        : `Tu prueba de ${d.planName} termina el ${d.date}: ${pending}.`,
      noChannel ? `Durante la prueba ${coexistence}` : tryIt,
      "Si no eliges ningún plan, sigues en Gratis sin perder nada.",
    ],
    action: noChannel ? connect : open,
    callout: help,
  });
}

export function billingEmail(kind: BillingNoticeKind, d: BillingNoticeData): RenderedEmail {
  const reason = `Te llega este correo porque eres administrador de ${d.orgName} en Driony.`;
  const action = { url: d.url, label: "Ir a mi plan" };
  const base = { locale: "es" as const, context: d.orgName, reason };
  // Con saldo de referidos, una frase más; sin saldo, los correos quedan como siempre.
  const withCredit = (paragraphs: Array<string | string[]>, line: string) => (d.credit ? [...paragraphs, line] : paragraphs);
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
    // Tres días antes: lo que consiguió en la prueba y el plan que le calza.
    case "trial_ending": {
      const t = d.trial;
      if (t && t.stage !== "used") return trialIdleEmail(kind, d, t, base);
      const cheaper = t?.fit && t.fit.name !== d.planName ? t.fit : null;
      return renderSystemEmail({
        ...base,
        subject: `Tu prueba de ${d.planName} termina el ${d.date}`,
        preheader: t?.aiChats ? `Tu agente atendió ${count(t.aiChats, "chat", "chats")}. Elige tu plan para seguir.` : "Elige tu plan para seguir con todo.",
        title: "Tu prueba termina pronto",
        paragraphs: withCredit(
          [
            ...(t ? [`Desde que abriste tu cuenta, ${trialResults(t)}.`] : []),
            cheaper
              ? `Hasta el ${d.date} tienes todo ${d.planName} sin costo. Para seguir después, elige tu plan en Driony: por lo que usaste te alcanza con ${cheaper.name} (${cheaper.price}); seguir con ${d.planName} cuesta ${d.amount}.`
              : `Hasta el ${d.date} tienes todo ${d.planName} sin costo. Para seguir con él (${d.amount}), elige tu plan en Driony antes de esa fecha.`,
            ...(d.canPay ? ["Si lo eliges ahora no pierdes los días de prueba que te quedan: el periodo pagado empieza cuando termina la prueba."] : []),
            "Si no eliges ninguno, sigues en Gratis sin perder nada: tus chats, contactos y agentes se quedan como están.",
          ],
          `Tienes ${d.credit} de saldo: se descuenta solo de tu primer pago.`,
        ),
        action: { ...action, label: "Elegir mi plan" },
      });
    }
    // El último día: qué cambia mañana, con sus datos.
    case "trial_last_day": {
      const t = d.trial;
      if (t && t.stage !== "used") return trialIdleEmail(kind, d, t, base);
      const ends = t ? `${t.when}, ${d.date}` : `el ${d.date}`;
      return renderSystemEmail({
        ...base,
        subject: `Último día de tu prueba de ${d.planName}`,
        preheader: t ? `Termina ${t.when}. Elige tu plan para seguir igual.` : "Elige tu plan para seguir igual.",
        title: t ? `Tu prueba termina ${t.when}` : "Último día de tu prueba",
        paragraphs: withCredit(
          [
            `Tu prueba de ${d.planName} termina ${ends}. Después tu cuenta pasa al plan Gratis.`,
            ...(t?.changes.length ? ["Esto cambia en Gratis:", t.changes] : []),
            "No se borra nada: tus chats, contactos y agentes se quedan.",
            t?.fit
              ? `Para seguir como hasta ahora, elige tu plan: por lo que usaste te alcanza con ${t.fit.name} (${t.fit.price}).`
              : `Para seguir con ${d.planName} (${d.amount}), elige tu plan en Driony.`,
            ...(d.canPay ? ["Si lo eliges antes de que termine no pierdes nada: el periodo pagado empieza cuando acaba la prueba."] : []),
          ],
          `Tienes ${d.credit} de saldo: se descuenta solo de tu primer pago.`,
        ),
        action: { ...action, label: "Elegir mi plan" },
        ...(t?.aiOver
          ? {
              callout: {
                title: "Tu agente se quedará sin cupo de IA",
                text: `Este mes ya usó ${t.aiOver.used} de tokens de IA y Gratis incluye ${t.aiOver.free} al mes. Al terminar la prueba, termina los chats que ya atiende y los nuevos pasan a tu equipo hasta el ${t.aiOver.until}, salvo que elijas un plan.`,
              },
            }
          : {}),
      });
    }
    // Tres días después: sigue en Gratis, cómo volver y dónde contar qué faltó.
    case "trial_ended": {
      const t = d.trial;
      if (t && t.stage !== "used") return trialIdleEmail(kind, d, t, base);
      return renderSystemEmail({
        ...base,
        subject: `Tu prueba de ${d.planName} terminó: tu cuenta sigue en Gratis`,
        preheader: "No se borró nada. Puedes volver cuando quieras.",
        title: "Tu prueba terminó",
        paragraphs: withCredit(
          [
            `Tu prueba de ${d.planName} terminó el ${d.date} y tu cuenta está en el plan Gratis. No se borró nada: tus chats, contactos y agentes siguen ahí.`,
            ...(t ? [`Desde que abriste tu cuenta, ${trialResults(t)}.`] : []),
            t?.fit
              ? `Puedes volver cuando quieras: por lo que usaste te alcanza con el plan ${t.fit.name} (${t.fit.price}).`
              : `Puedes volver a ${d.planName} cuando quieras (${d.amount}).`,
            ...(d.contactEmail ? [`¿Algo no te convenció? Cuéntanos qué te faltó en ${d.contactEmail}: lo leemos todo.`] : []),
          ],
          `Tienes ${d.credit} de saldo: se descuenta solo de tu primer pago.`,
        ),
        action: { ...action, label: "Elegir mi plan" },
        ...(d.helpUrl
          ? {
              callout: {
                title: "¿Prefieres verlo con alguien?",
                text: "Agenda una sesión de diagnóstico gratis: revisamos tu caso contigo y vemos qué más puede atender tu agente.",
                action: { url: d.helpUrl, label: "Agendar sesión gratis" },
              },
            }
          : {}),
        note: "Es el último correo sobre tu prueba.",
      });
    }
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
