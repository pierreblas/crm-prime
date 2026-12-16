import { redirect } from "next/navigation";
import { requireSection } from "@/lib/permissions.server";
import { auth } from "@/auth";
import { AppShell } from "@/components/AppShell";
import { NewTemplateScreen, type TemplateType } from "@/features/campaigns/TemplateScreens";

/**
 * Nueva plantilla de WhatsApp: primero se elige el tipo (`?tipo=normal|meta`).
 * La copia de otra (`?desde=<id>`) es de Meta.
 */
export default async function NuevaPlantillaPage({ searchParams }: { searchParams: Promise<{ desde?: string; tipo?: string }> }) {
  const session = await auth();
  if (!session) redirect("/login");
  const role = (session.user as { role?: string })?.role;
  await requireSection("automation");
  const { desde, tipo } = await searchParams;
  const type: TemplateType | null = tipo === "normal" || tipo === "meta" ? tipo : null;

  return (
    <AppShell email={session.user?.email ?? ""} role={role} active="templates">
      <div className="tpl-page tpl-page--wide">
        <NewTemplateScreen fromId={desde ?? null} type={type} />
      </div>
    </AppShell>
  );
}
