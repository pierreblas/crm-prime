"use client";

import { Wordmark } from "@/components/BrandMark";
import { useState } from "react";
import Link from "next/link";
import { NavIcon, type IconName } from "./NavIcons";
import { useT } from "@/i18n/I18nProvider";
import type { MessageKey } from "@/i18n/translate";
import { OnboardingNavCard } from "@/features/onboarding/OnboardingNavCard";
import { TrialNavChip } from "@/features/plans/TrialNavChip";
import { InviteButton } from "@/features/plans/InviteButton";
import { useRealtimeCtx } from "./RealtimeProvider";
import { useQuery } from "@tanstack/react-query";
import type { PermissionSection } from "@crm/shared";
import { fetchMe } from "@/lib/bff";
import { PaletteSwitcher, ThemeSwitcher } from "./ThemeSwitcher";

/**
 * Qué sección de los permisos manda sobre cada entrada del menú (las demás,
 * siempre). Con varias, basta una: Agentes IA también lo ve quien solo puede
 * ver lo que saben los agentes.
 */
const SECTION_OF: Record<string, PermissionSection | PermissionSection[] | undefined> = {
  dashboard: "dashboard",
  pipeline: "pipeline",
  products: "products",
  bots: ["automation", "knowledge"],
  flows: "automation",
  campaigns: "automation",
  templates: "automation",
  emailTemplates: "automation",
};

export type NavKey =
  | "gettingStarted"
  | "dashboard"
  | "platform"
  | "inbox"
  | "contacts"
  | "pipeline"
  | "products"
  | "agenda"
  | "bots"
  | "flows"
  | "campaigns"
  | "templates"
  | "emailTemplates"
  | "sellers"
  | "knowledge"
  | "whatsapp"
  | "sessions"
  | "account"
  | "settings";

type Item = {
  key: NavKey;
  href: string;
  labelKey: MessageKey;
  icon: IconName;
  adminOnly?: boolean;
  /** Solo el operador del SaaS (no confundir con ADMIN de una empresa). */
  platformOnly?: boolean;
  /** Entradas que cuelgan de esta, siempre a la vista con el menú desplegado. */
  children?: Item[];
};
type Group = { labelKey: MessageKey; items: Item[] };

const NAV: Group[] = [
  {
    labelKey: "nav.groupSales",
    items: [
      { key: "dashboard", href: "/dashboard", labelKey: "nav.dashboard", icon: "chart" },
      { key: "inbox", href: "/", labelKey: "nav.inbox", icon: "inbox" },
      { key: "contacts", href: "/contacts", labelKey: "nav.contacts", icon: "user" },
      { key: "pipeline", href: "/pipeline", labelKey: "nav.pipeline", icon: "pipeline" },
      { key: "products", href: "/products", labelKey: "nav.products", icon: "tag" },
      { key: "agenda", href: "/agenda", labelKey: "nav.agenda", icon: "calendar" },
    ],
  },
  {
    labelKey: "nav.groupAutomation",
    items: [
      { key: "bots", href: "/agentes", labelKey: "nav.agents", icon: "bot" },
      { key: "flows", href: "/flows", labelKey: "nav.flows", icon: "flow" },
      { key: "campaigns", href: "/difusiones", labelKey: "nav.broadcasts", icon: "megaphone" },
      {
        key: "templates",
        href: "/plantillas",
        labelKey: "nav.templates",
        icon: "template",
        children: [
          { key: "templates", href: "/plantillas", labelKey: "nav.templatesWhatsapp", icon: "whatsapp" },
          { key: "emailTemplates", href: "/plantillas/correo", labelKey: "nav.templatesEmail", icon: "mail" },
        ],
      },
    ],
  },
  {
    labelKey: "nav.groupTeam",
    items: [
      {
        key: "sellers",
        href: "/sellers",
        labelKey: "nav.sellers",
        icon: "user",
        adminOnly: true,
      },
    ],
  },
  {
    labelKey: "nav.groupResources",
    items: [
      { key: "whatsapp", href: "/whatsapp", labelKey: "nav.whatsapp", icon: "whatsapp" },
    ],
  },
  {
    labelKey: "nav.groupSystem",
    items: [
      {
        key: "settings",
        href: "/settings",
        labelKey: "nav.settings",
        icon: "settings",
        adminOnly: true,
      },
    ],
  },
  {
    labelKey: "nav.groupPlatform",
    items: [
      {
        key: "platform",
        href: "/platform",
        labelKey: "nav.platform",
        icon: "globe",
        platformOnly: true,
      },
    ],
  },
];

const COOKIE = "sidebar-collapsed";

/**
 * Menú lateral plegable. El estado se guarda en una cookie (no en
 * localStorage) para que el servidor ya lo sepa al pintar: así no se ve el
 * menú ancho un instante antes de plegarse.
 */
export function SideNav({
  role,
  active,
  initialCollapsed,
  platformAdmin = false,
  platformUrl = "/platform",
}: {
  role?: string;
  active: NavKey;
  initialCollapsed: boolean;
  platformAdmin?: boolean;
  /** En SaaS, la consola vive en admin.<dominio>. */
  platformUrl?: string;
}) {
  const { data: me } = useQuery({ queryKey: ["me"], queryFn: fetchMe, staleTime: 60_000, enabled: role !== "ADMIN" });
  const sections = me?.permissions?.sections;
  const t = useT();
  const { unread } = useRealtimeCtx();
  const [collapsed, setCollapsed] = useState(initialCollapsed);

  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    // Un año: es una preferencia, no un dato de sesión.
    document.cookie = `${COOKIE}=${next ? "1" : "0"}; path=/; max-age=31536000; samesite=lax`;
  }

  return (
    <aside className="side-nav" data-collapsed={collapsed} style={{ ...sidebar, width: collapsed ? 64 : "var(--sidebar-w)" }}>
      <div style={{ ...brand, justifyContent: collapsed ? "center" : "space-between" }}>
        {!collapsed && (
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <Wordmark size={17} />
          </div>
        )}
        <button
          onClick={toggle}
          className="icon-btn"
          style={toggleBtn}
          title={collapsed ? t("nav.expand") : t("nav.collapse")}
          aria-label={collapsed ? t("nav.expand") : t("nav.collapse")}
          aria-expanded={!collapsed}
        >
          <span
            style={{
              display: "flex",
              transform: collapsed ? "rotate(180deg)" : undefined,
            }}
          >
            <NavIcon name="arrow-left" size={16} />
          </span>
        </button>
      </div>

      <nav style={{ padding: collapsed ? "8px 8px" : "4px 10px", overflowY: "auto", flex: 1 }}>
        {role === "ADMIN" && (
          <>
            <OnboardingNavCard collapsed={collapsed} active={active === "gettingStarted"} />
            <TrialNavChip collapsed={collapsed} />
          </>
        )}
        {NAV.map((group) => {
          const allowed = (it: Item) =>
            (!it.adminOnly || role === "ADMIN") &&
            (!it.platformOnly || platformAdmin) &&
            (role === "ADMIN" || !sections || !SECTION_OF[it.key] || [SECTION_OF[it.key]!].flat().some((s) => sections[s]));
          const items = group.items.filter(allowed);
          if (items.length === 0) return null;
          return (
            <div key={group.labelKey}>
              {collapsed ? (
                <div style={groupSeparator} />
              ) : (
                <div className="nav-group">{t(group.labelKey)}</div>
              )}
              {items.map((it) => {
                const children = (it.children ?? []).filter(allowed);
                // Con hijos y el menú desplegado, se marca el hijo; plegado, el padre.
                const own = children.length ? collapsed && children.some((c) => c.key === active) : active === it.key;
                return (
                  <div key={it.key}>
                    <Link
                      href={it.platformOnly ? platformUrl : it.href}
                      className={`nav-item${own ? " active" : ""}${children.length && !collapsed ? " nav-item--parent" : ""}`}
                      data-tour={`nav-${it.key}`}
                      style={collapsed ? collapsedItem : undefined}
                      title={collapsed ? t(it.labelKey) : undefined}
                      onClick={() => document.body.classList.remove("nav-open")}
                    >
                      <NavIcon name={it.icon} />
                      {!collapsed && t(it.labelKey)}
                      {it.key === "inbox" && unread > 0 && (
                        <span className={`nav-badge${collapsed ? " nav-badge--dot" : ""}`} aria-label={`${unread}`}>
                          {collapsed ? "" : unread > 99 ? "99+" : unread}
                        </span>
                      )}
                    </Link>
                    {!collapsed && children.length > 0 && (
                      <div className="nav-sub" role="group" aria-label={t(it.labelKey)}>
                        {children.map((c) => (
                          <Link
                            key={c.href}
                            href={c.href}
                            className={`nav-item nav-item--sub${active === c.key ? " active" : ""}`}
                            data-tour={`nav-${c.key}-sub`}
                            aria-current={active === c.key ? "page" : undefined}
                            onClick={() => document.body.classList.remove("nav-open")}
                          >
                            <NavIcon name={c.icon} />
                            {t(c.labelKey)}
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </nav>
      {/* En el celular la cabecera no tiene sitio para «Invitar» ni para el tema: van aquí. */}
      <div className="side-nav__invite">
        <InviteButton role={role} />
      </div>
      <div className="side-nav__theme">
        <ThemeSwitcher />
        <PaletteSwitcher />
      </div>
    </aside>
  );
}

const sidebar: React.CSSProperties = {
  flexShrink: 0,
  background: "var(--sidebar)",
  borderRight: "1px solid var(--border)",
  display: "flex",
  flexDirection: "column",
  transition: "width 0.16s ease",
};

const brand: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  height: "var(--header-h)",
  padding: "0 12px",
  borderBottom: "1px solid var(--border)",
};

const toggleBtn: React.CSSProperties = {
  width: 30,
  height: 30,
  flexShrink: 0,
  display: "grid",
  placeItems: "center",
};

const collapsedItem: React.CSSProperties = {
  justifyContent: "center",
  padding: "10px 0",
};

const groupSeparator: React.CSSProperties = {
  height: 1,
  background: "var(--border)",
  margin: "8px 6px",
};
