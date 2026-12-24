"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode } from "react";
import { NavIcon } from "@/components/NavIcons";

/** «paused»: la conversación sigue prendida pero el micrófono descansa hasta que se toque «Hablar». */
export type VoicePhase = "waiting" | "listening" | "thinking" | "speaking" | "paused";

type Rgb = [number, number, number];
const TAU = Math.PI * 2;
const rgba = (c: Rgb, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a))})`;
const mix = (a: Rgb, b: Rgb, w: number): Rgb => [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
const WHITE: Rgb = [255, 255, 255];

/** Un color de la paleta (una variable CSS) en números, para dibujar con él. */
function colorOf(host: HTMLElement, value: string, fallback: Rgb): Rgb {
  const probe = document.createElement("i");
  probe.style.color = value;
  host.appendChild(probe);
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(getComputedStyle(probe).color);
  probe.remove();
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : fallback;
}

type Frame = { phase: VoicePhase; leaving: boolean; level: number; quiet: number | null };

/**
 * El núcleo: lo que se dibuja en el centro de la pantalla. Una esfera de
 * energía con membranas que se deforman con la voz, un espectro circular,
 * anillos de instrumento que giran y partículas en órbita. Al escuchar, el
 * sonido entra (ondas hacia dentro); al hablar, sale (ondas hacia fuera); al
 * pensar, todo gira y se aprieta. Los estados se funden, nunca saltan.
 *
 * Con «menos movimiento» (`still`) nada gira ni crece: solo cambia el brillo.
 *
 * En la cápsula el lienzo es pequeño: ahí se dibuja solo lo que se lee a ese
 * tamaño (el núcleo, el espectro, la cuenta del silencio y los cometas), más
 * cerca del centro para que nada se corte en el borde.
 */
function createCore(canvas: HTMLCanvasElement, colors: { mid: Rgb; glow: Rgb; deep: Rgb }, still: boolean) {
  const ctx = canvas.getContext("2d");
  const { mid, glow, deep } = colors;
  let size = 0;
  let mini = false;
  let last = 0;
  let t = still ? 2 : 0;
  let boot = still ? 1 : 0;
  let hear = 0;
  let think = 0;
  let talk = 0;
  let dim = 0;
  let rest = 0;
  // Los giros se van sumando: al cambiar de velocidad no hay saltos.
  let turnA = 0;
  let turnB = 0;
  let turnC = 0;
  let turnP = 0;
  let before = 0;
  let lastWave = -1;
  const waves: { born: number; power: number; out: boolean }[] = [];
  const dots = Array.from({ length: 72 }, (_, i) => ({
    a: Math.random() * TAU,
    r: 1.42 + Math.random() * 1.2,
    s: (0.1 + Math.random() * 0.3) * (i % 3 === 0 ? -1 : 1),
    z: 0.7 + Math.random() * 1.5,
    ph: Math.random() * TAU,
    lime: i % 4 === 0,
  }));

  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    size = canvas.clientWidth;
    mini = size > 0 && size < 170;
    const px = Math.max(1, Math.round(size * dpr));
    if (canvas.width !== px) {
      canvas.width = px;
      canvas.height = px;
    }
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** El contorno de una membrana: un círculo que ondula, más cuanto más fuerte la voz. */
  function membrane(radius: number, wobble: number, layer: number) {
    if (!ctx) return;
    ctx.beginPath();
    for (let i = 0; i <= 96; i++) {
      const th = (i / 96) * TAU;
      const w = 0.5 * Math.sin(3 * th + t * 1.7 + layer * 1.3) + 0.3 * Math.sin(5 * th - t * 2.3 + layer * 2.1) + 0.2 * Math.sin(8 * th + t * 3.1 + layer * 0.7);
      const r = radius * (1 + wobble * w);
      if (i === 0) ctx.moveTo(Math.cos(th) * r, Math.sin(th) * r);
      else ctx.lineTo(Math.cos(th) * r, Math.sin(th) * r);
    }
    ctx.closePath();
  }

  function draw(now: number, f: Frame) {
    if (!ctx || !size) return;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
    last = now;
    const lvl = f.level;
    const fade = 1 - Math.exp(-dt * 6);
    hear += ((f.phase === "listening" ? 1 : 0) - hear) * fade;
    think += ((f.phase === "thinking" ? 1 : 0) - think) * fade;
    talk += ((f.phase === "speaking" ? 1 : 0) - talk) * fade;
    dim += ((f.phase === "waiting" ? 1 : 0) - dim) * fade;
    rest += ((f.phase === "paused" ? 1 : 0) - rest) * fade;
    if (still) {
      boot = f.leaving ? 0 : 1;
    } else {
      t += dt;
      boot += ((f.leaving ? 0 : 1) - boot) * (1 - Math.exp(-dt * (f.leaving ? 14 : 4.2)));
      turnA += dt * (0.07 + think * 0.9 + talk * 0.1) * (1 - rest * 0.6);
      turnB -= dt * (0.11 + think * 1.3);
      turnC += dt * (2.7 - dim * 1.6);
      turnP += dt * (1 + think * 5.5 + talk * 1.1) * (1 - rest * 0.6);
    }
    // Lo que la voz mueve: nada con «menos movimiento».
    const voice = still ? 0 : (hear + talk) * lvl;
    const lime = Math.min(1, talk * 0.8 + think * (0.5 + 0.5 * Math.sin(t * 3)) * 0.55);
    const tint = mix(mid, glow, lime);
    const R = size * (mini ? 0.235 : 0.168);
    const unit = mini ? 0.72 : size / 420;

    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.translate(size / 2, size / 2);
    const grow = 0.8 + 0.2 * boot;
    ctx.scale(grow, grow);
    ctx.globalAlpha = Math.min(1, boot * 1.15) * (1 - dim * 0.42 - rest * 0.3);
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";

    // El resplandor de fondo: se aviva con la voz.
    const halo = ctx.createRadialGradient(0, 0, R * 0.4, 0, 0, R * (mini ? 2.1 : 2.85));
    halo.addColorStop(0, rgba(tint, 0.26 + lvl * (hear + talk) * 0.26 + think * 0.08));
    halo.addColorStop(0.5, rgba(glow, 0.04 + talk * lvl * 0.07));
    halo.addColorStop(1, rgba(mid, 0));
    ctx.fillStyle = halo;
    ctx.fillRect(-size, -size, size * 2, size * 2);
    const bloom = ctx.createRadialGradient(0, 0, R * 0.85, 0, 0, R * (mini ? 1.6 : 1.7));
    bloom.addColorStop(0, rgba(tint, 0.5 + lvl * (hear + talk) * 0.35));
    bloom.addColorStop(1, rgba(tint, 0));
    ctx.fillStyle = bloom;
    ctx.fillRect(-size, -size, size * 2, size * 2);

    // Los anillos de instrumento: una línea fina, marcas como de reloj y un anillo de puntos.
    if (!mini) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = rgba(mid, 0.13);
      ctx.beginPath();
      ctx.arc(0, 0, R * 2.66, -Math.PI / 2, -Math.PI / 2 + TAU * Math.min(1, boot * 1.1));
      ctx.stroke();
      for (let i = 0; i < 72; i++) {
        if (i / 72 > boot * 1.15) break;
        const th = (i / 72) * TAU + turnA;
        const long = i % 6 === 0;
        const r0 = R * 2.3;
        const r1 = r0 + (long ? 9 : 4) * unit;
        ctx.strokeStyle = rgba(long ? tint : mid, long ? 0.5 : 0.2);
        ctx.beginPath();
        ctx.moveTo(Math.cos(th) * r0, Math.sin(th) * r0);
        ctx.lineTo(Math.cos(th) * r1, Math.sin(th) * r1);
        ctx.stroke();
      }
      ctx.save();
      ctx.rotate(turnB);
      ctx.setLineDash([1.5 * unit, 9 * unit]);
      ctx.lineWidth = 1.5 * unit;
      ctx.strokeStyle = rgba(mid, 0.34);
      ctx.beginPath();
      ctx.arc(0, 0, R * 1.98, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }

    // La cuenta del silencio: al dejar de hablar, el arco se cierra y responde.
    if (f.quiet && f.quiet > 0 && hear > 0.5) {
      ctx.save();
      ctx.shadowColor = rgba(glow, 0.9);
      ctx.shadowBlur = (mini ? 7 : 12) * unit;
      ctx.lineWidth = 2.5 * unit;
      ctx.strokeStyle = rgba(glow, 0.95);
      ctx.beginPath();
      ctx.arc(0, 0, R * (mini ? 1.96 : 2.48), -Math.PI / 2, -Math.PI / 2 + TAU * f.quiet);
      ctx.stroke();
      ctx.restore();
    }

    // Pensando (o esperando el permiso): dos cometas dan vueltas en sentidos contrarios.
    const scan = Math.max(think, dim * 0.7);
    if (scan > 0.01) {
      ctx.lineWidth = 2.6 * unit;
      for (const [radius, span, dir, color] of [[R * (mini ? 1.5 : 1.84), 1.5, 1, glow], [R * (mini ? 1.8 : 2.13), 1, -1, mid]] as [number, number, number, Rgb][]) {
        for (let k = 0; k < 14; k++) {
          const a0 = dir * (turnC - (span * k) / 14);
          const a1 = dir * (turnC - (span * (k + 1)) / 14);
          ctx.strokeStyle = rgba(color, scan * (1 - k / 14) * 0.95);
          ctx.beginPath();
          ctx.arc(0, 0, radius, Math.min(a0, a1), Math.max(a0, a1));
          ctx.stroke();
        }
      }
    }

    // El espectro: barras alrededor, simétricas a izquierda y derecha, que bailan con la voz.
    const bars = mini ? 36 : 84;
    ctx.lineWidth = Math.max(1.5, 2.4 * unit);
    for (let i = 0; i < bars; i++) {
      const j = i < bars / 2 ? i : bars - 1 - i;
      const th = -Math.PI / 2 + ((i + 0.5) / bars) * TAU;
      const n = 0.5 + 0.5 * Math.sin(j * 1.7 + t * 7.3) * Math.sin(j * 0.61 - t * 4.1);
      const amp = 0.05 + 0.03 * Math.sin(j * 0.9 + t * 2) + voice * 0.66 * n + (still ? 0 : think * 0.3 * (0.5 + 0.5 * Math.sin(j * 0.5 - t * 9)));
      const r0 = R * (mini ? 1.26 : 1.3);
      const r1 = r0 + R * amp * boot * (mini ? 0.92 : 1);
      ctx.strokeStyle = rgba(mix(mid, glow, Math.min(1, lime + n * voice * 0.5)), 0.5 + amp * 0.9);
      ctx.beginPath();
      ctx.moveTo(Math.cos(th) * r0, Math.sin(th) * r0);
      ctx.lineTo(Math.cos(th) * r1, Math.sin(th) * r1);
      ctx.stroke();
    }

    // Las ondas: hacia dentro cuando escucha, hacia fuera cuando habla.
    if (!still && lvl > 0.4 && lvl - before > 0.015 && t - lastWave > 0.32 && (hear > 0.6 || talk > 0.6)) {
      waves.push({ born: t, power: lvl, out: talk > hear });
      lastWave = t;
    }
    before = lvl;
    ctx.lineWidth = 1.5 * unit;
    for (let i = waves.length - 1; i >= 0; i--) {
      const w = waves[i];
      const age = (t - w.born) / 1.5;
      if (age >= 1) {
        waves.splice(i, 1);
        continue;
      }
      const radius = mini ? (w.out ? R * (1.15 + age * 0.9) : R * (2.05 - age * 0.85)) : w.out ? R * (1.2 + age * 1.7) : R * (2.85 - age * 1.6);
      const a = w.out ? (1 - age) * (1 - age) : Math.sin(age * Math.PI);
      ctx.strokeStyle = rgba(w.out ? glow : mid, a * 0.5 * w.power);
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, TAU);
      ctx.stroke();
    }

    // Las partículas en órbita: pensando se aprietan en un anillo y corren.
    for (const d of mini ? [] : dots) {
      const th = d.a + turnP * d.s;
      let r = d.r + 0.07 * Math.sin(t * 1.1 + d.ph);
      r += (1.9 - r) * think * 0.78;
      r *= 1 - hear * voice * 0.1 + talk * voice * 0.14 + (1 - boot) * 1.1;
      const twinkle = 0.25 + 0.6 * (0.5 + 0.5 * Math.sin(t * 2.3 + d.ph * 3));
      ctx.fillStyle = rgba(d.lime ? glow : mid, twinkle);
      ctx.beginPath();
      ctx.arc(Math.cos(th) * r * R, Math.sin(th) * r * R, d.z * unit, 0, TAU);
      ctx.fill();
    }

    // El núcleo: una esfera de energía. Crece y ondula con la voz; pensando, late.
    const pulse = 1 + voice * 0.15 + (still ? 0 : think * 0.035 * Math.sin(t * 5));
    const wobble = 0.022 + voice * 0.15 + (still ? 0 : think * 0.03);
    const core = R * pulse;
    ctx.globalCompositeOperation = "source-over";
    ctx.save();
    membrane(core, wobble * 0.45, 0);
    ctx.clip();
    const body = ctx.createRadialGradient(-core * 0.3, -core * 0.34, core * 0.05, 0, 0, core * 1.18);
    body.addColorStop(0, rgba(mix(mid, WHITE, 0.85), 1));
    body.addColorStop(0.22, rgba(mix(mid, WHITE, 0.35), 1));
    body.addColorStop(0.55, rgba(mid, 1));
    body.addColorStop(1, rgba(mix(mid, deep, 0.45), 1));
    ctx.fillStyle = body;
    ctx.fillRect(-core * 1.3, -core * 1.3, core * 2.6, core * 2.6);
    // Dentro, la energía se mueve: una mancha de luz y una de sombra dan vueltas.
    const ex = Math.cos(t * 0.9) * core * 0.38;
    const ey = Math.sin(t * 1.3) * core * 0.3 + core * 0.28;
    const energy = ctx.createRadialGradient(ex, ey, 0, ex, ey, core * (0.95 + voice * 0.3));
    energy.addColorStop(0, rgba(glow, 0.95));
    energy.addColorStop(0.45, rgba(glow, 0.5 + lime * 0.3));
    energy.addColorStop(1, rgba(glow, 0));
    ctx.fillStyle = energy;
    ctx.fillRect(-core * 1.3, -core * 1.3, core * 2.6, core * 2.6);
    const sx = Math.cos(t * 0.7 + 2.4) * core * 0.45;
    const sy = Math.sin(t * 0.5 + 1.1) * core * 0.45;
    const shade = ctx.createRadialGradient(sx, sy, 0, sx, sy, core * 0.7);
    shade.addColorStop(0, rgba(deep, 0.3));
    shade.addColorStop(1, rgba(deep, 0));
    ctx.fillStyle = shade;
    ctx.fillRect(-core * 1.3, -core * 1.3, core * 2.6, core * 2.6);
    // El borde en sombra y el brillo arriba: que se lea como esfera, no como círculo.
    const rim = ctx.createRadialGradient(0, -core * 0.12, core * 0.55, 0, 0, core * 1.12);
    rim.addColorStop(0, rgba(deep, 0));
    rim.addColorStop(1, rgba(deep, 0.3));
    ctx.fillStyle = rim;
    ctx.fillRect(-core * 1.3, -core * 1.3, core * 2.6, core * 2.6);
    const shine = ctx.createRadialGradient(-core * 0.34, -core * 0.5, 0, -core * 0.34, -core * 0.5, core * 0.42);
    shine.addColorStop(0, "rgba(255,255,255,0.75)");
    shine.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = shine;
    ctx.fillRect(-core * 1.3, -core * 1.3, core * 2.6, core * 2.6);
    ctx.restore();

    // Las membranas: dos contornos de luz que ondulan alrededor del núcleo.
    ctx.globalCompositeOperation = "lighter";
    for (const [scale, color, alpha, layer] of [[1.07, tint, 0.75, 1], [1.16, mid, 0.4, 2]] as [number, Rgb, number, number][]) {
      ctx.save();
      ctx.shadowColor = rgba(color, 0.9);
      ctx.shadowBlur = (mini ? 8 : 16) * unit;
      ctx.lineWidth = 1.6 * unit;
      ctx.strokeStyle = rgba(color, alpha);
      membrane(core * scale, wobble * 1.25, layer);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  return { resize, draw };
}

/**
 * La voz del Copiloto en pantalla, mientras la conversación está prendida.
 *
 * - `dock` (lo normal): una cápsula flotante arriba, bajo la cabecera (donde
 *   salen los avisos de la app: abajo taparía los cuadros de mensaje), sin
 *   tapar la app, que se sigue viendo y usando. Debajo de ella puede ir lo que
 *   haya que hacer en la pantalla (`card`: la tarjeta que confirmar o las
 *   opciones que elegir).
 * - `full`: toma toda la pantalla, por encima de la app, como un diálogo.
 *
 * Siempre en oscuro. Junto al núcleo, en qué está y, al hablar, lo que dice,
 * palabra por palabra.
 *
 * El volumen se lee en cada cuadro y va directo al dibujo: nada de renders de
 * React sesenta veces por segundo.
 */
export function VoiceStage({
  phase,
  leaving,
  view = "full",
  beside,
  anchor,
  settled,
  level,
  quiet,
  label,
  closeLabel,
  onClose,
  viewLabel,
  onToggleView,
  status,
  hint,
  heard,
  said,
  progress,
  card,
  children,
}: {
  phase: VoicePhase;
  /** Saliendo: se desvanece antes de quitarse. */
  leaving?: boolean;
  /** En cápsula (sin tapar la app) o a toda la pantalla. */
  view?: "dock" | "full";
  /** El panel del Copiloto está abierto al lado: la cápsula se centra en lo que queda libre. */
  beside?: boolean;
  /** La cabecera de la app: la cápsula se pone debajo de ella y centrada en su ancho (sin la barra lateral). */
  anchor?: () => Element | null;
  /** Ya estaba en pantalla antes de cambiar de página: aparece sin animación de entrada. */
  settled?: boolean;
  /** El volumen ahora mismo, de 0 a 1. */
  level?: () => number | null;
  /** Escuchando: cuánto falta para responder solo (0 a 1) desde que calló. */
  quiet?: () => number | null;
  /** El nombre de la escena, para quien no la ve. */
  label: string;
  closeLabel: string;
  onClose: () => void;
  /** El botón de agrandar o achicar; sin `onToggleView` no sale. */
  viewLabel?: string;
  onToggleView?: () => void;
  status?: ReactNode;
  /** Una línea de ayuda bajo el estado. */
  hint?: string;
  /** Lo que entendió de lo dicho, mientras lo responde. */
  heard?: string;
  /** Lo que dice en voz alta: los subtítulos. */
  said?: string;
  /** Por dónde va lo que dice, de 0 a 1. */
  progress?: () => number | null;
  /** En cápsula: lo que va encima de ella (la tarjeta que confirmar, las opciones). */
  card?: ReactNode;
  children?: ReactNode;
}) {
  const full = view === "full";
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const closer = useRef<HTMLButtonElement>(null);
  const subtitles = useRef<HTMLParagraphElement>(null);
  const live = useRef({ phase, leaving: !!leaving, level, quiet, progress, full });
  live.current = { phase, leaving: !!leaving, level, quiet, progress, full };
  const words = useMemo(() => (said ?? "").split(/\s+/).filter(Boolean), [said]);
  const count = useRef(words.length);
  count.current = words.length;

  useEffect(() => {
    const el = canvas.current;
    const host = root.current;
    if (!el || !host) return;
    const still = !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const core = createCore(
      el,
      {
        mid: colorOf(host, "var(--orb-mid)", [134, 223, 226]),
        glow: colorOf(host, "var(--orb-glow)", [226, 248, 13]),
        deep: colorOf(host, "var(--orb-deep)", [11, 58, 69]),
      },
      still,
    );
    core.resize();
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => core.resize());
    sizes?.observe(el);
    let shown = 0;
    let frame = 0;
    let line = -1;
    const tick = (now: number) => {
      const now_ = live.current;
      const target = Math.max(0, Math.min(1, now_.level?.() ?? 0));
      // Sube rápido y baja despacio, como un vúmetro: se ve vivo sin temblar.
      shown += (target - shown) * (target > shown ? 0.45 : 0.12);
      const waitingToSend = now_.phase === "listening" ? (now_.quiet?.() ?? null) : null;
      core.draw(now, { phase: now_.phase, leaving: now_.leaving, level: shown, quiet: waitingToSend });
      // A la vista también como datos: para las pruebas y para quien quiera estilos con ellos.
      el.style.setProperty("--lvl", shown.toFixed(3));
      el.style.setProperty("--quiet", waitingToSend == null ? "-1" : waitingToSend.toFixed(2));
      const p = now_.progress?.();
      const said_ = subtitles.current;
      // Un pelín adelantados: leer por delante de la voz se siente natural; por detrás, no.
      const at = p == null ? -1 : p * count.current * 1.04;
      said_?.style.setProperty("--p", at.toFixed(2));
      // En la cápsula caben dos renglones: el de la palabra que va diciendo queda arriba y el siguiente, debajo.
      if (said_ && !now_.full) {
        const word = said_.children[Math.max(0, Math.min(count.current - 1, Math.floor(at)))] as HTMLElement | undefined;
        const top = word ? word.offsetTop : 0;
        if (top !== line) {
          line = top;
          said_.scrollTop = top;
        }
      } else line = -1;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      sizes?.disconnect();
    };
  }, []);

  // En cápsula: dónde acaba la cabecera y dónde empieza su ancho, para quedar debajo y centrada.
  // Antes de pintar: que aparezca ya en su sitio, sin deslizarse desde otro.
  const anchorNow = useRef(anchor);
  anchorNow.current = anchor;
  useLayoutEffect(() => {
    const host = root.current;
    if (full || !host) return;
    const bar = anchorNow.current?.() ?? null;
    const place = () => {
      const box = bar?.getBoundingClientRect();
      // Medir ya fijó dónde estaba: el cambio se aplica de golpe, que no se vea viajar hasta su sitio.
      host.style.transition = "none";
      host.style.setProperty("--dock-from", `${Math.max(0, Math.round(box?.left ?? 0))}px`);
      host.style.setProperty("--dock-top", `${Math.round((box?.bottom ?? 56) + 8)}px`);
      void host.offsetWidth;
      host.style.transition = "";
    };
    place();
    const sizes = bar && typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    if (bar) sizes?.observe(bar);
    window.addEventListener("resize", place);
    return () => {
      sizes?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [full]);

  // A toda pantalla el foco se queda en la escena: al cambiar de estado sus botones cambian, y no
  // debe caer detrás. En cápsula no se toca: la persona puede estar escribiendo en la app.
  useEffect(() => {
    if (full && !root.current?.contains(document.activeElement)) closer.current?.focus();
  }, [phase, full]);

  return (
    <div
      ref={root}
      className="voice-stage"
      role={full ? "dialog" : "region"}
      aria-modal={full ? "true" : undefined}
      aria-label={label}
      data-view={view}
      data-beside={beside ? "" : undefined}
      data-settled={settled ? "" : undefined}
      data-voice-stage={phase}
      data-leaving={leaving ? "" : undefined}
      onKeyDown={(e) => {
        if (!full || e.key !== "Tab") return;
        // La app queda detrás: el tabulador da vueltas entre los botones de la escena.
        const stops = [...(root.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
        if (!stops.length) return;
        const at = stops.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        stops[(at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
      }}
    >
      <div className="voice-stage__inner">
        <canvas ref={canvas} className="voice-stage__core" aria-hidden="true" />
        <div className="voice-stage__text" aria-live="polite">
          {status && <p className="voice-stage__status">{status}</p>}
          {hint && <p className="voice-stage__hint">{hint}</p>}
          {heard && <p className="voice-stage__heard">«{heard}»</p>}
          {words.length > 0 && (
            <p ref={subtitles} className="voice-stage__said" data-voice-said aria-hidden="true">
              {words.map((w, i) => (
                <span key={i} style={{ "--i": i } as CSSProperties}>
                  {w}{" "}
                </span>
              ))}
            </p>
          )}
        </div>
        <div className="voice-stage__actions">{children}</div>
        <div className="voice-stage__tools">
          {onToggleView && (
            <button type="button" className="voice-stage__tool" data-voice-view title={viewLabel} aria-label={viewLabel} onClick={onToggleView}>
              <NavIcon name={full ? "shrink" : "expand"} size={full ? 17 : 15} />
            </button>
          )}
          <button ref={closer} type="button" className="voice-stage__tool" data-voice-close title={closeLabel} aria-label={closeLabel} onClick={onClose}>
            <NavIcon name="x" size={full ? 18 : 16} />
          </button>
        </div>
      </div>
      {!full && card ? <div className="voice-stage__card">{card}</div> : null}
    </div>
  );
}
