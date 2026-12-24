/**
 * Los bucles de las páginas públicas (el celular del hero, la cinta, las mini escenas, el diagrama)
 * solo corren mientras se ven: cada pieza lleva `data-live` y aquí se le pone `is-live` cuando entra
 * en pantalla. El CSS pausa lo demás (`.lp-js [data-live]:not(.is-live)`), así una página larga no
 * anima lo que nadie mira. Devuelve cómo dejar de observar.
 */
export function watchLive(root: HTMLElement): () => void {
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) e.target.classList.toggle("is-live", e.isIntersecting);
    },
    { rootMargin: "120px 0px" },
  );
  root.querySelectorAll("[data-live]").forEach((el) => io.observe(el));
  return () => io.disconnect();
}
