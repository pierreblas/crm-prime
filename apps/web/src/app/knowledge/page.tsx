import { redirect } from "next/navigation";

/** «Conocimiento» vive desde el 2026-12-15 dentro de Agentes IA: los enlaces viejos siguen sirviendo. */
export default function KnowledgePage() {
  redirect("/agentes?ver=conocimiento");
}
