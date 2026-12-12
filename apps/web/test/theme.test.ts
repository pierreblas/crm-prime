/**
 * Claro / Oscuro / Automático: qué tema toca con cada elección, el guion que lo
 * pone antes de pintar, y que nadie vuelva a escribir un color suelto que en
 * uno de los dos no se lea. Y la paleta del panel (Petróleo o Ciruela), que se
 * elige aparte del tema y vale en los dos.
 *
 *   npm run test:theme --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { DEFAULT_PALETTE, DEFAULT_THEME, nextTheme, PALETTE_COOKIE, paletteFrom, PALETTES, serverTheme, THEME_COOKIE, THEME_SCRIPT, themeFrom } from "../src/lib/theme";

const SRC = path.join(__dirname, "..", "src");

test("sin elegir (o con algo raro en la cookie), oscuro: la cara de Driony", () => {
  assert.equal(DEFAULT_THEME, "dark");
  assert.equal(themeFrom(undefined), "dark");
  assert.equal(themeFrom("rosa"), "dark");
  assert.equal(themeFrom("light"), "light");
  assert.equal(themeFrom("auto"), "auto");
  assert.equal(serverTheme("light"), "light");
  assert.equal(serverTheme("dark"), "dark");
  assert.equal(serverTheme("auto"), "dark", "el servidor no conoce el del sistema: lo corrige el guion");
  // Desde oscuro, el primer toque se tiene que notar.
  assert.deepEqual([nextTheme("dark"), nextTheme("light"), nextTheme("auto")], ["light", "auto", "dark"]);
});

test("antes de pintar se pone el tema elegido, también en páginas estáticas y en automático", () => {
  const run = (cookie: string, systemLight: boolean, pref?: string) => {
    const dataset: Record<string, string> = { theme: "dark", ...(pref ? { themePref: pref } : {}) };
    vm.runInNewContext(THEME_SCRIPT, { document: { documentElement: { dataset }, cookie }, matchMedia: () => ({ matches: systemLight }) });
    return [dataset.theme, dataset.themePref];
  };
  assert.deepEqual(run(`locale=es; ${THEME_COOKIE}=light`, false), ["light", "light"]);
  assert.deepEqual(run(`${THEME_COOKIE}=dark; locale=es`, true), ["dark", "dark"]);
  assert.deepEqual(run(`${THEME_COOKIE}=auto`, true), ["light", "auto"]);
  assert.deepEqual(run(`${THEME_COOKIE}=auto`, false), ["dark", "auto"]);
  assert.deepEqual(run("", true), ["dark", "dark"], "sin elegir no sigue al sistema");
  assert.deepEqual(run(`otra_${THEME_COOKIE}=light`, true), ["dark", "dark"], "ni confunde otra cookie");
  assert.doesNotThrow(() => vm.runInNewContext(THEME_SCRIPT, {}), "si algo falta, la página sigue");
});

// ── Contraste de las fichas ────────────────────────────────────
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m) as [number, number];
  return (x + 0.05) / (y + 0.05);
};

test("en los dos temas, cada color de texto se lee a 4,5:1 sobre el fondo y sobre el panel", () => {
  const css = fs.readFileSync(path.join(SRC, "app/globals.css"), "utf8").replace(/\r\n/g, "\n");
  const block = (head: string) => css.slice(css.indexOf(head), css.indexOf("\n}\n", css.indexOf(head)));
  const dark = block(":root {");
  const light = block(':root[data-theme="light"] {');
  const token = (b: string, n: string): string => {
    const find = (s: string) => new RegExp(`--${n}: (#[0-9a-f]{6}|var\\(--[a-z-]+\\));`).exec(s)?.[1];
    const v = find(b) ?? find(dark) ?? assert.fail(`falta --${n}`);
    const ref = /^var\(--([a-z-]+)\)$/.exec(v)?.[1];
    return ref ? token(b, ref) : v;
  };
  for (const [name, b] of [["claro", light], ["oscuro", dark]] as const) {
    for (const n of ["text", "muted", "placeholder", "accent-text", "cyan", "positive", "warning", "danger"]) {
      for (const bg of ["panel", "bg"]) {
        const r = ratio(token(b, n), token(b, bg));
        assert.ok(r >= 4.5, `${name}: --${n} sobre --${bg}: ${r.toFixed(2)}`);
      }
    }
    assert.ok(ratio(token(b, "danger-ink"), token(b, "danger")) >= 4.5, `${name}: la tinta sobre rojo`);
  }
  for (const n of ["accent-edge", "field-border"]) assert.ok(ratio(token(light, n), token(light, "panel")) >= 2.8, `--${n}`);
  assert.ok(ratio(token(dark, "noir"), token(dark, "lemon")) > 10, "petróleo sobre lima");
  assert.ok(ratio("#ffffff", token(dark, "noir")) > 12, "blanco sobre petróleo");
});

test("la portada usa los mismos petróleo y lima que el panel, y no vuelve el estilo anterior", () => {
  const read = (f: string) => fs.readFileSync(path.join(SRC, f), "utf8");
  const files = ["app/globals.css", "features/marketing/landing.css", "features/onboarding/setup.css", "app/docs/docs.css"];
  for (const f of files) {
    const css = read(f);
    for (const old of ["#00e5ff", "#0a0b10", "#12141f", "--chamfer", "[ + ]", "text-transform: uppercase"]) assert.ok(!css.includes(old), `${f}: ${old}`);
  }
  assert.match(read("features/marketing/landing.css"), /--accent-ink: #0b3a45;/);
  assert.match(read("app/globals.css"), /--noir: #0b3a45;/);
});

test("nadie usa un color de la marca suelto en estilos: rompería uno de los dos temas", () => {
  const loose = /rgba?\(\s*(?:0\s*,\s*229\s*,\s*255|134\s*,\s*223\s*,\s*226|142\s*,\s*158\s*,\s*175|165\s*,\s*196\s*,\s*199|126\s*,\s*226\s*,\s*168|246\s*,\s*194\s*,\s*116)\s*,/;
  const bad: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(css|tsx?)$/.test(e.name)) fs.readFileSync(p, "utf8").split("\n").forEach((l, i) => !/^\s*--/.test(l) && loose.test(l) && bad.push(`${path.relative(SRC, p)}:${i + 1}`));
    }
  };
  walk(SRC);
  assert.deepEqual(bad, [], "usa rgb(var(--cyan-rgb) / 0.1) y compañía");
});

// ── La paleta del panel ────────────────────────────────────────
test("sin elegir (o con algo raro en la cookie), la paleta es Petróleo: la de la marca", () => {
  assert.deepEqual([...PALETTES], ["petroleo", "ciruela"]);
  assert.equal(DEFAULT_PALETTE, "petroleo");
  assert.equal(paletteFrom(undefined), "petroleo");
  assert.equal(paletteFrom("rosa"), "petroleo");
  assert.equal(paletteFrom("ciruela"), "ciruela");
  assert.notEqual(PALETTE_COOKIE, THEME_COOKIE);
});

test("antes de pintar también se pone la paleta elegida, sin tocar el tema", () => {
  const run = (cookie: string, palette?: string) => {
    const dataset: Record<string, string> = { theme: "dark", ...(palette ? { palette } : {}) };
    vm.runInNewContext(THEME_SCRIPT, { document: { documentElement: { dataset }, cookie }, matchMedia: () => ({ matches: false }) });
    return [dataset.palette, dataset.theme];
  };
  assert.deepEqual(run(`${PALETTE_COOKIE}=ciruela; ${THEME_COOKIE}=light`), ["ciruela", "light"]);
  assert.deepEqual(run(`${THEME_COOKIE}=dark; ${PALETTE_COOKIE}=petroleo`), ["petroleo", "dark"]);
  assert.deepEqual(run(""), ["petroleo", "dark"], "sin elegir, la de la marca");
  assert.deepEqual(run("", "ciruela"), ["ciruela", "dark"], "sin cookie vale la que puso el servidor");
  assert.deepEqual(run(`${PALETTE_COOKIE}=fucsia`), ["petroleo", "dark"], "un valor que no existe no pasa");
  assert.deepEqual(run(`otra_${PALETTE_COOKIE}=ciruela`), ["petroleo", "dark"], "ni confunde otra cookie");
});

test("la paleta Ciruela se lee igual de bien que Petróleo, en claro y en oscuro", () => {
  const css = fs.readFileSync(path.join(SRC, "app/globals.css"), "utf8").replace(/\r\n/g, "\n");
  const block = (head: string) => {
    const at = css.indexOf(head);
    assert.ok(at >= 0, `falta el bloque ${head}`);
    return css.slice(at, css.indexOf("\n}\n", at));
  };
  // Como los aplica el navegador: lo último que define una ficha es lo que vale.
  const base = block(":root {");
  const light = block(':root[data-theme="light"] {');
  const scope = ":not(:has(> body > .lp, > body > .docs))";
  const shared = block(`:root[data-palette="ciruela"]${scope} {`);
  const dark = [base, shared, block(`:root[data-palette="ciruela"]:not([data-theme="light"])${scope} {`)];
  const lit = [base, light, shared, block(`:root[data-palette="ciruela"][data-theme="light"]${scope} {`)];
  const token = (blocks: string[], n: string): string => {
    const re = new RegExp(`--${n}: (#[0-9a-f]{6}|var\\(--[a-z-]+\\));`);
    const v = [...blocks].reverse().map((b) => re.exec(b)?.[1]).find(Boolean) ?? assert.fail(`falta --${n}`);
    const ref = /^var\(--([a-z-]+)\)$/.exec(v)?.[1];
    return ref ? token(blocks, ref) : v;
  };
  for (const [name, b] of [["claro", lit], ["oscuro", dark]] as const) {
    for (const n of ["text", "muted", "placeholder", "accent-text", "cyan", "positive", "warning", "danger"]) {
      for (const bg of ["panel", "bg"]) {
        const r = ratio(token(b, n), token(b, bg));
        assert.ok(r >= 4.5, `ciruela ${name}: --${n} sobre --${bg}: ${r.toFixed(2)}`);
      }
    }
    assert.ok(ratio(token(b, "danger-ink"), token(b, "danger")) >= 4.5, `ciruela ${name}: la tinta sobre rojo`);
    // El botón principal: la tinta sobre el acento, como petróleo sobre lima.
    assert.ok(ratio(token(b, "accent-ink"), token(b, "accent")) >= 7, `ciruela ${name}: la tinta sobre el acento`);
  }
  for (const n of ["accent-edge", "field-border"]) assert.ok(ratio(token(lit, n), token(lit, "panel")) >= 2.8, `ciruela: --${n}`);
  // Nada del petróleo o la lima de la otra paleta se cuela en lo que se ve.
  for (const b of [dark, lit]) {
    for (const n of ["bg", "panel", "line", "text", "muted", "accent", "sidebar", "field", "bubble-out", "bubble-in", "noir", "lemon"]) {
      const v = token(b, n);
      assert.ok(!["#0b3a45", "#07303a", "#e2f80d", "#06272f", "#1c5462", "#edf4f3", "#cfdddb"].includes(v), `ciruela: --${n} sigue en ${v}`);
    }
  }
});
