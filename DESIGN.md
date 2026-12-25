---
name: Driony
colors:
  petrol: "#0b3a45"
  petrol-night: "#07303a"
  petrol-deep: "#06272f"
  lemon: "#e2f80d"
  lemon-hover: "#edff45"
  lemon-press: "#cfe500"
  lemon-ink: "#0b3a45"
  mist: "#e3edec"
  mist-bg: "#edf4f3"
  aqua: "#86dfe2"
  aqua-ink: "#0a6672"
  smoke: "#a5c4c7"
  whatsapp: "#25d366"
  positive: "#7ee2a8"
  warning: "#f6c274"
  danger: "#ffa5ae"
  line: "#1c5462"
  line-light: "#cfdddb"
  bubble-out: "#15545f"
  bubble-in: "#0e424d"
  bubble-out-light: "#eefaa6"
  ink: "#eef6f5"
  muted: "#a9c7ca"
typography:
  display:
    fontFamily: "Gabarito, Hanken Grotesk, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2.4rem, 1.4rem + 3vw, 4.1rem)"
    fontWeight: 600
    lineHeight: 1.02
    letterSpacing: "-0.022em"
  headline:
    fontFamily: "Gabarito, Hanken Grotesk, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(1.95rem, 1.3rem + 2.4vw, 3.1rem)"
    fontWeight: 600
    lineHeight: 1.06
    letterSpacing: "-0.022em"
  title:
    fontFamily: "Gabarito, Hanken Grotesk, ui-sans-serif, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Hanken Grotesk, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "normal"
  label:
    fontFamily: "Hanken Grotesk, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12.5px"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "normal"
  code:
    fontFamily: "JetBrains Mono, ui-monospace, SF Mono, Menlo, Consolas, monospace"
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "normal"
rounded:
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "22px"
  pill: "999px"
  bubble-in: "8px 20px 20px 4px"
  bubble-out: "20px 8px 4px 20px"
  circle: "50%"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
---

# Design System: Driony

## 1. Overview

**Creative North Star: «Conversación»**

El hueco de la D del logo es un globo de chat con cola y una estrella dentro. De ahí
sale todo: **el cliente pregunta en un globo y Driony contesta en lima**. La misma
idea vive en la tarjeta (pregunta en una cara, respuesta en la otra), en el muro de
un stand, en una publicación, en la portada de la web y en la bandeja.

Desde el 2026-11-24 sustituye a «Noir telemetría» (negro, lima, cian neón, 0 px,
bisel, rejilla y letra mono), que se leía cyberpunk y no funcionaba en papelería,
stands ni publicaciones. La aplicación fuera de pantalla está en
`Documentos/Driony marca`.

La **landing** alterna secciones en petróleo, niebla y blanco y sigue **el estilo grande**
de las piezas impresas: una forma enorme cortada por el borde, dos colores y pocas palabras.
El globo lima del titular sale por la cabecera y por la derecha; el del cierre, por la
izquierda. El **panel** es denso
pero legible: los mismos colores, superficies planas con filete y esquinas suaves.

**Key Characteristics:**
- Petróleo de fondo y de tinta; lima para lo que se pulsa y para lo que Driony responde.
- El globo del logo: una esquina chica, las otras grandes y la cola. Es la forma firma.
- Gabarito titula (se parece a las letras del logo), Hanken trabaja, JetBrains Mono solo es código.
- Esquinas siempre de las fichas `--r-*`. Superficies planas: ni bisel, ni rejilla, ni halos.
- Claro y oscuro con las mismas reglas. Sin elegir, oscuro.
- Estados siempre explícitos (color + icono o palabra), nunca solo color.

## 2. Colors

Los nombres de las fichas CSS `--noir`, `--cyan` y `--smoke` son de la marca anterior y
se quedan (miles de usos): hoy valen petróleo, aguamarina y niebla.

### Primary
- **Lima** (#e2f80d): el botón principal, lo elegido, el ítem activo del menú, el foco en
  oscuro y la respuesta de Driony en la landing. 10,4:1 con petróleo encima.
  Hover #edff45, `:active` #cfe500.
- **Petróleo** (#0b3a45): la tinta sobre lima y en claro, el panel en oscuro y las
  secciones oscuras de la landing. Blanco encima, 12,3:1.

### Secondary
- **Aguamarina** (#86dfe2; en claro #0a6672 como texto): datos, presencia y lo que está en
  marcha. Primera serie de los gráficos, IA activa, botón suave. **Nunca para actuar.**
- **Niebla** (#e3edec, fondo claro #edf4f3; en oscuro, el texto secundario #a9c7ca): los
  neutros y el globo del cliente.

### Tertiary (estados)
- **Verde** (#7ee2a8 / claro #0a6b3d), **Ámbar** (#f6c274 / #845000) y **Rojo** (#ffa5ae /
  #b3122f). El **verde WhatsApp** (#25d366) solo dice «esto es WhatsApp».

### Neutral
- Oscuro: lienzo #07303a, panel #0b3a45, barra lateral #06272f, filete #1c5462, texto #eef6f5.
- Claro: lienzo #edf4f3, panel #ffffff, filete #cfdddb, texto #0b3a45, secundario #3f626a.

### Named Rules
**La Regla de la Respuesta.** La lima en bloque solo aparece cuando Driony contesta: los
globos con los que responde el agente en el hero y el globo gigante del cierre de la landing. En noviembre se quitaron
los bloques lima porque saturaban; no vuelven en ningún otro sitio.

**La Regla de la Tinta Petróleo.** Sobre lima se escribe en petróleo, nunca en blanco.

**La Regla del Lavado Bajo.** Lima translúcida sobre petróleo se vuelve oliva: solo se usa
como lavado de selección al 10 % (34 % en claro). Un primario desactivado va en Capa 2.

**La Regla Sin Oliva.** En claro, la lima no se oscurece para leerse: como texto va en
petróleo azulado (`--accent-text` #0a5c69) y como línea o foco, en petróleo
(`--accent-edge` #0b3a45).

**La Regla del Bloque Legible.** Dentro de un bloque de color cada tono redefine sus fichas
(`--text`, `--muted`, `--positive`…) para que todo lea a 4,5:1. En la landing lo hacen las
zonas `.lp-petrol` y `.lp-lime`.

**La Regla de la Tinta Automática.** Los colores que elige el usuario llevan encima la tinta
de `readableInk()` (`lib/readable-ink.ts`), nunca una fija.

**La Regla del Estado Doble.** Ningún estado se comunica solo con color.

**La Regla de la Ficha.** Nunca un color suelto en un componente: una ficha,
`rgb(var(--cyan-rgb) / 0.1)` para los tintes o `light-dark(claro, oscuro)`. Lo vigila
`test:theme`.

### Claro y oscuro
Cookie `driony_theme` (`lib/theme.ts`): Claro, Oscuro o Automático. La landing usa las mismas
fichas bajo `.lp`; las zonas en petróleo y en lima son iguales en los dos.

## 3. Typography

**Display:** Gabarito (variable), geométrica y redonda como las letras del logo.
**Body:** Hanken Grotesk (400/500/600/700).
**Mono:** JetBrains Mono, **solo** código, claves y lo que se copia tal cual.

### Hierarchy
- **Display** (600, hasta 5,4rem, 0.98): el titular de la landing, una frase por línea. El
  de precios llega a 6rem.
- **Headline** (600, hasta 3,75rem, 19ch): títulos de sección. El del cierre llega a 5,2rem.
- **Title** (700, 16px): título de página y de tarjeta en la app. Escala fija.
- **Body** (400, 14px, 1.5): la app. En la landing, 17px/1.6 y 54–64ch.
- **Label** (600, 12,5px): etiquetas, cabeceras de tabla y leyendas, en caja normal y con
  cifras tabulares.

### Named Rules
**La Regla de la Caja Normal.** Nada va en mayúsculas por estilo: ni etiquetas, ni grupos del
menú, ni cabeceras. Solo las siglas (CRM, ARM, IA).

**La Regla del Titular Sólido.** Se enfatiza con tamaño y con el globo, nunca con degradado ni
con una palabra de otro color.

**La Regla del Fondo en Degradado.** En las landings (portada y `/empieza`) el fondo de las
secciones de color no es liso: es un campo de la misma paleta. El petróleo se aclara hacia la
aguamarina y se hunde hacia el petróleo noche; la niebla se enciende en aguamarina y se apaga en
blanco, para que las secciones claras se fundan entre sí. El degradado es solo del fondo de la
sección: tarjetas, botones, globos y titulares siguen sólidos, no hay halos alrededor de las
cosas y nunca va lima translúcida sobre petróleo (se vuelve oliva). Entre dos fondos con color
queda una sección lisa para que la página respire. Las fichas son `--glow-*` y `--wash-*` (al
final de `landing.css`). El panel sigue plano.

**La Regla de las Dos Paletas.** El panel tiene dos paletas y cada persona elige la suya, aparte
del tema (vale en claro y en oscuro): «Petróleo», la de la marca, y «Ciruela», con ciruela donde va
el petróleo, rosa donde va la lima y lila donde va la aguamarina. Se nombran por su color, no por
para quién son. Cambian las fichas (`:root[data-palette="ciruela"]` en `globals.css`), nunca los
componentes: por eso en el panel nadie escribe un color de la marca suelto. Los estados (verde,
ámbar, rojo) y el color de cada canal son los mismos en las dos. Las páginas públicas (portada,
precios, anuncios, blog y ayuda) no cambian nunca: son la marca.

**La Regla de la Forma Grande.** Una sola forma enorme por sección, cortada por el borde de la
ventana o de su bloque: el globo, una letra o un número. Para salir de la columna hasta el
borde se usa `--edge`; para alinear con la columna desde un bloque a todo el ancho,
`--edge-in` (en %, no cuenta la barra de scroll).

## 4. Elevation

Plano. Una superficie se separa por tono y filete de 1px; lo que flota lleva
`--shadow-overlay` (filete y una sombra corta). Ni cristal, ni halos, ni luz en los botones.

**La Regla del Radio.** Todo radio sale de una ficha: `--r-sm` 8 (miniaturas, filas pequeñas),
`--r-md` 12 (botones, campos, tarjetas pequeñas), `--r-lg` 16 (tarjetas, diálogos),
`--r-xl` 22 y `--r-pill` (filtros, etiquetas, interruptores). En la landing, botones en
píldora. Los mensajes llevan `--bubble-in-r` y `--bubble-out-r`.

## 5. Components

Carácter: **cercano y preciso**. El hover aviva, la pulsación hunde 1px y el foco enciende un
contorno de 2px.

### El globo (firma)
`.lp-bub` (cliente, cola a la izquierda) y `.lp-bub--out` (Driony, a la derecha) en la landing;
la cola es una máscara SVG (`--tail`) pintada con el color del globo (`--fill`), y el tamaño va
en `--b1`, `--b2` y `--t`. En la bandeja los mensajes usan la misma forma sin cola.

### Buttons
- **Primary:** lima plana, tinta petróleo, peso 600. En la app muchos llevan el fondo inline
  (`background: var(--accent)`); `globals.css` los reconoce y les fuerza la tinta. Dentro de
  un bloque lima se invierte solo (petróleo con blanco).
- **Ghost:** transparente con filete. **Soft:** aguamarina tenue, para lo que ayuda (Copiloto,
  Asistente, Probar). **Danger:** texto y borde rojos.
- **Disabled:** Capa 2 con texto secundario en el primario; 55 % en el resto.

### Chips y filtros
Píldora. Neutro = Capa 3; positivo, ámbar y rojo en sus tenues; etiquetas y fuentes, su color
propio con `readableInk()`. El filtro elegido, lima llena.

### KPI del panel
Tres bloques y el resto en panel: Conversaciones en petróleo (claro) o niebla (oscuro), Ventas
ganadas en lima y Primera respuesta en niebla o petróleo claro. Se pintan con `data-tone`, que
redefine las fichas de dentro. Es la única rejilla de tarjetas con color de fondo.

### Gráficos
Dos series: aguamarina (`--chart-1`) y lima (`--chart-2`). El verde, solo para ventas ganadas.
En «De dónde vienen los leads», cada fuente lleva su símbolo en un círculo chico (`SourceMark`):
la marca del canal si es automática, una etiqueta con el color que eligió la empresa si la creó
ella, y una raya si el contacto no tiene fuente. El nombre siempre va escrito al lado.

### Ventas por anuncio y «Organizar» (Panel)
La tarjeta «Ventas por anuncio» responde antes de enseñar la tabla: tres fichas planas (el que más
vende, el que mejor convierte, chats sin ventas) con el estado en el icono (verde o ámbar) y el texto
en tinta de texto. La tabla se ordena por cualquier variable (título de la columna o «Ordenar por») y
cada persona elige sus columnas; solo la columna del orden lleva barra: 3 px en aguamarina
(`--chart-1`), la parte de la fila frente a la mayor. Nunca dos barras a la vez ni color por puesto.
«Organizar» pone sobre cada bloque una barra punteada con su puesto, antes/después y ocultar; lo
punteado es lo que se está editando. Las cifras de arriba no se mueven. Todo se guarda en el
navegador (`driony.panel.anuncios`, `driony.panel.orden`).

### Aviso con pasos (Plantillas)
Cuando a la cuenta le falta hacer algo fuera de Driony (aceptar las condiciones de la API de
mensajes de marketing de Meta), el aviso va dentro de la pantalla donde afecta, plano y con filete:
icono, título que dice qué falta, un párrafo con la fecha y qué pasa mientras tanto, los pasos
numerados (son una secuencia) y las acciones. El enlace que sale de Driony es un botón suave con
flecha y dice que abre otra pestaña; comprobar es un botón fantasma; posponer es texto tenue, no un
botón. Con la fecha a 60 días o menos pasa a ámbar con icono de alerta, el título cuenta los días y
deja de poder posponerse. Solo lo ve quien administra. En el celular los botones van a todo el ancho
y con 44 px de alto.

### Campos
Fondo Campo, filete `--field-border`, `--r-md`, sin sombra. Foco: borde y anillo de 3px en
`--accent-soft`. El select lleva su flecha y su lista es opaca.

### Bandeja: por dónde llegó
Cada chat lleva en la esquina de su avatar un círculo con la marca de por dónde llegó el cliente
(`OriginBadge`), como en la demo de la portada: WhatsApp, Instagram, Messenger o TikTok en su
color (`--ch-*`), megáfono si el chat viene de un anuncio y plantilla si llenó un formulario de
Meta. El robot del piloto automático va en la esquina de arriba. La regla está en `chatOrigin()`.

### Navegación
Barra lateral con grupos en 12px sin mayúsculas. Activo = lima llena con tinta petróleo; su
insignia se invierte. Alrededor del avatar va el consumo de IA del mes en un anillo de 2px
(aguamarina, ámbar desde el 80 %, rojo al tope); el botón «Copiloto» va sin anillo, porque gasta
de ese mismo consumo. Un mensaje que el Copiloto propone para el cliente se ve como saldrá (burbuja
de lo enviado) con «Usar en el chat» (soft) y «Copiar» (ghost) debajo. En el celular el menú sale como cajón (portal).

### Correo
Los del sistema (`system-email.ts`): cabecera petróleo, filete lima, tarjeta blanca y botón lima
en píldora. La **vista previa** de los de cada empresa va siempre en claro: así la verá quien lo
reciba.

### Franja de ventana y simulador
La franja de 24 h (`fu-*`) y las conversaciones simuladas (`sim-*`) usan las mismas fichas:
aguamarina dentro de la ventana o en curso, ámbar si pasó a una persona, rojo si falló. Los
mensajes, con la forma del globo.

### Marca
`components/BrandMark.tsx` e `app/icon.svg`: el logo de noviembre de 2026, la «D» en
lima con la chispa dentro y «riony» en minúsculas. Las letras van en `currentColor`
(blanco sobre petróleo, petróleo sobre lima y en claro); la D en lima, salvo sobre lima o
en papel, donde el contenedor pone `--wordmark-mark` en tinta para que no desaparezca. Los
trazados vienen del archivo original recortados a su caja (432 × 122; la D sola,
124 × 122), nunca con el lienzo tamaño carta alrededor. La D sola es el favicon, sobre
una loseta petróleo redondeada para verse en pestañas claras. Se lee como «Driony»
(`role="img"`). El producto se sigue escribiendo «Driony» en el texto corrido.

### Menú del sitio público
`chrome.tsx`. Tres entradas, no más: **Producto** (desplegable: Soluciones, Copiloto, Integraciones
y Cómo funciona, que son secciones de la portada, y la página de anuncios destacada en una ficha
con su megáfono), **Precios** (directo) y **Recursos** (desplegable: Blog, Documentación y
Preguntas frecuentes). A la derecha, tema, «Iniciar sesión» y «Empezar gratis». Antes eran ocho
enlaces sueltos, con «Planes» y «Precios» a la vez. Una página nueva entra en uno de los dos
desplegables; no se añade una cuarta entrada sin quitar otra.

Cada fila de un desplegable lleva icono, nombre y una línea de qué hay detrás. El panel es de la
cabecera (petróleo en los dos temas) y tiene la esquina chica del globo. Se abre al pasar el ratón
o al pulsar; se cierra al salir, con Esc (el foco vuelve al botón), al pulsar fuera o cuando el
foco se va; la flecha abajo entra al primer enlace. La entrada del grupo queda marcada cuando se
está en una de sus páginas o, en la portada, en una de sus secciones. En el celular, los mismos
grupos con su rótulo y todos los enlaces a la vista, sin acordeones.

### Pantallas de acceso
`components/AuthShell.tsx`. Entrar, buscar empresa, crear cuenta, crear empresa y recuperar la
contraseña comparten un marco: a la izquierda el formulario, sin caja, con el logo arriba y el
tema y el idioma en la esquina; a la derecha un panel de marca con la conversación de la portada
(un cliente pregunta de noche, el agente responde en lima), el robot en 3D, la estrella de la IA
en grande y una frase («Mientras no estabas, tu agente siguió respondiendo.» al entrar; «Tu agente
puede atender su primer chat hoy.» al crear cuenta, con lo que se obtiene). El panel va en
petróleo y lima en los dos temas y en las dos paletas, y se esconde por debajo de 900 px: en el
celular manda el formulario. El lado del formulario usa las fichas de la app. Los días de prueba
solo se dicen en el alta de empresa (SaaS), donde existen. La consola del operador no lleva este
marco.

### Portada
La portada va al grano: qué resuelve, cómo se ve resuelto, cuánto tarda en arrancar, cuánto
cuesta y las dudas de siempre. Nada de explicar el producto por dentro: eso vive en `/precios`,
el blog y la documentación.

El hero (`.lp-hh`) es un campo petróleo en degradado, igual en los dos temas. A la izquierda,
el rótulo «CRM tachado → ARM» con su sello, el titular en blanco, una línea de apoyo y los
botones. A la derecha, la conversación de la noche dentro de un celular dibujado
(`HeroPhone.tsx`, el mismo de `/anuncios`): la pregunta del cliente en niebla, «escribiendo…», la
respuesta del agente en lima con la estrella y, debajo, lo que resolvió en una línea. Son tres casos
que se turnan solos, cada uno por un canal; sin animación queda el primero, completo. Al lado
flotan los tres canales y se enciende, en niebla, el del caso en pantalla (la lima queda para la
respuesta). Detrás, la estrella de la IA enorme, en el tono del fondo y cortada por el borde: la
forma grande de la sección. En el celular el teléfono va debajo de los botones.

### Lo que se mueve en la portada
Desde el 24-12-2026 (pedido: «tiene animaciones en la landing principal, la nuestra también
mejórala», con vambe.ai de referencia) cada sección que era solo texto lleva una pieza viva
(`HomeMotion.tsx`). Cada movimiento dice algo del producto; ninguno es adorno suelto:
- **La cinta** (`.lp-asks`), bajo el hero: lo que escriben los clientes de noche, en dos filas que
  pasan en sentidos opuestos. Globos apagados, para no competir con el hero.
- **El recorrido** (`.lp-mini`): una pantallita del panel por frase. Entran tres chats de tres
  canales; el agente escribe y responde; una oportunidad avanza hasta «Ganada»; el Copiloto contesta
  con nombres. Bucles de siete segundos.
- **Se conecta** (`.lp-flow`): los canales a la izquierda, Driony al centro y lo que el negocio ya
  usa a la derecha, encima de sus dos listas. Un pulso recorre cada línea: lo que entra, en tinta;
  lo que sale de Driony, en lima. TikTok va apagado y con línea punteada mientras diga «Pronto». En
  el celular el diagrama va en vertical.
- **Los tres pasos** llevan su icono en 3D junto al número gigante, flotando apenas.

Reglas: todo es CSS (transform, opacity y el trazo de las líneas), sin librerías ni video. Cada
pieza lleva `data-live` y solo corre mientras se ve (`live.ts`); el celular del hero tampoco cambia
de caso fuera de pantalla. Sin JS o con «reducir movimiento» queda quieta en su estado completo.
Las piezas son adorno para lectores de pantalla (`aria-hidden`): lo que dicen está escrito al lado.

### Lo que se mueve en `/empieza`
Mismo día y mismas reglas («y el /empieza también mejóralo»). El chat del hero, encima de la foto,
turna tres leads de empresa en lugar de escribirse una sola vez (`AdHeroChat.tsx`); en el celular
los globos bajan para no tapar la cara. Bajo el hero pasa la misma cinta de la portada. Las cuatro
etapas (Capta, Atiende, Automatiza, Mide) llevan su icono en 3D encima del filete lima. La
conversación con Claude se escribe sola, pregunta y respuesta por turno, cuando llega a la vista
(espera en pausa mientras no se ve). La implementación lleva el apretón de manos sobre su titular.

### Soluciones
Una pestaña por problema, nombrada por lo que resuelve («Responde al instante», «Cada venta a la
vista»), cada una con su escena del panel: las mismas de `/empieza` (`AdFeatureTabs.tsx`), con
otros rótulos y otro orden. Debajo, un solo botón.

### Las escenas del panel
`FeatureScenes.tsx`. El panel de Driony dibujado en la propia página (trazos y texto, no video ni
imagen), con los colores del panel en oscuro, los nombres y los datos de la empresa de
demostración, y un cursor normal que hace en cada escena lo que haría una persona: encender el
Autopilot, preguntar un precio, arrastrar una oportunidad, probar un flujo. Ocho segundos por
escena; la barra de la pestaña es su reloj. Todo mide en unidades de un lienzo de 112 × 70, así
que se ve nítido a cualquier tamaño; en el celular el lienzo va ampliado y una cámara sigue la
acción. Sin animación queda el final de la escena. Si el panel cambia, se redibuja aquí.

### El recorrido
Cuatro frases, una por pieza del sistema («Te escriben.», «Tu agente responde.», «Todo queda en tu
embudo.», «El Copiloto te dice qué sigue.»): la frase en grande a la izquierda y lo que hay detrás a
la derecha, con filetes entre filas. Sin tarjetas ni números; sobre fondo liso.

### Copiloto
Petróleo en degradado. Arriba, el titular y lo que se le puede preguntar, en globos niebla como
quien escribe; debajo, la escena del Copiloto respondiendo (la misma pieza de las pestañas, con
una sola escena que se repite).

### Se conecta
Dos listas con filetes sobre un lavado: «Donde te escriben» y «Con tu negocio». Cada fila, su icono,
el nombre y una línea. Solo lo que existe hoy; lo que aún no está abierto lleva la píldora «Pronto».

### Cómo funciona
Tres pasos con el número enorme sobre un filete de tinta; lo que tardan, en una etiqueta lima.

### Antes y después (en `/empieza`)
Una conversación en petróleo: «WhatsApp a mano» a la izquierda, «ARM con Driony» a la derecha en
blanco con el visto en lima. Sigue siendo una tabla para lectores de pantalla.

### Planes
Tarjetas blancas (o panel); el recomendado en petróleo con su rótulo en lima. En la portada van
solo el selector de periodo, las cuatro tarjetas y dos enlaces a `/precios`. Las preguntas
tienen su propia sección debajo.

### Cierre
`.lp-end`: petróleo con el globo gigante lima cortado por el borde izquierdo, la cola a la
derecha y el logo abajo.

### Precios
`.lp-phero`: el título de la página en un globo niebla gigante sobre petróleo, cortado por la
cabecera y el borde izquierdo. Sin lima: en esa página el lima es del plan y del cierre.

### Anuncios (`/anuncios`)
`AdsPage.tsx`, de la familia de la portada (lleva `lp-home`): el mismo hero, con el anuncio
publicado y, delante, un celular con ese chat en la bandeja (`AdHeroPhone`, tres casos que se
turnan); debajo, dos escenas del panel en pestañas («Ventas por anuncio», entera, y el chat que
llega con la tarjeta de su anuncio) y las tres respuestas en filas como «El recorrido»; cuatro
pasos; lo que incluye, en dos listas con filetes como «Se conecta»; una frase en petróleo con la
foto del equipo; preguntas y el cierre de siempre. La acción principal es «Agenda una demo» (va al
formulario de `/empieza`). Solo promete lo que el producto hace hoy con anuncios de Meta: ni
Google ni TikTok, ni crear campañas, ni gasto o retorno, ni cifras de clientes.

**Sus recursos** (`public/landing/anuncios`, hechos en Magnific el 24-12-2026, proyecto «Driony ·
Landing», carpeta «Recursos de las landings», con una subcarpeta por tipo):
- **Fotos de anuncios** (`anuncio-*.webp` y su `-mini`): cuatro proyectos inmobiliarios de
  demostración. Van donde el producto enseña la foto del anuncio: la tarjeta del hero, la tabla
  «Ventas por anuncio», la tarjeta del chat y la comparación de la frase. Sin marca de Driony
  encima: son el anuncio de un cliente.
- **Iconos en 3D** (`public/landing/iconos`, con transparencia, componente `Art3d`; los comparte
  la portada): megáfono, diana, globo con la estrella, enchufe, celular, embudo, gráfico, robot,
  apretón de manos, flujo, calendario y lupa. Arcilla mate, en niebla y petróleo, con **una sola pieza en
  lima** cada uno; sirven sobre petróleo y sobre blanco. Uno por respuesta y uno por paso, al lado
  del número gigante: acompañan al texto, no lo reemplazan, y no se repiten en la página. Un icono
  nuevo se pide con el megáfono como referencia de estilo, para que sea de la misma familia.
- **Foto del equipo** (`equipo-marketing.webp`): de la serie documental de `/empieza` (empresa con
  equipo comercial, luz de ventana), en marco de globo; encima, dos anuncios con los números de la
  escena.
- **El celular (`HeroPhone`) y la tarjeta del anuncio se dibujan en la página**, con la foto adentro: el texto
  sale nítido y es el del producto («Desde un anuncio de Meta»). Nunca una captura con texto
  generado.
- **Imagen para compartir** (`public/og-anuncios.png`): la de la portada, con el anuncio, el
  megáfono y el titular de esta página.

### Enlaces (`/links`)
`LinksPage.tsx` y `links.css`: la página que va en la biografía de Instagram en lugar de un
Linktree (24-12-2026). De arriba abajo, centrado: el logo en un disco petróleo noche, «Driony», la
frase del perfil, los iconos (Instagram, la web y WhatsApp) y tres botones en píldora, cada uno con
su miniatura, un título y un renglón: la prueba gratis (el único en lima, con el robot sobre una
loseta petróleo), el WhatsApp de Driony (su verde, que solo dice «esto es WhatsApp») y el
diagnóstico sin costo (el calendario). Arriba a la derecha, compartir.

- Va **siempre en petróleo y lima**, como la cabecera: no sigue el tema ni la paleta. Por eso tiene
  sus propias fichas (`--lk-*`, los valores de `.lp-petrol`) y no carga `landing.css`: es lo
  primero que abre alguien desde el celular, dentro del navegador de Instagram.
- Los tres botones se ven **sin bajar** en un celular de 360 × 640. Un cuarto botón se gana el
  sitio o no entra.
- El punto aguamarina del logo es «disponible» (lo que está en marcha, nunca lima). En Navidad, la
  misma temporada que la nieve (`season.ts`), el logo lleva gorro: es el único rojo de la marca.
- No sale en buscadores ni en el mapa del sitio: repite lo que ya está en la web. El icono de
  Instagram aparece cuando `INSTAGRAM_URL` (`links.ts`) tiene la dirección.

### Diagnóstico (`/diagnostico`)
`DiagnosisPage.tsx`: la página para agendar el diagnóstico sin costo. Sirve para una sola cosa,
así que **el formulario va arriba**, al lado del titular (en el celular, justo debajo) y en un
portátil el botón de enviar se ve sin bajar. Sin menú, como `/empieza`: arriba solo el logo y
«Agendar por WhatsApp». Debajo, lo que se lleva quien agenda (tres renglones con icono), cómo se
agenda en tres pasos numerados (van en orden) junto a la foto del equipo, las preguntas y el globo
del cierre, que vuelve al formulario.

- El formulario es el de `/empieza` en su variante `diagnosis` (`AdRequestForm`): no pregunta
  qué necesitas ni pide correo; pide el día y la franja. Al enviar repite el día pedido y dice que
  la hora se confirma por WhatsApp: **no promete una hora** que nadie ha confirmado.
- El hero es petróleo en los dos temas; dentro, los campos se pintan como en oscuro
  (`color-scheme: dark`) aunque el visitante use el tema claro.
- Iconos nuevos de la familia (`Art3d`): calendario y lupa. Sobre petróleo van en una loseta un
  tono más clara, porque el aro de la lupa es petróleo.
- No dice cuánto dura la sesión ni por dónde es mientras no esté decidido.
- **Imágenes para compartir** (`public/og-links.png` y `public/og-diagnostico.png`): la misma
  composición que la de `/anuncios` (icono, pregunta en niebla y el globo lima con el titular).

## 6. Do's and Don'ts

### Do:
- **Do** usar lima para actuar, para lo elegido y para la respuesta, con tinta petróleo encima.
- **Do** redefinir las fichas dentro de un bloque de color y medir el contraste.
- **Do** pasar los colores que elige el usuario por `readableInk()`.
- **Do** comunicar todo estado con color **+** icono o palabra.
- **Do** pintar **lleno** lo que avisa de un chat sin responder (`--await` con `--await-ink`): la
  franja de la fila, la etiqueta del tiempo de espera y el aviso del panel. El ámbar translúcido
  sobre petróleo se vuelve gris.
- **Do** texto de cuerpo a ≥4,5:1 en los dos temas; los campos vacíos también.
- **Do** iconos SVG de línea (18px, trazo 1.75); los emojis solo dentro de los mensajes.
- **Do** respetar `prefers-reduced-motion` y mover con el scroll desde CSS
  (`animation-timeline`), con el observador de JS solo como respaldo.
- **Do** explicar la landing con producto real (capturas y la demo).
- **Do** montar con portal lo `position: fixed` que nazca dentro de algo con `overflow`.

### Don't:
- **Don't** volver a lo cyberpunk: negro puro, cian neón, rejilla, bisel, crucetas «[ + ]»,
  hexágonos, halos ni letra mono de adorno.
- **Don't** poner más bloques lima que el titular y el cierre.
- **Don't** escribir en blanco sobre lima ni en lima sobre blanco.
- **Don't** usar lima oscurecida (oliva) ni lima translúcida por encima del lavado.
- **Don't** usar un radio que no sea de las fichas.
- **Don't** caer en **SaaS genérico de plantilla**, en lo **colorido/infantil** ni en lo
  **corporativo frío**.
- **Don't** usar mayúsculas de estilo ni rótulos sobre los títulos.
- **Don't** usar el verde ni la aguamarina para actuar.
- **Don't** animar propiedades de layout; las transiciones son de 120–250 ms y comunican estado.
