"use client";

import { useEffect } from "react";
import { watchLive } from "./live";

/**
 * Las entradas suaves de la landing de anuncios, como en la portada: el
 * contenido se ve sin JS; al hidratar, lp-js añade la animación. Donde el
 * navegador hace los reveals en CSS (animation-timeline), aquí no se observa nada.
 */
export function AdReveal() {
  useEffect(() => {
    const root = document.getElementById("lp-root");
    if (!root) return;
    root.classList.add("lp-js");
    // Los bucles (el celular del hero) solo corren a la vista.
    const unwatch = watchLive(root);
    if (typeof CSS !== "undefined" && CSS.supports("animation-timeline: view()")) return unwatch;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add("is-in");
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: "0px 0px -10% 0px", threshold: 0.12 },
    );
    root.querySelectorAll(".lp-reveal").forEach((el) => io.observe(el));
    return () => {
      io.disconnect();
      unwatch();
    };
  }, []);
  return null;
}
