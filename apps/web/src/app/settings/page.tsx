import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { AppShell } from "@/components/AppShell";
import { SettingsManager } from "@/features/settings/SettingsManager";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const session = await auth();
  if (!session) redirect("/login");
  const role = (session.user as { role?: string })?.role;
  // Ajustes es configuración del sistema: solo administradores.
  if (role !== "ADMIN") redirect("/");
  // «Métodos de pago» vive desde el 2026-12-23 en Agentes IA › Cómo te pagan: los enlaces viejos siguen sirviendo.
  if ((await searchParams).tab === "payments") redirect("/agentes?ver=pagos");

  return (
    <AppShell email={session.user?.email ?? ""} role={role} active="settings">
      <SettingsManager hub={!!process.env.SAAS_BASE_DOMAIN} />
    </AppShell>
  );
}
