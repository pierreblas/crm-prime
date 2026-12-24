"use client";

import Link from "next/link";
import { formatPlanPrice, type PlanDef } from "@crm/shared";
import { NavIcon } from "@/components/NavIcons";
import { BrandMark } from "@/components/BrandMark";

/** Las dos maneras de trabajar un número: también en el celular, o solo en Driony. */
export type WaMode = "coexistence" | "api";

interface Option {
  mode: WaMode;
  /** Como lo llaman Meta, los planes y la etiqueta del número ya conectado. */
  badge: string;
  title: string;
  lead: string;
  /** Si el número se sigue contestando desde el celular: la diferencia que decide. */
  phone: boolean;
  points: Array<{ ok: boolean; text: string }>;
  needs: string[];
  cta: string;
}

const OPTIONS: Option[] = [
  {
    mode: "coexistence",
    badge: "Coexistencia",
    title: "El número que ya uso en mi celular",
    lead: "Lo sigues usando en la app WhatsApp Business y, a la vez, lo atiendes desde Driony.",
    phone: true,
    points: [
      { ok: true, text: "Cada chat se ve en el celular y en Driony." },
      { ok: true, text: "Si contestas desde el celular, la IA se pausa unos minutos en ese chat." },
      { ok: true, text: "Driony trae tus contactos y el historial reciente." },
    ],
    needs: [
      "La app WhatsApp Business. Si usas el WhatsApp normal, pásalo antes a Business desde la app: no pierdes los chats.",
      "El celular a la mano: vas a escanear un código QR.",
    ],
    cta: "Conectar mi número actual",
  },
  {
    mode: "api",
    badge: "API",
    title: "Un número nuevo, solo para Driony",
    lead: "El número vive en Driony: lo atienden tu equipo y la IA, sin depender de un celular.",
    phone: false,
    points: [
      { ok: true, text: "Todo tu equipo contesta desde Driony, cada persona con su usuario." },
      { ok: false, text: "Ese número no se puede abrir en la app de WhatsApp." },
    ],
    needs: [
      "Un número que hoy no tenga WhatsApp. Si ya lo tiene, usa la otra opción.",
      "Poder recibir en él un SMS o una llamada: Meta manda un código.",
    ],
    cta: "Conectar un número nuevo",
  },
];

/**
 * Qué número se va a conectar. Antes era un solo botón y la diferencia entre
 * los dos modos vivía en un desplegable: la persona elegía dentro de la ventana
 * de Meta sin saber qué cambiaba. Aquí se elige primero, en palabras, y cada
 * tarjeta abre la ventana de Meta que le corresponde.
 *
 * Las dos tarjetas se leen fila a fila (dónde se contesta, qué cambia, qué hace
 * falta); debajo queda la salida para quien trae su propia app de Meta.
 */
export function WhatsAppOptions({
  ready,
  pending,
  locked,
  hub,
  onPick,
  onOwnApp,
  onClose,
}: {
  /** El conector se puede abrir (en una instalación propia, el SDK de Meta ya cargó). */
  ready: boolean;
  /** La opción que se está conectando ahora mismo. */
  pending: WaMode | null;
  /** Plan sin coexistencia: el plan actual y el más barato que la incluye. */
  locked: { current: string; needed: PlanDef | null } | null;
  /** SaaS: la otra vía es la app de Meta propia de la empresa. */
  hub: boolean;
  onPick: (mode: WaMode) => void;
  onOwnApp: () => void;
  /** Con números ya conectados, el selector se puede cerrar. */
  onClose?: () => void;
}) {
  const busy = pending !== null;
  return (
    <section className="wa-pick" aria-labelledby="wa-pick-title" data-wa-pick>
      <div className="wa-pick__head" data-tour="wa-connect">
        <div>
          <h5 id="wa-pick-title">¿Qué número vas a conectar?</h5>
          <p>Elige según dónde vas a contestar. Después se abre la ventana oficial de Meta.</p>
        </div>
        {onClose && (
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Cerrar" data-wa-pick-close>
            <NavIcon name="x" size={16} />
          </button>
        )}
      </div>

      <div className="wa-pick__grid">
        {OPTIONS.map((o) => {
          const isLocked = o.mode === "coexistence" && !!locked;
          const price = locked?.needed ? formatPlanPrice(locked.needed) : "";
          return (
            <article key={o.mode} className="wa-opt" data-wa-option={o.mode} data-locked={isLocked ? "" : undefined}>
              <div className="wa-opt__top">
                <ul className="wa-where" aria-label="Dónde se contesta">
                  <li className={o.phone ? "is-on" : "is-off"}>
                    <NavIcon name="smartphone" size={15} />
                    <span>Celular</span>
                    <NavIcon name={o.phone ? "check" : "x"} size={13} />
                    <span className="wa-sr">{o.phone ? "sí" : "no"}</span>
                  </li>
                  <li className="is-on">
                    <BrandMark size={14} fill="currentColor" />
                    <span>Driony</span>
                    <NavIcon name="check" size={13} />
                    <span className="wa-sr">sí</span>
                  </li>
                </ul>
                <span className="ch-badge">{o.badge}</span>
              </div>

              <h6>{o.title}</h6>
              <p className="wa-opt__lead">{o.lead}</p>

              <ul className="wa-opt__points">
                {o.points.map((p) => (
                  <li key={p.text} className={p.ok ? "is-ok" : "is-no"}>
                    <NavIcon name={p.ok ? "check" : "minus"} size={14} />
                    <span>{p.text}</span>
                  </li>
                ))}
              </ul>

              <div className="wa-opt__needs">
                <strong>Necesitas</strong>
                <ul>
                  {o.needs.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </div>

              <div className="wa-opt__foot">
                {isLocked ? (
                  <>
                    <p className="wa-opt__lock" data-wa-locked>
                      <NavIcon name="lock" size={14} />
                      <span>
                        No está en tu plan {locked!.current}.
                        {locked!.needed
                          ? ` Viene desde el plan ${locked!.needed.name}${price ? ` (${price})` : ""}.`
                          : ""}
                      </span>
                    </p>
                    <Link
                      href={locked!.needed ? `/settings?tab=plan&elegir=${locked!.needed.key}` : "/settings?tab=plan"}
                      className="btn btn-ghost"
                      data-wa-upgrade
                    >
                      {locked!.needed ? `Pasar a ${locked!.needed.name}` : "Ver planes"}
                    </Link>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => onPick(o.mode)}
                    disabled={!ready || busy}
                    data-wa-connect={o.mode}
                  >
                    <NavIcon name="whatsapp" size={16} />
                    {pending === o.mode ? "Conectando…" : ready ? o.cta : "Cargando…"}
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>

      <div className="wa-own" data-wa-option="own" data-tour="wa-manual">
        <span className="wa-own__icon" aria-hidden="true">
          <NavIcon name="key" size={16} />
        </span>
        <div className="wa-own__text">
          <strong>{hub ? "Con mi propia app de Meta" : "A mano, con un token de Meta"}</strong>
          <span>
            {hub
              ? "Para equipos técnicos que ya tienen una app de desarrollador y un token. El número trabaja solo desde Driony (API)."
              : "Si ya tienes el Phone number ID y un token. El número trabaja solo desde Driony (API)."}
          </span>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOwnApp} disabled={busy} data-wa-own>
          Añadir con token
        </button>
      </div>
    </section>
  );
}
