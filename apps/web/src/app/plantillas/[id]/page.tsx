import { redirect } from "next/navigation";
import { requireSection } from "@/lib/permissions.server";
import { auth } from "@/auth";
import { AppShell } from "@/components/AppShell";
import { TemplateScreen } from "@/features/campaigns/TemplateScreens";

/** Una plantilla de WhatsApp: su ficha si ya está en Meta, el editor si es un borrador. */
export default async function PlantillaPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) redirect("/login");
  const role = (session.user as { role?: string })?.role;
  await requireSection("automation");
  const { id } = await params;

  return (
    <AppShell email={session.user?.email ?? ""} role={role} active="templates">
      <div className="tpl-page tpl-page--wide">
        <TemplateScreen id={id} />
      </div>
    </AppShell>
  );
}
