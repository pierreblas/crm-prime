import { allPosts, tutorialSeries } from "@/features/blog/posts";
import { tutorialCatalog } from "@/features/tutorials/catalog";

// Se escribe en el build, con los tutoriales publicados en ese momento.
export const dynamic = "force-static";

/** Los tutoriales en video del blog, por serie: los lee la ventana de tutoriales del panel. */
export function GET() {
  const posts = allPosts().filter((p) => !p.draft);
  return Response.json(tutorialCatalog(tutorialSeries(posts)));
}
