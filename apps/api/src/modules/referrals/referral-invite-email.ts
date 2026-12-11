import { renderSystemEmail, type RenderedEmail, type SystemEmailLocale as Locale } from "../auth/system-email";

// El correo de «Invitar»: una empresa le recomienda Driony a alguien que
// conoce. Aparte del servicio para verlo y probarlo sin base ni Nest.
//
// Lo manda Driony a una dirección que escribió un cliente, así que el texto es
// fijo: lo único que viene de fuera es el nombre de la empresa, que va en una
// línea y recortado. Dice de qué empresa viene, pero no el correo de quien
// invita: el de un usuario añadido a mano nadie lo ha confirmado, y Driony no
// puede dar por bueno «soporte@unbanco.com escribió tu dirección».

export interface ReferralInviteEmailData {
  orgName: string;
  /** El enlace de la empresa. */
  url: string;
  /** La bienvenida de hoy, ya con su moneda («USD 5»). */
  welcome: string;
}

/** El nombre de la empresa para un asunto: una línea, sin espacios de sobra y como mucho 80 caracteres. */
function oneLine(name: string): string {
  return name.replace(/\s+/g, " ").trim().slice(0, 80).trim();
}

export function referralInviteEmail(locale: Locale, d: ReferralInviteEmailData): RenderedEmail {
  const org = oneLine(d.orgName);
  if (locale === "en") {
    return renderSystemEmail({
      locale,
      subject: `${org} recommends Driony`,
      preheader: `With their link you get ${d.welcome} off your first payment.`,
      title: `${org} recommends Driony`,
      paragraphs: [
        "Hi,",
        `${org} uses Driony, a WhatsApp CRM with AI agents, and thinks it could work for your business too.`,
        `If you create your account from this link, you get ${d.welcome} off your first payment.`,
      ],
      action: { url: d.url, label: "See Driony" },
      note: "This invitation is sent only once. If you're not interested, you don't have to do anything.",
      reason: `You're getting this email because someone at ${org} entered your address to recommend Driony to you.`,
    });
  }
  return renderSystemEmail({
    locale,
    subject: `${org} te recomienda Driony`,
    preheader: `Con su enlace pagas ${d.welcome} menos en tu primer pago.`,
    title: `${org} te recomienda Driony`,
    paragraphs: [
      "Hola:",
      `${org} usa Driony, un CRM de WhatsApp con agentes de IA, y cree que a tu negocio también le puede servir.`,
      `Si creas tu cuenta desde este enlace, pagas ${d.welcome} menos en tu primer pago.`,
    ],
    action: { url: d.url, label: "Conocer Driony" },
    note: "Esta invitación se manda una sola vez. Si no te interesa, no tienes que hacer nada.",
    reason: `Te llega este correo porque alguien de ${org} escribió tu dirección para recomendarte Driony.`,
  });
}
