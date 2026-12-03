import { redirect } from "next/navigation";
import { requireSection } from "@/lib/permissions.server";
import { auth } from "@/auth";
import { AppShell } from "@/components/AppShell";
import { EmailTemplatesPanel } from "@/features/email/EmailTemplatesPanel";

/** Plantillas de correo: las usan la bandeja (escribir por correo) y los flujos. */
export default async function PlantillasCorreoPage() {
  const session = await auth();
  if (!session) redirect("/login");
  const role = (session.user as { role?: string })?.role;
  await requireSection("automation");

  return (
    <AppShell email={session.user?.email ?? ""} role={role} active="emailTemplates">
      <div style={{ maxWidth: 980, margin: "0 auto", padding: 24 }}>
        <EmailTemplatesPanel />
      </div>
    </AppShell>
  );
}
