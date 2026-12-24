import type { ReactNode } from "react";
import Link from "next/link";
import { MARK_STAR, Wordmark } from "@/components/BrandMark";
import { getTranslator } from "@/i18n/server";
import "./auth-shell.css";

/**
 * El marco de las pantallas de acceso (entrar, buscar empresa, crear cuenta, recuperar la
 * contraseña): a la izquierda el formulario, con el logo arriba; a la derecha, un panel de marca en
 * petróleo con la conversación de la portada (un cliente pregunta de noche, el agente responde), la
 * estrella de la IA en grande y una frase. Así quien viene del sitio sabe que sigue en Driony
 * (24-12-2026: «mejoremos la estética del login y creación de cuenta»).
 *
 * El panel es de marca: va en petróleo y lima en los dos temas y en las dos paletas, y se esconde en
 * pantallas angostas, donde manda el formulario. Cada pantalla pone su formulario como `children`.
 *
 * - `side`: qué frase lleva el panel. `signup` añade lo que se obtiene al crear la cuenta.
 * - `trialDays`: los días de prueba de Pro, solo donde existen (el alta de empresa en SaaS).
 * - `tools`: lo de la esquina (tema e idioma).
 * - `home`: el logo enlaza a la portada del sitio.
 */
export async function AuthShell({
  side = "login",
  trialDays,
  tools,
  home = false,
  children,
}: {
  side?: "login" | "signup";
  trialDays?: number;
  tools?: ReactNode;
  home?: boolean;
  children: ReactNode;
}) {
  const t = await getTranslator();
  const perks =
    side === "signup"
      ? [...(trialDays ? [t("auth.sidePerkTrial", { days: trialDays })] : []), t("auth.sidePerkCard"), t("auth.sidePerkNumber")]
      : [];

  return (
    <main className="auth">
      <section className="auth__form">
        <header className="auth__top">
          {home ? (
            <Link href="/" className="auth__brand" aria-label="Driony">
              <Wordmark size={20} />
            </Link>
          ) : (
            <span className="auth__brand">
              <Wordmark size={20} />
            </span>
          )}
          {tools && <span className="auth__tools">{tools}</span>}
        </header>
        <div className="auth__body">
          <div className="auth__inner">{children}</div>
        </div>
      </section>

      <aside className="auth__side">
        <svg className="auth__star" viewBox="127.5 372.9 46.5 46.5" aria-hidden="true">
          <path d={MARK_STAR} fill="currentColor" />
        </svg>
        {/* La conversación de la portada: lo que llega de noche y lo que contesta el agente. */}
        <div className="auth__chat" aria-hidden="true">
          <img className="auth__art" src="/landing/iconos/robot.webp" alt="" width={360} height={360} decoding="async" />
          <p className="auth__bub auth__bub--ask">
            <time>{t("auth.sideWhen")}</time>
            {t("auth.sideAsk")}
          </p>
          <p className="auth__bub auth__bub--say">
            <svg viewBox="127.5 372.9 46.5 46.5" width="18" height="18">
              <path d={MARK_STAR} fill="currentColor" />
            </svg>
            <span>{t("auth.sideSay")}</span>
          </p>
          <p className="auth__done">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 6 9 17l-5-5" />
            </svg>
            {t("auth.sideDone")}
          </p>
        </div>
        <div className="auth__pitch">
          <p className="auth__claim">{side === "signup" ? t("auth.sideSignupTitle") : t("auth.sideLoginTitle")}</p>
          {perks.length > 0 && (
            <ul className="auth__perks">
              {perks.map((p) => (
                <li key={p}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M20 6 9 17l-5-5" />
                  </svg>
                  {p}
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </main>
  );
}
