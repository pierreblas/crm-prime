/**
 * Los tutoriales en video del panel: el catálogo que sale del blog, la serie
 * que se ofrece en cada pantalla y, con las entradas reales de `content/blog`,
 * que los videos que nombra Primeros pasos y las series de cada pantalla
 * existan (si alguien renombra una entrada o una serie, esto avisa).
 *
 *   npm run test:tutorials --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { parsePost } from "../src/features/blog/frontmatter";
import { allPosts, tutorialSeries } from "../src/features/blog/posts";
import { STEPS } from "../src/features/onboarding/steps";
import { SCREEN_SERIES, findTutorial, seriesForPath, tutorialCatalog } from "../src/features/tutorials/catalog";

const post = (file: string, head: string) =>
  parsePost(file, `---\ntitle: ${file}\ndescription: Un tutorial de prueba.\ndate: 2026-11-27\n${head}\n---\n\nTexto.\n`);

test("el catálogo: por serie y episodio, solo lo que tiene video", () => {
  const posts = [
    post("b.md", "kind: tutorial\nseries: La bandeja\nepisode: 2\nvideo: https://youtu.be/HAnd5d4Cli0\nduration: 32"),
    post("a.md", "kind: tutorial\nseries: La bandeja\nepisode: 1\nvideo: https://www.youtube.com/watch?v=94R-O147HEo\nduration: 36\ncover: /blog/a/portada.webp"),
    post("c.md", "kind: tutorial\nseries: La bandeja\nepisode: 3"),
    post("d.md", "kind: tutorial\nseries: Sin videos\nepisode: 1"),
    post("e.md", "kind: articulo\nvideo: https://youtu.be/Rm3zwAzWjuE"),
  ];
  const catalog = tutorialCatalog(tutorialSeries(posts));
  assert.equal(catalog.length, 1, "una serie sin ningún video no sale");
  const [bandeja] = catalog;
  assert.equal(bandeja!.name, "La bandeja");
  assert.deepEqual(bandeja!.tutorials.map((t) => t.slug), ["a", "b"]);
  assert.equal(bandeja!.seconds, 68);
  assert.deepEqual(bandeja!.tutorials[0]!.video, { type: "youtube", id: "94R-O147HEo" });
  assert.equal(bandeja!.tutorials[0]!.cover, "/blog/a/portada.webp");
  assert.equal(findTutorial(catalog, "b")?.tutorial.episode, 2);
  assert.equal(findTutorial(catalog, "c"), null, "sin video no es un tutorial del panel");
});

test("la serie de cada pantalla", () => {
  assert.equal(seriesForPath("/agentes"), "Agentes de IA");
  assert.equal(seriesForPath("/"), "La bandeja");
  assert.equal(seriesForPath("/pipeline"), null);
  assert.equal(seriesForPath("/agenda"), null);
});

test("con el blog real: los videos de Primeros pasos y las series de cada pantalla existen", () => {
  const catalog = tutorialCatalog(tutorialSeries(allPosts().filter((p) => !p.draft)));
  for (const step of STEPS) {
    if (!step.video) continue;
    assert.ok(findTutorial(catalog, step.video), `Primeros pasos › ${step.key}: content/blog/${step.video}.md no existe o no tiene video`);
  }
  const names = catalog.map((g) => g.name);
  for (const s of SCREEN_SERIES) {
    assert.ok(names.includes(s.series), `la serie «${s.series}» no está en el blog con videos (hay: ${names.join(", ")})`);
  }
});
