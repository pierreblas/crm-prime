import { redirect } from "next/navigation";
import { requireSection } from "@/lib/permissions.server";
import { auth } from "@/auth";
import { AppShell } from "@/components/AppShell";
import { TemplatesPanel } from "@/features/campaigns/TemplatesPanel";

/**
 * Plantillas de WhatsApp: las de Meta (difusiones, agenda, flujos, seguimientos
 * y la bandeja fuera de las 24 horas) y los mensajes normales (`?tipo=normal`).
 */
export default async function PlantillasPage({ searchParams }: { searchParams: Promise<{ tipo?: string }> }) {
  const session = await auth();
  if (!session) redirect("/login");
  const role = (session.user as { role?: string })?.role;
  await requireSection("automation");
  const { tipo } = await searchParams;

  return (
    <AppShell email={session.user?.email ?? ""} role={role} active="templates">
      <div className="tpl-page">
        <TemplatesPanel type={tipo === "normal" ? "normal" : "meta"} />
      </div>
    </AppShell>
  );
}
