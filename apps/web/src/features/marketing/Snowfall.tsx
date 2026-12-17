"use client";

import { useEffect, useRef } from "react";
import { flakeCount, settle, type Pile } from "./snow";

/**
 * Nieve de Navidad sobre los fondos de la portada.
 *
 * - Cae POR DETRÁS del texto, los botones y las tarjetas (ver «Nieve» en landing.css): no tapa nada.
 *   Al pasar detrás de un texto, además, se atenúa.
 * - Tres distancias: puntos lejanos, copos medios y cristales cercanos que giran. Al bajar por la
 *   página, los cercanos se mueven más que los lejanos. El cursor los aparta.
 * - Toma el color del fondo que tiene debajo: blanca sobre petróleo, aguamarina sobre lo claro.
 * - Parte se posa: en los botones marcados con `data-snow` y al pie de `data-snow-drift`.
 * - Con «reducir movimiento» no cae nada: solo queda la nieve posada.
 */

type Flake = {
  x: number; y: number;
  /** Distancia: 0 lejos, 1 cerca. */
  z: number;
  size: number; vy: number; push: number;
  sway: number; freq: number; phase: number;
  turn: number; spin: number; tumble: number;
  kind: number; alpha: number; lands: boolean;
  /** 1 = a plena luz; baja detrás de un texto. */
  glow: number;
};
type Tone = "dark" | "light";
type Band = { top: number; bottom: number; tone: Tone };
type Box = { left: number; right: number; top: number; bottom: number };
type Ledge = Pile & {
  el: HTMLElement; canvas: HTMLCanvasElement; drift: boolean;
  /** En coordenadas de la página (raíz). */
  x: number; y: number; w: number; step: number;
  /** Lo que baja el borde en cada columna por las esquinas redondeadas. */
  edge: Float32Array;
  /** Para que las ondas no se repitan de un borde a otro. */
  seed: number;
  dirty: boolean;
};

const CRYSTALS = 3;
const DOT = CRYSTALS;
const SIMPLE = 1;
const SPRITE = 44;
const CAP_ROOM = 16;
const DRIFT_ROOM = 64;
const DRIFT_MELT = 72;
/** Margen por fuera de la ventana donde los copos dan la vuelta. */
const EDGE = 34;
const INK: Record<Tone, { crystal: string; dot: string }> = {
  dark: { crystal: "#ffffff", dot: "255 255 255" },
  light: { crystal: "#3f9aa3", dot: "84 170 178" },
};

/** Los textos que van directo sobre el fondo, sin tarjeta que los separe de la nieve. */
const TEXTS = "h1, h2, .lp-hero__kicker, .lp-hh__sub, .lp-hero__proofs, .lp-lede, .lp-path__step > *, .lp-step > *, .lp-links dt, .lp-links dd, .lp-faq details, .lp-plans__note";

const rand = (a: number, b: number) => a + Math.random() * (b - a);

/** Un cristal de seis brazos; cada variante cambia las ramas. */
function drawCrystal(g: CanvasRenderingContext2D, r: number, variant: number) {
  g.beginPath();
  for (let a = 0; a < 6; a++) {
    const t = (Math.PI / 3) * a;
    const at = (d: number, off = 0, len = 0): [number, number] => [Math.cos(t) * d + Math.cos(t + off) * len, Math.sin(t) * d + Math.sin(t + off) * len];
    g.moveTo(0, 0);
    g.lineTo(...at(r));
    const twigs = variant === 0 ? [[0.42, 0.3], [0.68, 0.22]] : variant === 1 ? [[0.55, 0.38]] : [[0.32, 0.18], [0.54, 0.28], [0.77, 0.16]];
    for (const [d, len] of twigs as [number, number][]) {
      for (const side of [-1, 1]) {
        g.moveTo(...at(r * d));
        g.lineTo(...at(r * d, side * 1.02, r * len));
      }
    }
  }
  g.stroke();
}

function makeSprites(tone: Tone, dpr: number): HTMLCanvasElement[] {
  const make = (draw: (g: CanvasRenderingContext2D) => void) => {
    const c = document.createElement("canvas");
    c.width = c.height = Math.ceil(SPRITE * dpr);
    const g = c.getContext("2d");
    if (g) {
      g.scale(dpr, dpr);
      g.translate(SPRITE / 2, SPRITE / 2);
      draw(g);
    }
    return c;
  };
  const out: HTMLCanvasElement[] = [];
  for (let v = 0; v < CRYSTALS; v++) {
    out.push(
      make((g) => {
        g.strokeStyle = INK[tone].crystal;
        g.lineCap = "round";
        g.lineJoin = "round";
        g.lineWidth = 2.5;
        drawCrystal(g, SPRITE / 2 - 2.5, v);
      }),
    );
  }
  out.push(
    make((g) => {
      const r = SPRITE / 2;
      const grad = g.createRadialGradient(0, 0, 0, 0, 0, r);
      grad.addColorStop(0, `rgb(${INK[tone].dot} / 1)`);
      grad.addColorStop(0.45, `rgb(${INK[tone].dot} / 0.85)`);
      grad.addColorStop(1, `rgb(${INK[tone].dot} / 0)`);
      g.fillStyle = grad;
      g.fillRect(-r, -r, SPRITE, SPRITE);
    }),
  );
  return out;
}

function makeFlake(w: number, h: number, fromTop: boolean): Flake {
  const roll = Math.random();
  // 46 % lejos, 26 % a media distancia y 28 % cristales.
  const z = roll < 0.46 ? rand(0.05, 0.3) : roll < 0.72 ? rand(0.35, 0.6) : rand(0.6, 1);
  const crystal = z >= 0.6;
  const size = crystal ? 10 + (z - 0.6) * 30 : 3 + z * 8;
  return {
    x: rand(-40, w + 40),
    y: fromTop ? rand(-EDGE, -size) : rand(-20, h),
    z,
    size,
    vy: 16 + z * 52 + rand(0, 12),
    push: 0,
    sway: rand(4, 10) + z * 12,
    freq: rand(0.35, 0.95),
    phase: rand(0, Math.PI * 2),
    turn: rand(0, Math.PI * 2),
    spin: rand(-0.7, 0.7),
    tumble: rand(0.3, 1.1),
    // Los chicos llevan el cristal más simple: con muchas ramas se verían como una mancha.
    kind: !crystal ? DOT : size < 14 ? SIMPLE : Math.floor(rand(0, CRYSTALS)),
    alpha: crystal ? rand(0.5, 0.92) : 0.3 + z * 0.75,
    lands: z > 0.3 && Math.random() < 0.6,
    glow: 1,
  };
}

/** Posición en la página sin contar animaciones de entrada (offsetTop las ignora). */
function pagePos(el: HTMLElement, root: HTMLElement): { x: number; y: number } {
  let x = 0;
  let y = 0;
  let n: HTMLElement | null = el;
  while (n && n !== root) {
    x += n.offsetLeft;
    y += n.offsetTop;
    n = n.offsetParent as HTMLElement | null;
  }
  return { x, y };
}

function makeLedge(el: HTMLElement, drift: boolean, layer: HTMLElement): Ledge {
  const w = el.offsetWidth;
  const step = drift ? Math.max(6, w / 220) : 3;
  const cols = Math.max(8, Math.round(w / step) + 1);
  const h = new Float32Array(cols);
  const max = new Float32Array(cols);
  const edge = new Float32Array(cols);
  const r = drift ? 0 : Math.min(el.offsetHeight / 2, parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0);
  const a = rand(0, 6);
  for (let i = 0; i < cols; i++) {
    const x = (i / (cols - 1)) * w;
    if (drift) {
      // Lomas suaves: más nieve hacia los lados que al centro.
      const u = x / w;
      const hills = Math.sin(u * 5.2 + a) * 0.6 + Math.sin(u * 11.3 + a * 2) * 0.3 + Math.sin(u * 23 + a) * 0.08;
      max[i] = (24 + hills * 17 + Math.abs(u - 0.5) * 30) * (w < 768 ? 0.62 : 1);
    } else {
      const d = Math.max(0, r - Math.min(x, w - x));
      edge[i] = r - Math.sqrt(Math.max(0, r * r - d * d));
      // Donde la esquina ya cae mucho, la nieve resbala.
      const hold = Math.max(0, 1 - edge[i]! / (r * 0.42 || 1));
      max[i] = (8 + Math.sin(x * 0.045 + a) * 1.7 + Math.sin(x * 0.13 + a) * 0.9) * Math.sqrt(hold);
    }
    h[i] = max[i]! * (drift ? 0.66 : 0.4);
  }
  const canvas = document.createElement("canvas");
  canvas.className = "lp-snow__pile";
  layer.appendChild(canvas);
  return { el, canvas, drift, x: 0, y: 0, w, step: w / (cols - 1), h, max, edge, seed: a, dirty: true };
}

function drawLedge(l: Ledge, dpr: number) {
  const g = l.canvas.getContext("2d");
  if (!g) return;
  const room = l.drift ? DRIFT_ROOM : CAP_ROOM;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, l.canvas.width, l.canvas.height);
  const n = l.h.length;
  const top = (i: number) => room + l.edge[i]! - l.h[i]!;
  g.beginPath();
  g.moveTo(0, top(0));
  for (let i = 1; i < n; i++) {
    const x0 = (i - 1) * l.step;
    g.quadraticCurveTo(x0, top(i - 1), x0 + l.step / 2, (top(i - 1) + top(i)) / 2);
  }
  g.lineTo(l.w, top(n - 1));
  if (l.drift) {
    g.lineTo(l.w, room + DRIFT_MELT);
    g.lineTo(0, room + DRIFT_MELT);
    g.closePath();
    const style = getComputedStyle(l.canvas);
    const grad = g.createLinearGradient(0, room - 40, 0, room + DRIFT_MELT);
    grad.addColorStop(0, style.getPropertyValue("--snow-a"));
    grad.addColorStop(0.36, style.getPropertyValue("--snow-b"));
    grad.addColorStop(1, style.getPropertyValue("--snow-c"));
    g.fillStyle = grad;
    g.fill();
  } else {
    // Cuelga un par de píxeles por delante del borde, con ondas: parece apoyada, no pegada.
    for (let i = n - 1; i >= 0; i--) {
      const lip = Math.min(1, l.max[i]! / 6) * (2.1 + Math.sin(i * 0.19 + l.seed) * 1.1 + Math.sin(i * 0.47 + l.seed * 2) * 0.8);
      g.lineTo(i * l.step, room + l.edge[i]! + lip);
    }
    g.closePath();
    g.fillStyle = "#ffffff";
    g.shadowColor = "rgb(7 48 58 / 0.28)";
    g.shadowBlur = 3 * dpr;
    g.shadowOffsetY = 1.5 * dpr;
    g.fill();
    g.shadowColor = "transparent";
  }
  l.dirty = false;
}

export default function Snowfall() {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const layer = ref.current;
    const root = layer?.closest<HTMLElement>(".lp");
    const sky = layer?.querySelector<HTMLCanvasElement>(".lp-snow__sky");
    const g = sky?.getContext("2d");
    if (!layer || !root || !sky || !g) return;

    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    const fine = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    const html = document.documentElement;
    let dpr = 1;
    let W = 0;
    let H = 0;
    let sprites: Record<Tone, HTMLCanvasElement[]> | null = null;
    let bands: Band[] = [];
    let texts: Box[] = [];
    let ledges: Ledge[] = [];
    let flakes: Flake[] = [];
    let raf = 0;
    let last = 0;
    let clock = rand(0, 60);
    let scroll = window.scrollY;
    let rootTop = 0;
    let slow = 0;
    const mouse = { x: -999, y: -999, vx: 0 };

    const measure = () => {
      const nextDpr = Math.min(2, window.devicePixelRatio || 1);
      if (nextDpr !== dpr || !sprites) {
        dpr = nextDpr;
        sprites = { dark: makeSprites("dark", dpr), light: makeSprites("light", dpr) };
      }
      W = html.clientWidth;
      H = window.innerHeight;
      if (sky.width !== Math.round(W * dpr) || sky.height !== Math.round(H * dpr)) {
        sky.width = Math.round(W * dpr);
        sky.height = Math.round(H * dpr);
      }
      rootTop = root.getBoundingClientRect().top + window.scrollY;
      const light = html.dataset.theme === "light";
      bands = [...root.querySelectorAll<HTMLElement>("main > section")].map((s) => {
        const top = rootTop + pagePos(s, root).y;
        return { top, bottom: top + s.offsetHeight, tone: light && !s.classList.contains("lp-petrol") ? "light" : "dark" };
      });
      texts = [...root.querySelectorAll<HTMLElement>(TEXTS)].map((el) => {
        const { x, y } = pagePos(el, root);
        return { left: x - 8, right: x + el.offsetWidth + 8, top: rootTop + y - 8, bottom: rootTop + y + el.offsetHeight + 8 };
      });

      const wanted = [...root.querySelectorAll<HTMLElement>("[data-snow], [data-snow-drift]")];
      ledges = ledges.filter((l) => {
        const keep = wanted.includes(l.el) && l.el.offsetWidth === l.w;
        if (!keep) l.canvas.remove();
        return keep;
      });
      for (const el of wanted) {
        if (!el.offsetWidth) continue;
        let l = ledges.find((k) => k.el === el);
        if (!l) {
          l = makeLedge(el, el.hasAttribute("data-snow-drift"), layer);
          ledges.push(l);
        }
        const p = pagePos(el, root);
        const room = l.drift ? DRIFT_ROOM : CAP_ROOM;
        const tall = room + (l.drift ? DRIFT_MELT : el.offsetHeight / 2);
        l.x = p.x;
        l.y = p.y + (l.drift ? el.offsetHeight : 0);
        l.canvas.width = Math.round(l.w * dpr);
        l.canvas.height = Math.round(tall * dpr);
        l.canvas.style.cssText = `left:${l.x}px;top:${l.y - room}px;width:${l.w}px;height:${tall}px`;
        l.canvas.dataset.kind = l.drift ? "drift" : "cap";
        drawLedge(l, dpr);
      }

      const want = calm.matches ? 0 : flakeCount(W, H);
      while (flakes.length < want) flakes.push(makeFlake(W, H, false));
      flakes.length = want;
      // De lejos a cerca: los cristales grandes quedan delante.
      flakes.sort((a, b) => a.z - b.z);
    };

    /** ¿Se posó entre la altura de antes y la de ahora? Solo se miran los bordes que están a la vista. */
    const landed = (f: Flake, before: number): boolean => {
      for (const l of ledges) {
        const ly = l.y + rootTop - scroll;
        if (ly < -20 || ly > H + 40) continue;
        const col = Math.round((f.x - l.x) / l.step);
        if (col < 0 || col >= l.h.length || l.max[col]! <= 0) continue;
        const surface = ly + l.edge[col]! - l.h[col]!;
        if (before <= surface && f.y >= surface) {
          settle(l, col, f.size * (l.drift ? 0.16 : 0.1));
          l.dirty = true;
          return true;
        }
      }
      return false;
    };

    const toneAt = (y: number): Tone => {
      const page = y + scroll;
      for (const b of bands) if (page >= b.top && page < b.bottom) return b.tone;
      return "dark";
    };

    const behindText = (x: number, y: number): boolean => {
      const page = y + scroll;
      for (const t of texts) if (page > t.top && page < t.bottom && x > t.left && x < t.right) return true;
      return false;
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const gap = now - last;
      last = now;
      // Al volver a la pestaña (o en el primer cuadro) no se salta: se sigue donde estaba.
      if (gap > 400) return;
      const dt = Math.min(0.05, gap / 1000);
      // Equipo lento: si los cuadros tardan de seguido, se queda con la mitad de los copos.
      slow = gap > 30 ? slow + 1 : Math.max(0, slow - 1);
      if (slow > 90 && flakes.length > 30) {
        flakes = flakes.filter((_, i) => i % 2 === 0);
        slow = 0;
      }
      clock += dt;
      const moved = window.scrollY - scroll;
      scroll = window.scrollY;
      const wind = Math.sin(clock * 0.13) * 15 + Math.sin(clock * 0.37 + 1.7) * 8;
      mouse.vx *= Math.exp(-5 * dt);

      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, sky.width, sky.height);
      for (let i = 0; i < flakes.length; i++) {
        let f = flakes[i]!;
        const before = f.y;
        f.y += f.vy * dt;
        f.x += (wind * (0.35 + f.z) + Math.cos(clock * f.freq + f.phase) * f.sway + f.push) * dt;
        f.push *= Math.exp(-1.8 * dt);
        f.turn += f.spin * dt;
        if (fine) {
          const dx = f.x - mouse.x;
          const dy = f.y - mouse.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < 19_600) f.push += ((dx < 0 ? -1 : 1) * 90 + mouse.vx * 0.5) * (1 - Math.sqrt(d2) / 140) * f.z * dt * 6;
        }
        if (f.lands && landed(f, before)) {
          f = flakes[i] = { ...makeFlake(W, H, true), z: f.z, size: f.size, kind: f.kind, alpha: f.alpha, vy: f.vy };
          continue;
        }
        // Al desplazar la página, lo cercano se mueve más que lo lejano.
        f.y -= moved * (0.15 + f.z * 0.6);
        // Quien sale por un lado entra por el otro, repartido: un salto de scroll no los amontona.
        if (f.y > H + EDGE || f.y < -EDGE) {
          const span = H + EDGE * 2;
          f.y = ((((f.y + EDGE) % span) + span) % span) - EDGE;
          f.x = rand(-40, W + 40);
        }
        if (f.x > W + 45) f.x = -44;
        else if (f.x < -45) f.x = W + 44;

        const sprite = sprites![toneAt(f.y)][f.kind]!;
        const s = f.size * dpr;
        // Se atenúa poco a poco, no de golpe.
        f.glow += ((behindText(f.x, f.y) ? 0.3 : 1) - f.glow) * Math.min(1, dt * 5);
        g.globalAlpha = f.alpha * f.glow;
        if (f.kind === DOT) {
          g.setTransform(1, 0, 0, 1, f.x * dpr, f.y * dpr);
        } else {
          // Gira y se ladea, como una hoja que cae.
          const tilt = 0.45 + 0.55 * Math.abs(Math.cos(clock * f.tumble + f.phase));
          const c = Math.cos(f.turn);
          const sn = Math.sin(f.turn);
          g.setTransform(c * tilt, sn * tilt, -sn, c, f.x * dpr, f.y * dpr);
        }
        g.drawImage(sprite, -s / 2, -s / 2, s, s);
      }
      g.globalAlpha = 1;
      for (const l of ledges) if (l.dirty) drawLedge(l, dpr);
    };

    const start = () => {
      cancelAnimationFrame(raf);
      measure();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, sky.width, sky.height);
      if (!calm.matches) raf = requestAnimationFrame(frame);
    };

    let pending = 0;
    const remeasure = () => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(measure);
    };
    const onMove = (e: PointerEvent) => {
      mouse.vx = Math.max(-260, Math.min(260, mouse.vx * 0.6 + e.movementX * 9));
      mouse.x = e.clientX;
      mouse.y = e.clientY;
    };
    const onLeave = () => {
      mouse.x = mouse.y = -999;
    };

    const size = new ResizeObserver(remeasure);
    size.observe(root);
    root.querySelectorAll<HTMLElement>("[data-snow], [data-snow-drift]").forEach((el) => size.observe(el));
    const theme = new MutationObserver(remeasure);
    theme.observe(html, { attributes: true, attributeFilter: ["data-theme"] });
    window.addEventListener("resize", remeasure, { passive: true });
    calm.addEventListener("change", start);
    if (fine) {
      window.addEventListener("pointermove", onMove, { passive: true });
      html.addEventListener("pointerleave", onLeave);
    }
    start();

    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(pending);
      size.disconnect();
      theme.disconnect();
      window.removeEventListener("resize", remeasure);
      calm.removeEventListener("change", start);
      window.removeEventListener("pointermove", onMove);
      html.removeEventListener("pointerleave", onLeave);
      ledges.forEach((l) => l.canvas.remove());
    };
  }, []);

  return (
    <div className="lp-snow" ref={ref} aria-hidden="true">
      <canvas className="lp-snow__sky" />
    </div>
  );
}
