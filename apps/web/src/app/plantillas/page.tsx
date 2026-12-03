import { redirect } from "next/navigation";
import { requireSection } from "@/lib/permissions.server";
import { auth } from "@/auth";
import { AppShell } from "@/components/AppShell";
import { TemplatesPanel } from "@/features/campaigns/TemplatesPanel";

/** Plantillas de WhatsApp: las usan las difusiones, la bandeja, la agenda, los flujos y los seguimientos. */
export default async function PlantillasPage() {
  const session = await auth();
  if (!session) redirect("/login");
  const role = (session.user as { role?: string })?.role;
  await requireSection("automation");

  return (
    <AppShell email={session.user?.email ?? ""} role={role} active="templates">
      <div style={{ maxWidth: 980, margin: "0 auto", padding: 24 }}>
        <TemplatesPanel />
      </div>
    </AppShell>
  );
}
