import type { Post } from "@/features/blog/frontmatter";
import type { Series } from "@/features/blog/posts";
import { parseVideo, type PostVideo } from "@/features/blog/video";

/**
 * Los tutoriales en video que se ven dentro del panel. Salen del blog: cada
 * entrada de tipo tutorial con video es un tutorial aquí, agrupado por su
 * serie. Publicar uno es lo mismo que publicarlo en el blog, sin tocar código.
 *
 * Este archivo no lee el disco: lo usan tanto el panel (en el navegador) como
 * la ruta que escribe el catálogo en el build.
 */

/** Dónde se publica el catálogo, escrito en el build con los tutoriales del blog. */
export const TUTORIALS_URL = "/blog/tutoriales.json";

export interface Tutorial {
  /** La entrada del blog: su guía paso a paso está en `/blog/<slug>`. */
  slug: string;
  title: string;
  description: string;
  episode: number | null;
  video: PostVideo;
  /** Segundos. */
  duration: number | null;
  cover: string | null;
}

export interface TutorialGroup {
  /** El nombre de la serie en el blog, como «Agentes de IA». */
  name: string;
  slug: string;
  tutorials: Tutorial[];
  /** Lo que duran todos sus videos, en segundos. */
  seconds: number;
}

const toTutorial = (p: Post, video: PostVideo): Tutorial => ({
  slug: p.slug,
  title: p.title,
  description: p.description,
  episode: p.episode,
  video,
  duration: p.duration,
  cover: p.cover,
});

/** Las series del blog, solo con los tutoriales que tienen video. Una serie sin ninguno no sale. */
export function tutorialCatalog(series: Series[]): TutorialGroup[] {
  return series.flatMap((s) => {
    const tutorials = s.posts.flatMap((p) => {
      const video = p.kind === "tutorial" ? parseVideo(p.video) : null;
      return video ? [toTutorial(p, video)] : [];
    });
    if (!tutorials.length) return [];
    return [
      {
        name: s.name ?? "Otros tutoriales",
        slug: s.slug,
        tutorials,
        seconds: tutorials.reduce((n, t) => n + (t.duration ?? 0), 0),
      },
    ];
  });
}

/**
 * La serie que se ofrece primero en cada pantalla del panel, por su nombre en
 * el blog. En las demás pantallas se abre la primera serie del catálogo.
 */
export const SCREEN_SERIES: { series: string; matches: (pathname: string) => boolean }[] = [
  { series: "Agentes de IA", matches: (p) => p === "/agentes" || p.startsWith("/agentes/") },
  { series: "La bandeja", matches: (p) => p === "/" },
];

export const seriesForPath = (pathname: string): string | null =>
  SCREEN_SERIES.find((s) => s.matches(pathname))?.series ?? null;

/** Un tutorial por su entrada del blog, con su serie. */
export function findTutorial(groups: TutorialGroup[], slug: string): { group: TutorialGroup; tutorial: Tutorial } | null {
  for (const group of groups) {
    const tutorial = group.tutorials.find((t) => t.slug === slug);
    if (tutorial) return { group, tutorial };
  }
  return null;
}
