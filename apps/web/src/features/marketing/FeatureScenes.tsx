import type { CSSProperties, ReactNode } from "react";
import { Wordmark } from "@/components/BrandMark";
import { NavIcon, type IconName } from "@/components/NavIcons";

/**
 * Las escenas de «lo que hace Driony»: el panel dibujado en la propia página (no es video ni imagen) con
 * una historia corta en cada una, como las de NetHunt pero con las pantallas, los nombres y los datos de
 * la empresa de demostración de Driony. Al ser trazos y texto, se ven nítidas a cualquier tamaño, no
 * tardan en cargar y pesan muy poco.
 *
 * Todo mide en unidades de un lienzo de 112 × 70 (`--u` es una unidad; la pone landing.css según el ancho
 * disponible), así que la escena entera crece o encoge sin deformarse. En el celular el lienzo se ve
 * ampliado y una «cámara» sigue a la acción.
 *
 * El tiempo lo lleva el CSS: cada pieza dice en `--at` en qué segundo entra o sale, y el cursor recorre
 * su camino con sus propios fotogramas. Sin animación (o con «reducir movimiento») queda el estado final
 * de cada escena, completo. La escena dura SCENE_SECONDS; al terminar, AdFeatureTabs pasa a la siguiente.
 */
export type SceneName = "bandeja" | "agente" | "embudo" | "flujos" | "panel" | "copiloto" | "anuncios" | "anunciochat";
export const SCENE_SECONDS = 8;

const u = (n: number) => `calc(var(--u) * ${n})`;
/** Una caja en el lienzo: posición y tamaño en unidades. */
const box = (x: number, y: number, w?: number, h?: number): CSSProperties => ({
  position: "absolute",
  left: u(x),
  top: u(y),
  ...(w !== undefined ? { width: u(w) } : {}),
  ...(h !== undefined ? { height: u(h) } : {}),
});
/** En qué segundo pasa algo (y, si dura, cuánto). */
const t = (at: number, more: CSSProperties = {}, dur?: number): CSSProperties =>
  ({ ...more, "--at": at, ...(dur !== undefined ? { "--for": dur } : {}) }) as CSSProperties;

/** Una cosa que en un momento pasa a ser otra, en el mismo sitio. */
function Swap({ at, from, to }: { at: number; from: ReactNode; to: ReactNode }) {
  return (
    <span className="fs-swap">
      <span className="fs-out" style={t(at)}>
        {from}
      </span>
      <span className="fs-in" style={t(at)}>
        {to}
      </span>
    </span>
  );
}

const Dots = () => (
  <>
    <i />
    <i />
    <i />
  </>
);

/** El cursor y los toques: dónde pulsa y cuándo. El camino va en landing.css (fs-cur-<escena>). */
function Pointer({ clicks }: { clicks: [x: number, y: number, at: number][] }) {
  return (
    <>
      {clicks.map(([x, y, at]) => (
        <i key={at} className="fs-click" style={t(at, box(x, y))} />
      ))}
      <svg className="fs-cursor" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 2v17.2l4.5-4.2 2.9 6.6 2.7-1.2-2.9-6.5h6.2z" fill="#fff" stroke="#111" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
    </>
  );
}

const NAV: [string, [IconName, string, string?][]][] = [
  [
    "Ventas",
    [
      ["chart", "Panel"],
      ["inbox", "Bandeja", "13"],
      ["user", "Contactos"],
      ["pipeline", "Pipeline"],
      ["tag", "Productos"],
      ["calendar", "Agenda"],
    ],
  ],
  [
    "Automatización",
    [
      ["bot", "Agentes IA"],
      ["flow", "Flujos"],
      ["megaphone", "Difusiones"],
      ["template", "Plantillas"],
    ],
  ],
  ["Equipo", [["user", "Vendedores"]]],
];

/** El marco del panel: el menú lateral y la cabecera, iguales en todas las escenas. */
function Shell({ active, title, sub, children }: { active: string; title: string; sub: string; children: ReactNode }) {
  return (
    <>
      <aside className="fs-side">
        <div className="fs-logo">
          <Wordmark size={18} />
        </div>
        {NAV.map(([group, items]) => (
          <div key={group} className="fs-nav">
            <span className="fs-nav__g">{group}</span>
            {items.map(([icon, label, badge]) => (
              <span key={label} className={`fs-nav__i${label === active ? " is-on" : ""}`}>
                <NavIcon name={icon} />
                {label}
                {badge && <b>{badge}</b>}
              </span>
            ))}
          </div>
        ))}
      </aside>
      <header className="fs-top">
        <div className="fs-top__t">
          <b>{title}</b>
          <span>{sub}</span>
        </div>
        <span className="fs-top__ic">
          <NavIcon name="sparkles" />
        </span>
        <span className="fs-top__pill">
          <NavIcon name="sparkles" /> Quedan 50 M
        </span>
        <span className="fs-top__ic">
          <NavIcon name="bell" />
        </span>
        <span className="fs-top__me">
          <i>A</i>
          <span>
            <b>ana@tuempresa.com</b>Admin
          </span>
        </span>
      </header>
      {children}
    </>
  );
}

// ── Bandeja: se enciende el Autopilot, el agente responde y el chat se asigna a una vendedora ──
const CHATS = [
  ["PC", "Pablo Chávez", "Info del proyecto en Surco por favor", "5 h", "Anuncio"],
  ["EV", "Elena Vargas", "¿Precio del de 3 dormitorios?", "6 h", ""],
  ["IF", "Iván Flores", "Buenas, quiero agendar una visita", "7 h", "Anuncio"],
  ["VP", "Valeria Paz", "¿Cuál es la cuota inicial mínima?", "7 h", ""],
  ["JS", "Jorge Salazar", "¿Aceptan crédito Mivivienda?", "7 h", "Anuncio"],
] as const;
const OWNERS = ["", "Sin asignar", "Diego Paredes", "Diego Paredes", "Carla Ríos"];

function Bandeja() {
  return (
    <Shell active="Bandeja" title="Bandeja" sub="Conversaciones en tiempo real">
      <section className="fs-list" style={box(19, 5.6, 32, 64.4)}>
        <p className="fs-list__h">
          <b>Conversaciones</b> · 26 · <em>14 sin responder</em>
          <span className="fs-live">En vivo</span>
        </p>
        <p className="fs-field">
          <NavIcon name="search" /> Buscar por nombre o teléfono
        </p>
        <p className="fs-chips">
          <span className="is-on">Todas</span>
          <span>Sin asignar</span>
          <span>Mías</span>
        </p>
        {CHATS.map(([ini, name, text, wait, ad], i) => (
          <div key={name} className={`fs-row${i === 0 ? " is-on" : ""}`}>
            <i className="fs-av">{ini}</i>
            <div>
              <b>{name}</b>
              <span>{text}</span>
              <span className="fs-tags">
                {i === 0 ? (
                  <Swap at={6.4} from={<span className="fs-tag fs-tag--warn">Sin asignar</span>} to={<span className="fs-tag">Carla Ríos</span>} />
                ) : (
                  <span className={`fs-tag${OWNERS[i] === "Sin asignar" ? " fs-tag--warn" : ""}`}>{OWNERS[i]}</span>
                )}
                {ad && <span className="fs-tag fs-tag--ad">{ad}</span>}
              </span>
            </div>
            <span className="fs-wait">{wait}</span>
          </div>
        ))}
      </section>
      <section className="fs-chat" style={box(51, 5.6, 61, 64.4)}>
        <header className="fs-chat__h">
          <i className="fs-av fs-av--lg">PC</i>
          <div>
            <b>Pablo Chávez</b>
            <span>+51 991 142 542</span>
          </div>
        </header>
        <div className="fs-seg" style={box(23, 1.9, 22.5)}>
          <span>Off</span>
          <Swap at={1.5} from={<span className="is-on">Copilot</span>} to={<span>Copilot</span>} />
          <Swap at={1.5} from={<span>Autopilot</span>} to={<span className="is-on">Autopilot</span>} />
        </div>
        <div className="fs-select" style={box(46.8, 1.9, 12.6)}>
          <Swap at={6.3} from="Sin asignar" to="Carla Ríos" />
          <NavIcon name="chevron-down" />
        </div>
        <div className="fs-menu fs-show" style={t(5.4, box(46.8, 6, 12.6), 0.9)}>
          <span className="is-hover">Carla Ríos</span>
          <span>Diego Paredes</span>
          <span>Luis Mendoza</span>
        </div>
        <div className="fs-thread" style={box(0, 9.2, 61, 47)}>
          <span className="fs-day">Viernes, 4 de diciembre</span>
          <p className="fs-bub fs-bub--in">
            Hola, vi su anuncio de Residencial Surco. Quisiera más información.<time>11:18</time>
          </p>
          <div className="fs-reply">
            <p className="fs-bub fs-bub--out fs-dots fs-show" style={t(2, {}, 1.4)}>
              <Dots />
            </p>
            <p className="fs-bub fs-bub--out fs-in" style={t(3.4)}>
              ¡Hola Pablo! Gracias por escribir. Residencial Surco tiene departamentos de 1 a 3 dormitorios desde USD 85,000. ¿Para cuántas personas lo buscas?
              <time>11:19 · IA ✓✓</time>
            </p>
          </div>
        </div>
        <p className="fs-compose" style={box(1.6, 58.4, 57.8)}>
          <span className="fs-ph">Escribe un mensaje…</span>
          <NavIcon name="send" />
        </p>
      </section>
      <Pointer
        clicks={[
          [92.6, 9.4, 1.4],
          [104, 9.4, 5.3],
          [104, 13.4, 6.2],
        ]}
      />
    </Shell>
  );
}

// ── Agente: se le pregunta un precio en el probador y contesta con el catálogo ──
function Agente() {
  const ask = "¿Cuánto cuesta el depa de 2 dormitorios?";
  return (
    <Shell active="Agentes IA" title="Agentes IA" sub="Responden por ti en tus canales">
      <section className="fs-pad" style={box(19, 5.6, 53, 64.4)}>
        <p className="fs-h1">
          Agentes
          <span className="fs-btn fs-btn--soft">
            <NavIcon name="sparkles" /> Con ayuda
          </span>
          <span className="fs-btn fs-btn--primary">+ Nuevo</span>
        </p>
        <div className="fs-card fs-agent">
          <b>
            <i className="fs-dot" /> Sofía
          </b>
          <span>Responde sola con tu catálogo y tu agenda</span>
          <span className="fs-tags">
            <span className="fs-tag">WhatsApp Ventas</span>
            <span className="fs-tag">Principal</span>
          </span>
        </div>
        <div className="fs-card fs-agent">
          <b>
            <NavIcon name="sparkles" /> Revisión de chats
          </b>
          <span>La IA revisa lo que atendió tu agente</span>
        </div>
      </section>
      <section className="fs-drawer" style={box(72, 0, 40, 70)}>
        <header>
          <b>
            <NavIcon name="flask" /> Probar agente
          </b>
          <span>Sofía · no se envía nada real</span>
        </header>
        <p className="fs-seg fs-seg--tabs">
          <span className="is-on">Escribir yo</span>
          <span>Simular clientes</span>
        </p>
        <div className="fs-thread" style={box(0, 17, 40, 43)}>
          <p className="fs-bub fs-bub--out fs-in" style={t(3.2)}>
            {ask}
          </p>
          <div className="fs-reply fs-reply--start">
            <p className="fs-bub fs-bub--in fs-dots fs-show" style={t(3.5, {}, 1.3)}>
              <Dots />
            </p>
            <p className="fs-bub fs-bub--in fs-in" style={t(4.8)}>
              El departamento de 2 dormitorios en San Isidro Park cuesta desde USD 105,000 (incluye un estacionamiento) y la cuota inicial es del 10 %. ¿Quieres que agende una visita con un asesor?
            </p>
          </div>
        </div>
        <p className="fs-compose" style={box(1.6, 62.2, 28.4)}>
          <Swap
            at={3.2}
            from={
              <span className="fs-type" style={t(0.6, {}, 2)}>
                {ask}
              </span>
            }
            to={<span className="fs-ph">Escribe un mensaje de prueba…</span>}
          />
        </p>
        <span className="fs-btn fs-btn--primary fs-send" style={box(31, 62.2, 7.4)}>
          Enviar
        </span>
      </section>
      <Pointer clicks={[[106.7, 64.3, 3.1]]} />
    </Shell>
  );
}

// ── Embudo: una oportunidad pasa de Contactado a Calificado ──
type Deal = [title: string, who: string, from: string, amount?: string];
const STAGES: [string, ReactNode, ReactNode, Deal[]][] = [
  [
    "Nuevo",
    "5",
    "",
    [
      ["Residencial Surco · Iván", "Iván Flores", "Facebook"],
      ["Torre Miraflores · Camila", "Camila Soto", "Formulario web"],
      ["Torre Miraflores · Natalia", "Natalia Ruiz", "Facebook"],
    ],
  ],
  ["Contactado", <Swap key="n" at={4} from="5" to="4" />, "", [["San Isidro Park · Inés", "Inés Cabrera", "Instagram"]]],
  [
    "Calificado",
    <Swap key="n" at={4} from="6" to="7" />,
    <Swap key="a" at={4} from="755.000 US$" to="848.000 US$" />,
    [
      ["Residencial Surco, 1 dorm.", "Andrés Castillo", "Facebook", "89.000 US$"],
      ["Residencial Surco, 2 dorm.", "Hugo Romero", "Facebook", "93.000 US$"],
    ],
  ],
  [
    "Visita agendada",
    "4",
    "494.000 US$",
    [
      ["San Isidro Park, 2 dorm.", "Lucía Torres", "Instagram", "105.000 US$"],
      ["San Isidro Park, 3 dorm.", "Gabriela Núñez", "Referido", "156.000 US$"],
      ["Torre Miraflores, penthouse", "Fernando Rojas", "Facebook", "132.000 US$"],
    ],
  ],
];

function DealCard({ deal, className = "" }: { deal: Deal; className?: string }) {
  const [title, who, from, amount] = deal;
  return (
    <div className={`fs-deal ${className}`}>
      <b>{title}</b>
      <span>{who}</span>
      <span className="fs-deal__f">
        <i className="fs-dot fs-dot--dim" /> {from}
        {amount && <em>{amount}</em>}
      </span>
    </div>
  );
}

function Embudo() {
  return (
    <Shell active="Pipeline" title="Pipeline" sub="Embudo de ventas">
      <p className="fs-h1" style={box(21.5, 7.4, 89)}>
        Embudo <small>· Ventas departamentos</small>
        <span className="fs-btn fs-btn--primary">+ Nueva oportunidad</span>
      </p>
      {STAGES.map(([name, count, amount, deals], i) => (
        <section key={name} className="fs-col" style={box(21.5 + i * 22.75, 13.4, 21.25, 56.6)}>
          <p className="fs-col__h">
            <b>{name}</b>
            <span>{count}</span>
            <em>{amount}</em>
          </p>
          {deals.map((d) => (
            <DealCard key={d[0]} deal={d} />
          ))}
          {/* La que se mueve ya está dibujada donde termina; su animación la trae desde la otra columna. */}
          {i === 1 && <DealCard deal={["Residencial Surco · Martín", "Martín Cueva", "Facebook"]} className="fs-deal--up" />}
          {i === 2 && <DealCard deal={["Torre Miraflores · Óscar", "Óscar Medina", "Formulario web", "93.000 US$"]} className="fs-deal--drag" />}
        </section>
      ))}
      <Pointer
        clicks={[
          [55, 34.5, 1.8],
          [77.7, 44.6, 3.9],
        ]}
      />
    </Shell>
  );
}

// ── Flujos: un seguimiento armado con bloques, y se prueba sin que le llegue nada a un cliente ──
function Flujos() {
  return (
    <Shell active="Flujos" title="Flujos" sub="Automatiza conversaciones paso a paso">
      <section className="fs-blocks" style={box(19, 5.6, 20, 64.4)}>
        <span className="fs-nav__g">Mensajes</span>
        {(
          [
            ["send", "Enviar mensaje"],
            ["buttons", "Botones"],
            ["rows", "Lista de opciones"],
            ["note", "Preguntar y guardar"],
            ["template", "Enviar plantilla"],
          ] as [IconName, string][]
        ).map(([icon, label]) => (
          <span key={label} className="fs-block">
            <NavIcon name={icon} /> {label}
          </span>
        ))}
        <span className="fs-nav__g">Lógica</span>
        {(
          [
            ["branch", "Condición"],
            ["clock", "Esperar"],
            ["bot", "Pasar a agente IA"],
          ] as [IconName, string][]
        ).map(([icon, label]) => (
          <span key={label} className="fs-block">
            <NavIcon name={icon} /> {label}
          </span>
        ))}
      </section>
      <section className="fs-canvas" style={box(39, 5.6, 73, 64.4)}>
        <p className="fs-canvas__bar">
          <b>Seguimiento de propuestas</b>
          <span className="fs-tag">1 disparador</span>
          <span className="fs-tag fs-tag--ok">Activo</span>
          <span className="fs-btn fs-btn--soft">
            <NavIcon name="play" /> Probar
          </span>
        </p>
        <svg className="fs-wires" viewBox="0 0 730 644" preserveAspectRatio="none" aria-hidden="true">
          <path d="M300 152 V 196" pathLength={1} style={t(0.8)} />
          <path d="M300 252 V 290" pathLength={1} style={t(1.6)} />
          <path d="M220 478 C 220 500, 120 500, 120 522" pathLength={1} style={t(2.7)} />
          <path d="M380 478 C 380 500, 340 500, 340 522" pathLength={1} style={t(3.2)} />
        </svg>
        <div className="fs-node fs-in" style={t(0.3, box(19, 9.6, 22))}>
          <b>
            <NavIcon name="zap" /> Disparador
          </b>
          <span>Se envió una propuesta</span>
        </div>
        <div className="fs-node fs-in" style={t(1, box(19, 19.6, 22))}>
          <b>
            <NavIcon name="clock" /> Esperar
          </b>
          <span>2 días</span>
        </div>
        <div className="fs-node fs-in" style={t(1.8, box(16, 29, 28))}>
          <b>
            <NavIcon name="buttons" /> Botones
          </b>
          <span>Hola {"{{nombre}}"}, ¿pudiste revisar la propuesta de tu departamento?</span>
          <span className="fs-opt">Agendar una visita</span>
          <span className="fs-opt">Tengo una duda</span>
          <span className="fs-opt fs-opt--dim">si no responde · 1 día</span>
        </div>
        <div className="fs-node fs-in" style={t(2.9, box(2, 52.2, 20))}>
          <b>
            <NavIcon name="bot" /> Acción
          </b>
          <span>Pasar a agente IA</span>
        </div>
        <div className="fs-node fs-in" style={t(3.4, box(24, 52.2, 20))}>
          <b>
            <NavIcon name="user" /> Acción
          </b>
          <span>Pasar a una persona</span>
        </div>
        <aside className="fs-sim fs-in" style={t(4.8, box(45.5, 8, 26, 50))}>
          <header>
            <b>
              <NavIcon name="flask" /> Probar flujo
            </b>
            <span>No le llega nada a ningún cliente</span>
          </header>
          <p className="fs-bub fs-bub--in fs-in" style={t(5.2)}>
            Hola Pablo, ¿pudiste revisar la propuesta de tu departamento?
          </p>
          <p className="fs-sim__opts fs-in" style={t(5.6)}>
            <span>Agendar una visita</span>
            <span>Tengo una duda</span>
          </p>
          <p className="fs-bub fs-bub--out fs-in" style={t(6.6)}>
            Agendar una visita
          </p>
          <p className="fs-sim__note fs-in" style={t(7)}>
            <NavIcon name="bot" /> Pasa al agente de IA
          </p>
        </aside>
      </section>
      <Pointer
        clicks={[
          [106.3, 8.5, 4.5],
          [97.3, 29.4, 6.3],
        ]}
      />
    </Shell>
  );
}

// ── Panel: cuánto se vendió y qué anuncio trajo esas ventas ──
const KPIS: [IconName, string, string, string, string?][] = [
  ["inbox", "Conversaciones", "33", "nuevas", "mist"],
  ["trophy", "Ventas ganadas", "844 mil US$", "6 oportunidades", "lime"],
  ["clock", "Primera respuesta", "40 s", "mediana", "sea"],
  ["user", "Leads nuevos", "33", "este mes"],
  ["bot", "Respondido por IA", "52 %", "de las respuestas"],
  ["target", "Tasa de cierre", "60 %", "ganadas / cerradas"],
];
const ADS: [string, string, string, string, string][] = [
  ["Torre Miraflores · Estrena en 2027", "6", "1", "128.000,00 US$", "17 %"],
  ["Residencial Surco · Desde USD 85,000", "10", "0", "—", "0 %"],
];

function PanelBody({ live = true }: { live?: boolean }) {
  const cls = live ? "fs-in" : "";
  return (
    <>
      <p className="fs-h1" style={box(21.5, 7.6, 89)}>
        Panel <small>· Últimos 30 días, comparado con los 30 anteriores</small>
        {live && <span className="fs-alert">14 clientes esperando respuesta</span>}
      </p>
      {KPIS.map(([icon, label, value, foot, tone], i) => (
        <div key={label} className={`fs-kpi ${cls}${tone ? ` fs-kpi--${tone}` : ""}`} style={t(0.2 + i * 0.16, box(21.5 + i * 15, 14.6, 14, 10.4))}>
          <span>
            <NavIcon name={icon} /> {label}
          </span>
          <b>{value}</b>
          <small>{foot}</small>
        </div>
      ))}
      <div className={`fs-card fs-chart ${cls}`} style={t(1.2, box(21.5, 27, 89, 20.4))}>
        <b>
          <NavIcon name="inbox" /> Actividad
        </b>
        <span>Conversaciones nuevas y mensajes de clientes por día</span>
        <svg viewBox="0 0 860 120" preserveAspectRatio="none" aria-hidden="true">
          <path className="fs-line" d="M0 112 L40 104 L80 104 L120 114 L165 100 L205 112 L250 84 L290 96 L335 106 L375 88 L420 104 L460 82 L500 96 L545 96 L585 112 L625 98 L670 92 L710 76 L750 98 L790 86 L830 100 L860 20" pathLength={1} style={t(1.6)} />
          <path className="fs-line fs-line--b" d="M0 114 L80 108 L120 116 L165 106 L250 90 L335 112 L375 100 L420 110 L460 96 L545 104 L585 116 L670 100 L710 92 L750 104 L830 108 L860 60" pathLength={1} style={t(1.9)} />
        </svg>
      </div>
    </>
  );
}

function Panel() {
  return (
    <Shell active="Panel" title="Panel" sub="Cómo va tu negocio">
      <PanelBody />
      <div className="fs-card fs-table fs-in" style={t(3.4, box(21.5, 49.4, 89, 19.4))}>
        <b>
          <NavIcon name="megaphone" /> Ventas por anuncio
        </b>
        <p className="fs-tr fs-tr--h">
          <span>Anuncio</span>
          <span>Chats</span>
          <span>Ventas</span>
          <span>Vendido</span>
          <span>Compran</span>
        </p>
        {ADS.map(([name, chats, sales, sold, rate], i) => (
          <p key={name} className={`fs-tr fs-in${i === 0 ? " fs-tr--hot" : ""}`} style={t(3.9 + i * 0.4)}>
            <span>
              {name}
              {i === 0 && (
                <em className="fs-in" style={t(5.5)}>
                  el que mejor convierte
                </em>
              )}
            </span>
            <span>{chats}</span>
            <span>{sales}</span>
            <span>{sold}</span>
            <span>{rate}</span>
          </p>
        ))}
      </div>
      <Pointer clicks={[]} />
    </Shell>
  );
}

// ── Copiloto: se le pregunta a quién escribir hoy y responde con los datos de la cuenta ──
const TODAY: [string, string][] = [
  ["Andrés Castillo", "espera hace 36 h; pregunta por el estacionamiento. Oportunidad de 89.000 USD."],
  ["Natalia Ruiz", "pregunta si el departamento en Miraflores sigue disponible. Oportunidad nueva."],
  ["Hugo Romero", "quiere ir a ver el departamento hoy en la tarde. Oportunidad de 93.000 USD."],
  ["Lucía Torres", "confirma la visita del sábado a las 11. Oportunidad de 105.000 USD."],
];

function Copiloto() {
  return (
    <Shell active="Panel" title="Panel" sub="Cómo va tu negocio">
      <div className="fs-dim">
        <PanelBody live={false} />
      </div>
      <section className="fs-drawer" style={box(72, 0, 40, 70)}>
        <header>
          <b>
            <NavIcon name="sparkles" /> Copiloto
          </b>
          <span>Propone y tú confirmas. Nunca envía mensajes</span>
        </header>
        <div className="fs-try fs-out" style={t(1.6, box(1.6, 10.4, 36.8))}>
          <span>Prueba con</span>
          <span className="fs-opt">¿A quién hay que escribirle hoy?</span>
          <span className="fs-opt">¿Cómo va el equipo este mes?</span>
          <span className="fs-opt">¿Hubo algún problema esta semana?</span>
        </div>
        <div className="fs-thread" style={box(0, 9.6, 40, 51)}>
          <p className="fs-bub fs-bub--out fs-in" style={t(1.7)}>
            ¿A quién hay que escribirle hoy?
          </p>
          <div className="fs-reply fs-reply--start">
            <p className="fs-bub fs-bub--in fs-dots fs-show" style={t(2, {}, 1.2)}>
              <Dots />
            </p>
            <div className="fs-answer">
              <p className="fs-in" style={t(3.2)}>
                Estos cuatro primero: son los que más llevan esperando.
              </p>
              <ol>
                {TODAY.map(([name, why], i) => (
                  <li key={name} className="fs-in" style={t(3.7 + i * 0.5)}>
                    <b>{name}</b>, {why} <u>Ver chat</u>
                  </li>
                ))}
              </ol>
              <p className="fs-consulted fs-in" style={t(5.9)}>
                Consultó <span className="fs-tag">Qué atender hoy</span>
              </p>
            </div>
          </div>
        </div>
        <p className="fs-compose" style={box(1.6, 62.2, 36.8)}>
          <span className="fs-ph">Pregunta lo que quieras…</span>
          <NavIcon name="send" />
        </p>
      </section>
      <Pointer clicks={[[92, 15.9, 1.45]]} />
    </Shell>
  );
}

// ── Anuncios: «Ventas por anuncio» del Panel, entera. El anuncio que más chats trae no es el que más vende ──
const AD_TOTALS: [string, string, string?][] = [
  ["Chats de anuncios", "47"],
  ["Potenciales", "14", "30 %"],
  ["Ventas", "4", "9 %"],
  ["Vendido", "459.000,00 US$"],
];
/** La foto del anuncio (como la miniatura que manda Meta): /landing/anuncios/anuncio-<nombre>-mini.webp. Son de demostración. */
const adThumb = (name: string) => `/landing/anuncios/anuncio-${name}-mini.webp`;
/** Anuncio, chats, potenciales, ventas, vendido, cuántos compran de cada 100 y su foto. */
const AD_ROWS: [string, string, string, string, string, string, string][] = [
  ["Residencial Surco · Desde USD 85,000", "19", "5", "1", "85.000,00 US$", "5 %", "surco"],
  ["Torre Miraflores · Estrena en 2027", "12", "6", "2", "256.000,00 US$", "17 %", "miraflores"],
  ["Casa de playa · Preventa", "9", "1", "0", "—", "0 %", "playa"],
  ["Lofts Barranco · Últimas unidades", "7", "2", "1", "118.000,00 US$", "14 %", "barranco"],
];
const AD_BEST = 1;

function Anuncios() {
  return (
    <Shell active="Panel" title="Panel" sub="Cómo va tu negocio">
      <p className="fs-h1" style={box(21.5, 7.6, 89)}>
        Panel <small>· Últimos 30 días</small>
      </p>
      <div className="fs-card fs-table fs-ads" style={box(21.5, 13.6, 89)}>
        <b>
          <NavIcon name="megaphone" /> Ventas por anuncio
        </b>
        <span className="fs-ads__sub">Los clientes que escribieron desde un anuncio de Meta y lo que pasó después con ellos.</span>
        <div className="fs-ads__totals">
          {AD_TOTALS.map(([label, value, rate], i) => (
            <div key={label} className="fs-kpi fs-in" style={t(0.3 + i * 0.18)}>
              <span>{label}</span>
              <b>{value}</b>
              {rate && <small>{rate}</small>}
            </div>
          ))}
        </div>
        <p className="fs-ads__meta fs-in" style={t(6.2)}>
          <NavIcon name="check" /> 14 clientes se avisaron a Meta como lead o venta: tus campañas aprenden a buscar más como ellos.
        </p>
        <p className="fs-tr fs-tr--6 fs-tr--h">
          <span>Anuncio</span>
          <span>Chats</span>
          <span>Potenciales</span>
          <span>Ventas</span>
          <span>Vendido</span>
          <span>Compran</span>
        </p>
        {AD_ROWS.map(([name, chats, leads, sales, sold, rate, img], i) => (
          <p key={name} className={`fs-tr fs-tr--6 fs-in${i === AD_BEST ? " fs-tr--hot" : ""}`} style={t(1.6 + i * 0.45)}>
            <span>
              <i className="fs-ads__thumb">
                <img src={adThumb(img)} alt="" width={160} height={160} loading="lazy" decoding="async" />
              </i>
              <span>{name}</span>
              {i === AD_BEST && (
                <em className="fs-in" style={t(5.5)}>
                  el que mejor convierte
                </em>
              )}
            </span>
            <span>{chats}</span>
            <span>{leads}</span>
            <span>{sales}</span>
            <span>{sold}</span>
            <span>{rate}</span>
          </p>
        ))}
        <p className="fs-tr fs-tr--6 fs-tr--none fs-in" style={t(3.5)}>
          <span>
            <span>Sin anuncio</span>
          </span>
          <span>14</span>
          <span>4</span>
          <span>1</span>
          <span>93.000,00 US$</span>
          <span>7 %</span>
        </p>
      </div>
      <Pointer clicks={[]} />
    </Shell>
  );
}

// ── El chat que llega de un anuncio: trae su tarjeta, el cliente escribe solo «info» y el agente ya sabe de qué ──
function AnuncioChat() {
  return (
    <Shell active="Bandeja" title="Bandeja" sub="Conversaciones en tiempo real">
      <section className="fs-list" style={box(19, 5.6, 32, 64.4)}>
        <p className="fs-list__h">
          <b>Conversaciones</b> · 26 · <em>14 sin responder</em>
          <span className="fs-live">En vivo</span>
        </p>
        <p className="fs-field">
          <NavIcon name="search" /> Buscar por nombre o teléfono
        </p>
        <p className="fs-chips">
          <span className="is-on">Todas</span>
          <span>Sin asignar</span>
          <span>Mías</span>
        </p>
        {CHATS.map(([ini, name, text, wait, ad], i) => (
          <div key={name} className={`fs-row${i === 0 ? " is-on" : ""}`}>
            <i className="fs-av">{ini}</i>
            <div>
              <b>{name}</b>
              <span>{i === 0 ? "Info por favor" : text}</span>
              <span className="fs-tags">
                <span className={`fs-tag${OWNERS[i] === "Sin asignar" || i === 0 ? " fs-tag--warn" : ""}`}>{i === 0 ? "Sin asignar" : OWNERS[i]}</span>
                {ad && <span className="fs-tag fs-tag--ad">{ad}</span>}
              </span>
            </div>
            <span className="fs-wait">{i === 0 ? "ahora" : wait}</span>
          </div>
        ))}
      </section>
      <section className="fs-chat" style={box(51, 5.6, 61, 64.4)}>
        <header className="fs-chat__h">
          <i className="fs-av fs-av--lg">PC</i>
          <div>
            <b>Pablo Chávez</b>
            <span>+51 991 142 542</span>
          </div>
        </header>
        <div className="fs-seg" style={box(23, 1.9, 22.5)}>
          <span>Off</span>
          <span>Copilot</span>
          <span className="is-on">Autopilot</span>
        </div>
        <div className="fs-select" style={box(46.8, 1.9, 12.6)}>
          Sin asignar
          <NavIcon name="chevron-down" />
        </div>
        <div className="fs-thread" style={box(0, 9.2, 61, 47)}>
          <span className="fs-day">Viernes, 4 de diciembre</span>
          <div className="fs-bub fs-bub--in fs-in" style={t(0.5)}>
            {/* La tarjeta del anuncio, como en la bandeja: encima de lo que escribió el cliente. */}
            <span className="fs-adref">
              <i>
                <img src={adThumb("surco")} alt="" width={160} height={160} loading="lazy" decoding="async" />
              </i>
              <span>
                <em>Desde un anuncio de Meta</em>
                <b>Residencial Surco · Desde USD 85,000</b>
                <span>Departamentos de 1 a 3 dormitorios, con entrega inmediata.</span>
                <u>Ver anuncio</u>
              </span>
            </span>
            Info por favor<time>11:18</time>
          </div>
          <div className="fs-reply">
            <p className="fs-bub fs-bub--out fs-dots fs-show" style={t(2.2, {}, 1.4)}>
              <Dots />
            </p>
            <p className="fs-bub fs-bub--out fs-in" style={t(3.6)}>
              ¡Hola, Pablo! Residencial Surco tiene departamentos de 1 a 3 dormitorios desde USD 85,000. ¿Para cuántas personas lo buscas?
              <time>11:18 · IA ✓✓</time>
            </p>
          </div>
        </div>
        <p className="fs-compose" style={box(1.6, 58.4, 57.8)}>
          <span className="fs-ph">Escribe un mensaje…</span>
          <NavIcon name="send" />
        </p>
      </section>
      <Pointer clicks={[]} />
    </Shell>
  );
}

const SCENES: Record<SceneName, () => ReactNode> = {
  bandeja: Bandeja,
  agente: Agente,
  embudo: Embudo,
  flujos: Flujos,
  panel: Panel,
  copiloto: Copiloto,
  anuncios: Anuncios,
  anunciochat: AnuncioChat,
};

/** Una escena, por su nombre. Va dentro de un contenedor con ancho (ver .fs en landing.css). */
export function FeatureScene({ name }: { name: SceneName }) {
  const Scene = SCENES[name];
  return (
    <div className={`fs-stage fs-s-${name}`}>
      <Scene />
    </div>
  );
}
