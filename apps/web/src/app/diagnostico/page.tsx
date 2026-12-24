import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DiagnosisPage } from "@/features/marketing/DiagnosisPage";
import { currentOrgSlug } from "@/lib/org";

const title = "Diagnóstico sin costo para tu equipo de ventas por WhatsApp | Driony";
const description =
  "Agenda una sesión de diagnóstico sin costo: revisamos contigo cómo atiende tu equipo por WhatsApp y te decimos qué puede atender un agente de IA y por dónde empezar.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/diagnostico" },
  openGraph: {
    title: "Agenda tu diagnóstico sin costo | Driony",
    description,
    type: "website",
    locale: "es_ES",
    images: [{ url: "/og-diagnostico.png", width: 1200, height: 630, alt: "Driony: agenda tu diagnóstico sin costo" }],
  },
};

/** La página para agendar el diagnóstico. Vive en el dominio raíz: desde una empresa no tiene sentido. */
export default async function DiagnosticoRoute() {
  if (await currentOrgSlug()) redirect("/login");
  return <DiagnosisPage />;
}
