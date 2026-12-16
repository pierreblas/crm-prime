import { redirect } from "next/navigation";
import { requireAnySection } from "@/lib/permissions.server";
import { auth } from "@/auth";
import { AppShell } from "@/components/AppShell";
import { BotsManager } from "@/features/bots/BotsManager";
import { KnowledgeManager } from "@/features/knowledge/KnowledgeManager";

export default async function AgentesPage() {
  const session = await auth();
  if (!session) redirect("/login");
  const role = (session.user as { role?: string })?.role;
  // Entra quien configura los agentes y también quien solo puede ver lo que
  // saben (el vendedor, por defecto): a ese le sale solo el conocimiento.
  const sections = await requireAnySection(["automation", "knowledge"]);
  const onlyKnowledge = !!sections && !sections.automation;

  return (
    <AppShell email={session.user?.email ?? ""} role={role} active="bots">
      {onlyKnowledge ? <KnowledgeManager /> : <BotsManager />}
    </AppShell>
  );
}
