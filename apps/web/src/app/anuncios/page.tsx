import type { Metadata } from "next";
import { AdsPage } from "@/features/marketing/AdsPage";

const title = "Qué anuncio te trae ventas por WhatsApp | Driony";
const description =
  "Driony une cada venta que cierras por WhatsApp, Instagram o Messenger con el anuncio de Meta que la trajo, y le avisa a Meta quién compró. Viene en todos los planes.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/anuncios" },
  openGraph: {
    title,
    description,
    type: "website",
    locale: "es_ES",
    images: [{ url: "/og-anuncios.png", width: 1200, height: 630, alt: "Driony: tus anuncios traen chats, ¿cuáles traen ventas?" }],
  },
};

/** Página pública: qué anuncio de Meta trae ventas, no solo mensajes. */
export default function AnunciosPage() {
  return <AdsPage />;
}
