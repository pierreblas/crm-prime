import { DRIONY_WHATSAPP } from "@/features/dashboard/diagnosis";

/**
 * La página de enlaces (/links): lo que se pone en la biografía de Instagram en lugar de un
 * Linktree (pedido del 2026-12-24). Aquí, las direcciones a las que lleva.
 */

/** El Instagram de Driony, con la dirección completa. Mientras esté vacío, su icono no sale. */
export const INSTAGRAM_URL = "https://www.instagram.com/holadriony/";

/** Lo que ya va escrito al abrir el WhatsApp de Driony desde la página de enlaces. */
export const WHATSAPP_HELLO = "Hola, quiero saber más de Driony.";

/** El WhatsApp de Driony con un mensaje ya escrito. */
export function whatsappLink(text: string, number: string = DRIONY_WHATSAPP): string {
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
}

/** El número como se lee: código de país y grupos de tres (+51 986 698 835). */
export function prettyWhatsapp(number: string = DRIONY_WHATSAPP): string {
  const digits = number.replace(/\D/g, "");
  return `+${digits.slice(0, 2)} ${digits.slice(2).replace(/(\d{3})(?=\d)/g, "$1 ")}`;
}
