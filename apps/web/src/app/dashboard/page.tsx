import { redirect } from "next/navigation";
import { requireSection } from "@/lib/permissions.server";
import { auth } from "@/auth";
import { AppShell } from "@/components/AppShell";
import { currentOrgSlug } from "@/lib/org";
import { Dashboard } from "@/features/dashboard/Dashboard";

export default async function DashboardPage() {
  const session = await auth();
  if (!session) redirect("/login");
  const role = (session.user as { role?: string })?.role;
  await requireSection("dashboard");
  // El diagnóstico gratis es de Driony: solo en el SaaS y para quien decide, el administrador.
  const diagnosis =
    process.env.SAAS_BASE_DOMAIN && role === "ADMIN"
      ? { orgSlug: (session.user as { orgSlug?: string })?.orgSlug ?? (await currentOrgSlug()) }
      : undefined;

  return (
    <AppShell email={session.user?.email ?? ""} role={role} active="dashboard">
      <Dashboard diagnosis={diagnosis} />
    </AppShell>
  );
}
