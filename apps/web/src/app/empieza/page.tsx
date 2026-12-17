import type { Metadata } from "next";
import { TRIAL_DAYS } from "@crm/shared";
import { redirect } from "next/navigation";
import { AdLanding } from "@/features/marketing/AdLanding";
import { currentOrgSlug } from "@/lib/org";

export const metadata: Metadata = {
  title: "Driony — Tu WhatsApp atendido por IA",
  description:
    `Un agente de IA en tu propio número de WhatsApp: responde con tu catálogo, manda fotos, anota cada pedido y hace el seguimiento. ${TRIAL_DAYS} días de Pro gratis, sin tarjeta, o te lo dejamos funcionando.`,
  // Es la página de los anuncios: no compite con la portada en los buscadores.
  robots: { index: false, follow: true },
};

/** La landing de los anuncios de Meta. Vive en el dominio raíz: desde una empresa no tiene sentido. */
export default async function EmpiezaPage() {
  if (await currentOrgSlug()) redirect("/login");
  return <AdLanding />;
}
