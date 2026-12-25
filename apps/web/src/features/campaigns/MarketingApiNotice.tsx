"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchMarketingApi, fetchMe } from "@/lib/bff";
import { toast } from "@/lib/toast";
import { NavIcon } from "@/components/NavIcons";
import {
  HIDE_DAYS,
  HIDE_KEY,
  accountName,
  deadlineText,
  hideUntil,
  managerUrl,
  marketingNotice,
  noticeTitle,
  readHidden,
} from "./marketingApi";

/**
 * Aviso a quien administra: a su cuenta de WhatsApp le falta aceptar las
 * condiciones de la API de mensajes de marketing de Meta. Sin eso sus
 * difusiones siguen saliendo por la vía de siempre, hasta que Meta la cierre
 * para el marketing. No se muestra si ya aceptó o si Meta no dijo nada.
 */
export function MarketingApiNotice() {
  const queryClient = useQueryClient();
  const { data: me } = useQuery({ queryKey: ["me"], queryFn: fetchMe });
  // Aceptar es cosa de quien administra la cuenta de Meta: a un vendedor no se le pide.
  const isAdmin = me?.role === "ADMIN";
  const { data: status } = useQuery({
    queryKey: ["marketing-api"],
    queryFn: () => fetchMarketingApi(),
    enabled: isAdmin,
    staleTime: 5 * 60_000,
    retry: false,
  });

  // Lo pospuesto vive en el navegador: se lee tras montar, para no enseñar el
  // aviso un instante a quien lo había apartado.
  const [hidden, setHidden] = useState<number | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try {
      setHidden(readHidden(window.localStorage.getItem(HIDE_KEY)));
    } catch {
      /* sin almacenamiento: el aviso se muestra siempre */
    }
    setReady(true);
  }, []);

  const check = useMutation({
    mutationFn: () => fetchMarketingApi(true),
    onSuccess: (fresh) => {
      queryClient.setQueryData(["marketing-api"], fresh);
      if (fresh.accounts.some((a) => a.status === "pending")) {
        toast.info("Meta todavía no lo registra. Si acabas de aceptar, espera un minuto y vuelve a comprobar.", { ms: 6000 });
      } else {
        toast.success("Listo: Meta confirma que aceptaste. Tus difusiones de marketing ya salen por la vía nueva.");
      }
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const notice = ready && isAdmin ? marketingNotice(status, new Date(), hidden) : null;
  if (!notice || !status) return null;

  const postpone = () => {
    const until = hideUntil(new Date());
    try {
      window.localStorage.setItem(HIDE_KEY, String(until));
    } catch {
      /* se oculta igual hasta recargar */
    }
    setHidden(until);
  };

  const date = deadlineText(status.deadline);
  // Con varias cuentas hay que decir cuál: cada una se acepta por separado.
  const several = status.accounts.length > 1;

  return (
    <section className={`mm-note${notice.urgent ? " is-urgent" : ""}`} aria-labelledby="mm-note-title" data-mm-notice data-mm-urgent={notice.urgent ? "1" : undefined}>
      <span className="mm-note__icon" aria-hidden="true">
        <NavIcon name={notice.urgent ? "alert" : "megaphone"} size={18} />
      </span>
      <div className="mm-note__main">
        <h2 className="mm-note__title" id="mm-note-title">
          {noticeTitle(notice)}
        </h2>
        <p className="mm-note__text">
          {notice.late ? (
            <>
              Desde el {date} Meta solo envía las plantillas de marketing por su API de mensajes de marketing, y tu cuenta aún no
              aceptó sus condiciones. Los mensajes normales y las plantillas de utilidad siguen saliendo.
            </>
          ) : (
            <>
              Desde el {date}, Meta solo enviará las plantillas de marketing por su API de mensajes de marketing. Cuesta lo
              mismo. Quien administra tu cuenta de Meta tiene que aceptar sus condiciones una vez; hasta entonces, tus
              difusiones salen como siempre.
            </>
          )}{" "}
          <Link href="/docs/difusiones" className="mm-note__more">
            Qué cambia
          </Link>
        </p>

        <ol className="mm-note__steps">
          <li>Abre el Administrador de WhatsApp de Meta con el botón de abajo.</li>
          <li>En su portada, busca el aviso de la «API de mensajes de marketing» y acepta las condiciones.</li>
          <li>Vuelve aquí y pulsa «Ya acepté, comprobar».</li>
        </ol>

        <div className="mm-note__actions">
          {notice.pending.map((a) => (
            <a key={a.wabaId} className="btn btn-soft btn-sm" href={managerUrl(a.wabaId)} target="_blank" rel="noopener noreferrer" data-mm-open={a.wabaId}>
              {several ? `Abrir la cuenta de ${accountName(a)}` : "Abrir el Administrador de WhatsApp"}
              <NavIcon name="arrow-right" size={14} />
              <span className="mm-note__sr">(se abre en otra pestaña)</span>
            </a>
          ))}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => check.mutate()} disabled={check.isPending} data-mm-check>
            {check.isPending ? "Comprobando…" : "Ya acepté, comprobar"}
          </button>
          {notice.canHide && (
            <button type="button" className="tpls-link mm-note__later" onClick={postpone} data-mm-hide>
              Recordármelo en {HIDE_DAYS} días
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
