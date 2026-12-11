import { redirect } from "next/navigation";
import { BILLING_PERIOD_KEYS, PAID_PLAN_KEYS, setupDraftSchema, type BillingPeriodKey, type PaidPlanKey, type SetupDraft } from "@crm/shared";
import { currentOrgSlug } from "@/lib/org";
import { MetaPixel } from "@/features/marketing/MetaPixel";
import { ReferralRibbon } from "@/features/marketing/ReferralRibbon";
import { SignupForm } from "./SignupForm";
import { signupOptions } from "./actions";

export const metadata = { title: "Crea tu empresa" };

/**
 * Alta de empresa. Vive en el dominio principal a propósito: desde el
 * subdominio de una empresa no tiene sentido crear otra, así que se redirige a
 * su propio acceso.
 */
export default async function SignupPage({ searchParams }: { searchParams: Promise<{ setup?: string; plan?: string; periodo?: string }> }) {
  if (await currentOrgSlug()) redirect("/login");
  const params = await searchParams;
  // Un plan elegido en /precios (/signup?plan=pro&periodo=year): al terminar el alta se abre su pago.
  const buy =
    (PAID_PLAN_KEYS as readonly string[]).includes(params.plan ?? "") && (BILLING_PERIOD_KEYS as readonly string[]).includes(params.periodo ?? "month")
      ? { plan: params.plan as PaidPlanKey, period: (params.periodo ?? "month") as BillingPeriodKey }
      : null;
  // Lo armado en el simulador de la landing (/signup?setup=…), si viene bien formado.
  let setup: SetupDraft | null = null;
  const raw = params.setup;
  if (raw) {
    try {
      const parsed = setupDraftSchema.safeParse(JSON.parse(raw));
      if (parsed.success) setup = parsed.data;
    } catch {
      setup = null;
    }
  }

  // Con correo del sistema, el alta confirma el correo con un código.
  const { emailCode } = await signupOptions();

  return (
    <main style={{ display: "grid", placeItems: "center", minHeight: "100vh", padding: 24 }}>
      <div style={{ width: "100%", maxWidth: 400 }}>
        <p style={{ margin: "0 0 14px", fontWeight: 700, fontSize: 16, letterSpacing: "-0.01em" }}>
          Driony
        </p>
        <ReferralRibbon variant="note" />
        <SignupForm baseDomain={process.env.SAAS_BASE_DOMAIN ?? "localhost:3000"} setup={setup} emailCode={emailCode} buy={buy} />
        <MetaPixel />
      </div>
    </main>
  );
}
