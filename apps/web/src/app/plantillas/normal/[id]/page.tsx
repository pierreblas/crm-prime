import { redirect } from "next/navigation";
import { requireSection } from "@/lib/permissions.server";
import { auth } from "@/auth";
import { AppShell } from "@/components/AppShell";
import { QuickReplyScreen } from "@/features/campaigns/TemplateScreens";

/** Un mensaje normal (una respuesta rápida), en su propia pantalla. */
export default async function MensajeNormalPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) redirect("/login");
  const role = (session.user as { role?: string })?.role;
  await requireSection("automation");
  const { id } = await params;

  return (
    <AppShell email={session.user?.email ?? ""} role={role} active="templates">
      <div className="tpl-page tpl-page--wide">
        <QuickReplyScreen id={id} />
      </div>
    </AppShell>
  );
}
