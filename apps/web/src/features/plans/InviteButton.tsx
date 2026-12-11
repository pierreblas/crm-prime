"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { NavIcon } from "@/components/NavIcons";
import { fetchReferralState } from "@/lib/bff";
import { useT } from "@/i18n/I18nProvider";
import { InviteDialog } from "./InviteDialog";
import { REFERRALS_KEY } from "./referralQuery";

/**
 * «Invitar» en la cabecera: el programa de referidos a un clic desde cualquier
 * pantalla. Solo para administradores (como el plan y el cobro) y solo con el
 * programa encendido: apagado, o en un servidor sin cobro en línea, no hay
 * botón. En el celular la cabecera no tiene sitio y el mismo botón va en el
 * menú lateral.
 */
export function InviteButton({ role }: { role?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const admin = role === "ADMIN";
  // Está en todas las pantallas: con cinco minutos de margen no se pide en cada cambio de página.
  const { data } = useQuery({ queryKey: REFERRALS_KEY, queryFn: fetchReferralState, retry: false, enabled: admin, staleTime: 5 * 60_000 });
  if (!admin || !data?.enabled || !data.url) return null;
  return (
    <>
      <button
        type="button"
        className="btn btn-soft btn-sm invite-btn"
        aria-haspopup="dialog"
        title={t("nav.inviteHint")}
        onClick={() => {
          // En el celular el botón vive en el menú: se cierra al abrir la ventana.
          document.body.classList.remove("nav-open");
          setOpen(true);
        }}
        data-invite-open
      >
        <NavIcon name="userPlus" size={16} />
        <span className="invite-btn__text">{t("nav.invite")}</span>
      </button>
      {open && <InviteDialog state={data} onClose={() => setOpen(false)} />}
    </>
  );
}
