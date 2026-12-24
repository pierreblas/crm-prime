import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LinksPage } from "@/features/marketing/LinksPage";
import { isSnowSeason } from "@/features/marketing/season";
import { currentOrgSlug } from "@/lib/org";

const title = "Driony | Enlaces";
const description = "Tu ejecutivo de ventas con IA, disponible las 24 horas del día. Prueba Driony gratis, escríbenos por WhatsApp o agenda un diagnóstico sin costo.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/links" },
  // Es la página de la biografía de Instagram: repite lo que ya está en el sitio, no compite en buscadores.
  robots: { index: false, follow: true },
  openGraph: {
    title: "Driony",
    description,
    type: "website",
    locale: "es_ES",
    images: [{ url: "/og-links.png", width: 1200, height: 630, alt: "Driony: tu ejecutivo de ventas con IA, disponible las 24 horas del día" }],
  },
};

/** La página de enlaces para la biografía de Instagram. Vive en el dominio raíz: desde una empresa no tiene sentido. */
export default async function LinksRoute() {
  if (await currentOrgSlug()) redirect("/login");
  return <LinksPage festive={isSnowSeason(new Date())} />;
}
