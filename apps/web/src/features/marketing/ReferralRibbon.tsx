"use client";

import { useEffect, useState } from "react";
import { formatCents } from "@crm/shared";

/**
 * La franja de quien llega con el enlace de un cliente: «Te recomienda
 * Ferretería Lima: USD 5 menos en tu primer pago». Pregunta al cargar (la
 * cookie la lee el servidor), así las páginas públicas siguen siendo estáticas;
 * sin enlace, o con el programa apagado, no pinta nada. El importe es el que
 * el operador tiene puesto hoy: llega con el nombre.
 *
 * `bar`: la banda de arriba de las páginas públicas. `note`: una línea dentro
 * del registro.
 */
export function ReferralRibbon({ variant = "bar" }: { variant?: "bar" | "note" }) {
  const [offer, setOffer] = useState<{ name: string; amount: string } | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/referral", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ name?: unknown; welcomeCents?: unknown; currency?: unknown }>) : null))
      .then((d) => {
        if (!alive || !d || typeof d.name !== "string" || !d.name) return;
        if (typeof d.welcomeCents !== "number" || d.welcomeCents <= 0 || typeof d.currency !== "string") return;
        setOffer({ name: d.name, amount: formatCents(d.welcomeCents, d.currency) });
      })
      .catch(() => {
        /* sin franja: la página no depende de ella */
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!offer) return null;
  const { name, amount } = offer;
  if (variant === "note") {
    return (
      <p role="status" data-referral-ribbon="note" style={{ margin: "0 0 14px", padding: "10px 12px", border: "1px solid var(--border)", borderRadius: 10, fontSize: 14, lineHeight: 1.45 }}>
        Te recomienda <strong>{name}</strong>: {amount} menos en tu primer pago.
      </p>
    );
  }
  return (
    <p className="lp-ref" role="status" data-referral-ribbon="bar">
      Te recomienda <strong>{name}</strong> <span aria-hidden="true">·</span> <span className="lp-ref__gift">{amount} menos en tu primer pago</span>
    </p>
  );
}
