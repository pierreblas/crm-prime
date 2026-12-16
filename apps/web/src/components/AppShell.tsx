import Link from "next/link";
import { cookies } from "next/headers";
import { auth, signOut } from "@/auth";
import { readSessionCookie, revokeRefreshToken } from "@/lib/session-token";
import { NavIcon } from "./NavIcons";
import { SideNav, type NavKey } from "./SideNav";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { PaletteSwitcher, ThemeButton } from "./ThemeSwitcher";
import { MobileMenuButton } from "./MobileMenuButton";
import { HelpMenu } from "./HelpMenu";
import { AlertsBell } from "./AlertsBell";
import { RealtimeProvider } from "./RealtimeProvider";
import { CallProvider } from "@/features/calls/CallProvider";
import { TourHost } from "@/features/onboarding/TourHost";
import { AiQuotaNotice, AiUsageMeter, AiUsageRing } from "@/features/plans/AiUsageMeter";
import { AdminCopilot } from "@/features/copilot/AdminCopilot";
import { BillingNotice } from "@/features/plans/BillingPanel";
import { InviteButton } from "@/features/plans/InviteButton";
import { NativeApp } from "@/features/mobile/NativeApp";
import { platformConsoleUrl } from "@/lib/org";
import { getTranslator } from "@/i18n/server";
import type { MessageKey } from "@/i18n/translate";

export type { NavKey };

// Cada pantalla toma su título del diccionario; la clave es la misma que su
// entrada en el menú.
const TITLE_KEYS: Record<NavKey, string> = {
  gettingStarted: "gettingStarted",
  dashboard: "dashboard",
  platform: "platform",
  inbox: "inbox",
  contacts: "contacts",
  pipeline: "pipeline",
  products: "products",
  agenda: "agenda",
  bots: "agents",
  flows: "flows",
  campaigns: "broadcasts",
  templates: "templates",
  emailTemplates: "emailTemplates",
  sellers: "sellers",
  knowledge: "knowledge",
  whatsapp: "whatsapp",
  sessions: "sessions",
  account: "account",
  settings: "settings",
};

export async function AppShell({
  email,
  role,
  active,
  children,
}: {
  email: string;
  role?: string;
  active: NavKey;
  children: React.ReactNode;
}) {
  const t = await getTranslator();
  const page = TITLE_KEYS[active];
  // La preferencia del menú se lee en el servidor: así se pinta ya plegado,
  // sin el salto de verlo ancho un instante.
  const collapsed = (await cookies()).get("sidebar-collapsed")?.value === "1";
  // Cuenta maestra del SaaS (admin.<dominio>); los usuarios de empresa, nunca.
  const session = await auth();
  const platformAdmin = (session?.user as { platformAdmin?: boolean } | undefined)?.platformAdmin === true;
  // El chat de soporte con el equipo de Driony: en la nube y para las empresas (la consola no).
  const supportChat = !!process.env.SAAS_BASE_DOMAIN && !platformAdmin;

  return (
    <RealtimeProvider>
    <CallProvider>
    <div className="app-shell" style={shell}>
      <SideNav
        role={role}
        active={active}
        initialCollapsed={collapsed}
        platformAdmin={platformAdmin}
        platformUrl={platformConsoleUrl() ?? "/platform"}
      />

      <div style={main}>
        <header className="topbar" style={topbar}>
          <MobileMenuButton />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="topbar-title" style={{ fontSize: 16, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {t(`pages.${page}.title` as MessageKey)}
            </div>
            <div className="topbar-subtitle" style={{ fontSize: 12.5, color: "var(--muted)" }}>
              {t(`pages.${page}.subtitle` as MessageKey)}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span className="topbar-invite">
              <InviteButton role={role} />
            </span>
            <AdminCopilot role={role} />
            <AiUsageMeter isAdmin={role === "ADMIN"} />
            <AlertsBell />
            <HelpMenu support={supportChat} />
            <span className="topbar-lang">
              <LanguageSwitcher />
            </span>
            <span className="topbar-lang">
              <PaletteSwitcher />
            </span>
            <span className="topbar-lang">
              <ThemeButton />
            </span>
            <Link
              href="/account"
              className="user-chip"
              style={{ ...userChip, color: "var(--text)" }}
              title={t("nav.myAccount")}
            >
              <AiUsageRing initial={(email[0] ?? "?").toUpperCase()} />
              <div className="user-chip__text" style={{ lineHeight: 1.2 }}>
                <div style={{ fontSize: 13 }}>{email}</div>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>{role}</div>
              </div>
            </Link>
            <form
              action={async () => {
                "use server";
                // Revoca también la sesión en el backend: si no, seguiría
                // activa (y listada en Sesiones) hasta que caducara.
                const current = await readSessionCookie(await cookies());
                await revokeRefreshToken(current?.token.refreshToken);
                await signOut({ redirectTo: "/login" });
              }}
            >
              <button type="submit" className="icon-btn" title={t("nav.logout")}>
                <NavIcon name="logout" />
              </button>
            </form>
          </div>
        </header>

        <AiQuotaNotice isAdmin={role === "ADMIN"} />
        {role === "ADMIN" && <BillingNotice />}
        <div className="app-content" style={content}>{children}</div>
        <TourHost />
        <NativeApp />
      </div>
    </div>
    </CallProvider>
    </RealtimeProvider>
  );
}

// El alto, en .app-shell (globals.css): 100dvh, la pantalla que se ve de verdad.
const shell: React.CSSProperties = {
  display: "flex",
  overflow: "hidden",
};

const main: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  display: "flex",
  flexDirection: "column",
};

const topbar: React.CSSProperties = {
  height: "var(--header-h)",
  flexShrink: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "0 20px",
  // Fondo, borde y cristal: en .topbar (globals.css).
};

const content: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: "auto",
};

const userChip: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 9,
  padding: "4px 6px",
  borderRadius: "var(--r-md)",
  transition: "background 0.12s ease",
};
