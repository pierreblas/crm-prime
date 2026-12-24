"use client";

import type { ReactNode } from "react";
import { BrandMark, MARK_STAR } from "@/components/BrandMark";
import { NavIcon, type IconName } from "@/components/NavIcons";
import { ChannelMark } from "@/features/inbox/ChannelMark";
import { Art3d } from "./Art3d";
import { Check } from "./chrome";
import { HeroPhone, type PhoneCase } from "./HeroPhone";

/**
 * Lo que se mueve en la portada (24-12-2026, «tiene animaciones en la landing principal, la nuestra
 * también mejórala», con vambe.ai de referencia): el celular del hero con los canales alrededor, la
 * cinta de lo que escriben los clientes, las cuatro mini escenas de «El recorrido» y el diagrama de
 * «Se conecta». Todo en CSS (transform, opacity y el trazo de las líneas), sin librerías ni video.
 *
 * Cada pieza lleva `data-live`: sus bucles solo corren mientras está a la vista (ver live.ts). Sin
 * JS o con «reducir movimiento» queda quieta en su estado completo. Las mini escenas, la cinta y el
 * diagrama son adorno (aria-hidden): lo que dicen ya está escrito al lado.
 */

// ── El hero: tres casos de la noche, cada uno por un canal ──────────────────────────────────────
type Channel = "whatsapp" | "instagram" | "messenger";
type HomeCase = PhoneCase & { channel: Channel };

const HOME_CASES: readonly HomeCase[] = [
  {
    id: "precio",
    channel: "whatsapp",
    ini: "EV",
    who: "Elena Vargas",
    when: "WhatsApp · 11:52 p. m.",
    ask: "Hola, ¿precio?",
    say: "¡Hola, Elena! Te paso la lista de precios. ¿Para cuántas personas sería?",
    done: "Cotiza con tu catálogo",
  },
  {
    id: "cupo",
    channel: "instagram",
    ini: "IF",
    who: "Iván Flores",
    when: "Instagram · 11:56 p. m.",
    ask: "¿Hay cupo para mañana?",
    say: "Sí, Iván: queda uno a las 10 a. m. ¿Te lo reservo?",
    done: "Agenda en tu calendario",
  },
  {
    id: "envios",
    channel: "messenger",
    ini: "VP",
    who: "Valeria Paz",
    when: "Messenger · 11:58 p. m.",
    ask: "¿Hacen envíos?",
    say: "Sí, a todo el país, en 48 horas. ¿A qué ciudad sería?",
    done: "Responde con tus reglas",
  },
];
const CHANNEL_NAME: Record<Channel, string> = { whatsapp: "WhatsApp", instagram: "Instagram", messenger: "Messenger" };

/** La marca del canal: WhatsApp con su logo (aquí se presenta el canal; en la bandeja va el teléfono). */
function ChannelGlyph({ kind, size }: { kind: Channel | "tiktok"; size: number }) {
  return kind === "whatsapp" ? <NavIcon name="whatsapp" size={size} /> : <ChannelMark kind={kind} size={size} />;
}

/** El celular de la portada: el chat de la noche y, alrededor, los canales; se enciende el que escribe. */
export function HomeHeroPhone() {
  return (
    <HeroPhone
      className="lp-adp--home"
      cases={HOME_CASES}
      read={(c) => `${c.when}. ${c.who} escribe: «${c.ask}». El agente responde: «${c.say}». ${c.done}.`}
      side={(c, turn) => (
        <>
          {(Object.keys(CHANNEL_NAME) as Channel[]).map((k) => (
            <span key={k} className={`lp-chan lp-chan--${k}${k === c.channel ? " is-on" : ""}`}>
              <ChannelGlyph kind={k} size={28} />
              {k === c.channel && <em key={turn}>1</em>}
            </span>
          ))}
          <Art3d name="globo" className="lp-adp__sticker" />
        </>
      )}
    />
  );
}

// ── La cinta: lo que te escriben, sin parar ─────────────────────────────────────────────────────
const ASKS_A: [string, string][] = [
  ["11:52 p. m.", "Hola, ¿precio?"],
  ["11:54 p. m.", "¿Tienen stock?"],
  ["11:57 p. m.", "Quiero una cotización para 40 personas"],
  ["12:03 a. m.", "¿Hay cupo para mañana?"],
  ["12:10 a. m.", "¿Aceptan transferencia?"],
  ["12:18 a. m.", "Info por favor"],
  ["12:31 a. m.", "¿Hacen envíos a provincia?"],
  ["12:44 a. m.", "¿Me agendan una demo?"],
];
const ASKS_B: [string, string][] = [
  ["1:02 a. m.", "¿Sigue disponible?"],
  ["1:15 a. m.", "¿Cuál es la cuota inicial?"],
  ["1:27 a. m.", "Buenas, quiero agendar una visita"],
  ["1:40 a. m.", "¿Atienden domingos?"],
  ["1:58 a. m.", "Necesito factura"],
  ["2:06 a. m.", "¿Tienen plan para empresas?"],
  ["2:19 a. m.", "¿Cuánto demora la entrega?"],
  ["2:33 a. m.", "¿Dónde están ubicados?"],
];

function AskRow({ items, back }: { items: [string, string][]; back?: boolean }) {
  return (
    <div className={back ? "lp-asks__row lp-asks__row--back" : "lp-asks__row"}>
      {/* Dos copias seguidas: cuando la primera sale entera, la segunda ya está en su sitio. */}
      {[0, 1].map((copy) => (
        <ul key={copy}>
          {items.map(([time, text]) => (
            <li key={text}>
              <time>{time}</time>
              {text}
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}

/** Dos filas de preguntas de clientes que pasan en sentidos opuestos: la noche no para de escribir. */
export function AskMarquee() {
  return (
    <div className="lp-asks lp-petrol" data-live="" aria-hidden="true">
      <AskRow items={ASKS_A} />
      <AskRow items={ASKS_B} back />
    </div>
  );
}

// ── El recorrido: una mini escena por frase ─────────────────────────────────────────────────────
function Spark({ size = 12 }: { size?: number }) {
  return (
    <svg viewBox="127.5 372.9 46.5 46.5" width={size} height={size} aria-hidden="true">
      <path d={MARK_STAR} fill="currentColor" />
    </svg>
  );
}

const INBOX: [Channel, string, string][] = [
  ["whatsapp", "Elena Vargas", "Hola, ¿precio?"],
  ["instagram", "Iván Flores", "¿Hay cupo para mañana?"],
  ["messenger", "Valeria Paz", "¿Hacen envíos?"],
];

const MINI: (() => ReactNode)[] = [
  // Te escriben: tres chats, de tres canales, entran a la misma bandeja.
  () => (
    <div className="lp-mini lp-mini--in">
      {INBOX.map(([kind, who, text], i) => (
        <span className="lp-mini__chat" key={who} style={{ animationDelay: `${0.2 + i * 0.7}s` }}>
          <i>
            <ChannelGlyph kind={kind} size={13} />
          </i>
          <span>
            <b>{who}</b>
            <small>{text}</small>
          </span>
          <em />
        </span>
      ))}
    </div>
  ),
  // Tu agente responde: la pregunta, «escribiendo…» y la respuesta, en lima.
  () => (
    <div className="lp-mini lp-mini--say">
      <span className="lp-mini__ask">¿Precio?</span>
      <span className="lp-mini__reply">
        <span className="lp-mini__dots">
          <Spark />
          <i />
          <i />
          <i />
        </span>
        <span className="lp-mini__answer">
          <Spark /> Te paso la lista. ¿Agendamos?
        </span>
      </span>
    </div>
  ),
  // Todo queda en tu embudo: una oportunidad avanza de etapa hasta ganarse.
  () => (
    <div className="lp-mini lp-mini--pipe">
      {["Nuevo", "Propuesta", "Ganada"].map((stage) => (
        <span className="lp-mini__col" key={stage}>
          <b>{stage}</b>
          <i />
          <i />
        </span>
      ))}
      <span className="lp-mini__deal">
        <span>Elena V.</span>
        <Check />
      </span>
    </div>
  ),
  // El Copiloto te dice qué sigue: le preguntas y responde con nombres.
  () => (
    <div className="lp-mini lp-mini--cop">
      <span className="lp-mini__q">¿A quién le escribo hoy?</span>
      <span className="lp-mini__a">
        <Spark size={14} />
        <span>
          <b>Pablo Chávez · espera 5 h</b>
          <b>Elena Vargas · propuesta enviada</b>
        </span>
      </span>
    </div>
  ),
];

export function JourneyMini({ n }: { n: number }) {
  const Scene = MINI[n];
  return Scene ? (
    <div className="lp-mini-wrap" data-live="" aria-hidden="true">
      <Scene />
    </div>
  ) : null;
}

// ── Se conecta: los canales entran a Driony y Driony habla con lo que el negocio ya usa ─────────
type Node = { icon?: IconName; channel?: Channel | "tiktok"; soon?: boolean };
/** En el mismo orden que las dos listas de la sección. */
const FLOW_IN: Node[] = [{ channel: "whatsapp" }, { channel: "instagram" }, { channel: "messenger" }, { icon: "mail" }, { icon: "phone" }, { channel: "tiktok", soon: true }];
const FLOW_OUT: Node[] = [{ icon: "megaphone" }, { icon: "tag" }, { icon: "sparkles" }, { icon: "plug" }];

function FlowTile({ x, y, node, out }: { x: number; y: number; node: Node; out?: boolean }) {
  return (
    <g transform={`translate(${x} ${y})`} className={`lp-flow__tile${node.soon ? " is-soon" : ""}${out ? " lp-flow__tile--out" : ""}`}>
      <rect width="44" height="44" rx="13" />
      <g transform="translate(12 12)">{node.channel ? <ChannelGlyph kind={node.channel} size={20} /> : <NavIcon name={node.icon!} size={20} />}</g>
    </g>
  );
}

/** El diagrama, en horizontal (escritorio) o en vertical (celular): mismas piezas, otra caja. */
function Flow({ vertical }: { vertical?: boolean }) {
  const W = vertical ? 340 : 1000;
  const H = vertical ? 330 : 300;
  const hub = vertical ? { x: 170, y: 165, s: 76 } : { x: 500, y: 150, s: 96 };
  // Dónde va cada ficha (su esquina) y por dónde sale o entra su línea.
  const ins = FLOW_IN.map((node, i) => (vertical ? { node, x: 6 + i * 57, y: 6 } : { node, x: 60, y: 6 + i * 49 }));
  const outs = FLOW_OUT.map((node, i) => (vertical ? { node, x: 37 + i * 74, y: H - 50 } : { node, x: W - 104, y: 55 + i * 49 }));
  const half = hub.s / 2;
  const inPath = (p: { x: number; y: number }) =>
    vertical
      ? `M${p.x + 22} ${p.y + 44} C${p.x + 22} ${hub.y - 70} ${hub.x} ${hub.y - 96} ${hub.x} ${hub.y - half}`
      : `M${p.x + 44} ${p.y + 22} C${hub.x - 200} ${p.y + 22} ${hub.x - 220} ${hub.y} ${hub.x - half} ${hub.y}`;
  const outPath = (p: { x: number; y: number }) =>
    vertical
      ? `M${hub.x} ${hub.y + half} C${hub.x} ${hub.y + 96} ${p.x + 22} ${hub.y + 70} ${p.x + 22} ${p.y}`
      : `M${hub.x + half} ${hub.y} C${hub.x + 220} ${hub.y} ${hub.x + 200} ${p.y + 22} ${p.x} ${p.y + 22}`;
  return (
    <svg className={vertical ? "lp-flow__svg lp-flow__svg--v" : "lp-flow__svg lp-flow__svg--h"} viewBox={`0 0 ${W} ${H}`} role="presentation">
      {ins.map((p, i) => (
        <g key={`i${i}`} className={p.node.soon ? "is-soon" : undefined}>
          <path className="lp-flow__line" d={inPath(p)} />
          {!p.node.soon && <path className="lp-flow__pulse" pathLength={100} d={inPath(p)} style={{ animationDelay: `${i * 0.55}s` }} />}
        </g>
      ))}
      {outs.map((p, i) => (
        <g key={`o${i}`}>
          <path className="lp-flow__line" d={outPath(p)} />
          <path className="lp-flow__pulse lp-flow__pulse--out" pathLength={100} d={outPath(p)} style={{ animationDelay: `${1.2 + i * 0.7}s` }} />
        </g>
      ))}
      {ins.map((p, i) => (
        <FlowTile key={`ti${i}`} {...p} />
      ))}
      {outs.map((p, i) => (
        <FlowTile key={`to${i}`} {...p} out />
      ))}
      <g transform={`translate(${hub.x - half} ${hub.y - half})`} className="lp-flow__hub">
        <rect className="lp-flow__ring" width={hub.s} height={hub.s} rx={hub.s * 0.27} />
        <rect width={hub.s} height={hub.s} rx={hub.s * 0.27} />
        <g transform={`translate(${hub.s * 0.2} ${hub.s * 0.2})`}>
          <BrandMark size={hub.s * 0.6} />
        </g>
      </g>
    </svg>
  );
}

export function ConnectFlow() {
  return (
    <div className="lp-flow" data-live="" aria-hidden="true">
      <Flow />
      <Flow vertical />
    </div>
  );
}
