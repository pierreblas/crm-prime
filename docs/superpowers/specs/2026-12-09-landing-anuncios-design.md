# Landing de anuncios y tabla de publicidad

Fecha: 2026-12-09 · Estado: aprobado por el usuario el 2026-12-09 («Sí, adelante»)

## Para qué

El dueño de Driony va a poner anuncios en Meta (Instagram y Facebook) para conseguir empresas. Hoy no tiene adónde mandarlos ni cómo medirlos:

- driony.com es la portada general: larga, con menú, precios y blog. Nada pensado para quien llega desde un anuncio.
- El registro no guarda de dónde vino cada empresa: no hay forma de saber qué anuncio trajo qué cuenta.
- La web no tiene el píxel de Meta: Meta no sabe quién se registró y no puede optimizar los anuncios.

Pedido del usuario: «elaboremos una landing para publicidad, prepara también una tabla para recibir datos de publicidad, UTMs y eso».

## Lo que decidió el usuario

1. Quien llega del anuncio puede **crear su cuenta gratis** o **dejar sus datos en un formulario** para que lo contacten por la **implementación** o para **agendar una reunión**.
2. Las solicitudes se ven en el **admin de Driony** (pestaña «Publicidad», junto con las cuentas creadas) **y entran a su CRM** de Driony como oportunidad.
3. Los anuncios van en **Meta** (Instagram y Facebook): píxel de Meta.
4. **Página nueva y corta, sin menú** (driony.com/empieza), en lugar de usar la portada o meter el registro dentro de la página.
5. La implementación va **«a cotizar»**, sin precio en la página. Incluye lo que propuso Claude y el usuario aceptó: conectar su número (y seguir usando WhatsApp en el celular), armar el agente con su catálogo y sus preguntas frecuentes, los flujos de seguimiento y capacitar a su equipo.

## Objetivos

- Una página que convierta a quien llega desde un anuncio, sobre todo en el celular.
- Saber, por cada cuenta creada y cada solicitud, de qué red, campaña y anuncio vino.
- Que Meta reciba las conversiones (cuenta creada y solicitud enviada) para optimizar.
- Que cada solicitud llegue a donde el usuario ya trabaja (su CRM) y se pueda atender por WhatsApp.

## Lo que no se hace ahora

- La API de conversiones de Meta desde el servidor. Se deja preparada (cada conversión guarda su id de evento) para una segunda etapa; pide un token de Meta en el servidor.
- Horas libres reales en la página para la reunión. La persona elige día y franja; el agente o el equipo confirma por WhatsApp.
- Varias landings por rubro, pruebas A/B y píxeles de TikTok o Google.
- Aviso de cookies emergente. La política de privacidad explica el píxel y la cookie de UTMs.

## Lo que sería un fracaso aunque funcione

- Una página que parezca plantilla de SaaS genérico, o que prometa lo que Driony no hace.
- Una página pesada que tarde en abrir en el celular desde Instagram.
- Medir dentro del panel de las empresas: el píxel va solo en las páginas públicas y en el registro, nunca donde hay datos de los clientes de nuestros clientes.
- Perder la solicitud de alguien porque el CRM no estaba configurado.

## Cómo se arma

### Formas que se consideraron

| | Qué es | A favor | En contra |
|---|---|---|---|
| **A. Página nueva sin menú (elegida)** | `/empieza`, corta; «Prueba gratis» lleva al registro de siempre y «Quiero que me lo implementen» baja al formulario | Mensaje enfocado, pocas salidas, rápida | Una página más que mantener |
| B. Usar la portada | Los anuncios van a driony.com y se le agrega el formulario | Lo más rápido | Larga, con menú: más salidas antes de convertir |
| C. Página nueva con el registro dentro | Como A, con los 3 pasos del registro en la misma página | Un clic menos | Página pesada, registro apretado, dos lugares que mantener |

### La página `/empieza`

Registro de marca (la cara pública): petróleo, lima y niebla, el globo como forma, la lima grande solo donde Driony responde (DESIGN.md). Pensada primero para el celular.

1. **Arriba**: el logo, sin enlace ni menú. Un titular corto sobre el WhatsApp atendido por IA, una línea de apoyo y dos botones: **«Prueba gratis 15 días»** (al registro) y **«Quiero que me lo implementen»** (baja al formulario). Debajo: «Sin tarjeta · plan Gratis después · partner de Meta» (las tres cosas ya las dice la portada y son ciertas).
2. **Lo que hace tu agente**: cuatro tareas que el vendedor hace a mano y el agente hace solo (responder precios con el catálogo, mandar la foto o el archivo del producto, anotar los datos y mover el embudo, hacer el seguimiento), con una captura real del panel.
3. **Cuánto cuesta**: los cuatro planes en una línea cada uno (Gratis, Inicial USD 19, Pro USD 49, Empresa USD 149), sacados del catálogo de planes, no escritos a mano.
4. **Te lo dejamos funcionando**: qué incluye la implementación (las cuatro cosas de arriba), «te cotizamos según tu negocio» y el **formulario**.
5. **Preguntas frecuentes**: cinco, con respuestas que ya están en la portada o en la ayuda.
6. **Cierre**: el botón de la prueba gratis otra vez.

### El formulario

- Nombre, WhatsApp (país + número, la misma regla que el registro), empresa: obligatorios.
- Correo y rubro (la lista del asistente de bienvenida): opcionales.
- **Qué necesitas**: «Que me lo implementen» o «Una reunión para conocer Driony».
- **Cuándo te escribimos**: un día (desde hoy) y la franja mañana o tarde. Opcional.
- Un mensaje, opcional (500 caracteres).
- Al enviar: «Listo, te escribimos por WhatsApp para coordinar» y el evento `Lead` del píxel.
- Contra el abuso: un campo trampa invisible, tope global de solicitudes por minuto (como el del registro, porque la API ve siempre la IP del servidor web), y la misma persona (mismo número) no crea dos solicitudes en 10 minutos.

### Los UTMs

- Al entrar a cualquier página pública (`/empieza`, la portada, precios, ayuda, blog), si la dirección trae `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term` o `fbclid`, se guardan en una cookie propia por **30 días**, con la página de llegada y la web de la que venía. Gana el último anuncio con el que llegó (como cuenta Meta).
- El registro y el formulario leen esa cookie. Así cuenta aunque la persona se registre días después o entre por otra página.
- Sin UTMs, la conversión queda como «directo» (o con la web de la que venía), para comparar con lo que trae la publicidad.

### La tabla de publicidad

Una tabla nueva de la plataforma (no es de ninguna empresa, como las del cotizador), una fila por conversión:

- **Tipo**: cuenta creada o solicitud.
- **Quién**: empresa creada (enlace a su ficha) o los datos del formulario (nombre, WhatsApp, empresa, correo, rubro, qué necesita, día y franja, mensaje).
- **De dónde**: los cinco UTMs, `fbclid`, página de llegada, web de la que venía y fecha de la primera visita.
- **En el CRM**: el contacto y la oportunidad creados en la empresa propia (si ya no existen, el enlace queda vacío).
- **Id de evento** del píxel, para no contar dos veces cuando llegue la API de conversiones.

### La pestaña «Publicidad» del admin

- Arriba, por campaña (red · medio · campaña): cuentas creadas y solicitudes, en 7, 30 o 90 días. Sin tarjetas de número gigante: una tabla corta.
- Debajo, la lista de conversiones (fecha, tipo, quién, de qué anuncio) con su enlace: «Ficha» para la cuenta y «Ver en el CRM» para la solicitud.
- Descarga en CSV.
- Si no hay empresa propia elegida en los ajustes del cotizador, un aviso: las solicitudes se guardan igual, pero no entran al CRM hasta elegirla.

### Las solicitudes en el CRM

Entran a la empresa propia de Driony por la misma puerta que los leads de cualquier cliente (`ingestLead`):

- Contacto con nombre y WhatsApp, fuente «Landing de anuncios», etiquetas `landing` y `implementación` o `reunión`, y en su ficha empresa, correo, rubro, día, franja, mensaje y UTMs.
- Una oportunidad en la etapa de entrada elegida en el cotizador: «Implementación · Empresa» o «Reunión · Empresa».
- Avisa a los flujos («lead nuevo»): el usuario puede armar en su Driony un flujo que le mande la plantilla de bienvenida por WhatsApp y avise al equipo. Eso ya existe; no se programa aquí.

### El píxel de Meta

- Se activa con `NEXT_PUBLIC_META_PIXEL_ID`. Sin ese valor no se carga nada.
- Va en las páginas públicas y en el registro, nunca en el panel de las empresas.
- Eventos: `PageView`; `Lead` al enviar el formulario; `CompleteRegistration` al crear la cuenta, antes de saltar al subdominio nuevo. Cada uno con el id de evento que se guarda en la tabla.
- La política de privacidad explica el píxel, la cookie de UTMs y para qué se usan.

## Pruebas

- Lectura de UTMs y de la cookie (qué gana, caducidad, «directo»).
- El formulario: obligatorios, teléfono, campo trampa, tope y la misma persona en 10 minutos.
- El servicio: guarda la conversión; con empresa propia crea contacto y oportunidad; sin ella guarda igual; el registro guarda su conversión con los UTMs de la cookie.
- La consulta de la pestaña con el rol restringido de la base (`rls.test.ts`).
- En el navegador, en una copia local: la página a 390 px y a 1440 px; entrar con UTMs, registrarse y verlo en «Publicidad»; enviar el formulario y verlo en «Publicidad» y en el CRM de la empresa propia.

## Decisiones de Claude (no del usuario)

- Ruta `/empieza` y logo sin enlace.
- Cookie de 30 días, gana el último anuncio, capturada en todas las páginas públicas.
- Se registran todas las cuentas creadas, también las que no vienen de anuncios («directo»).
- Reunión: día y franja, sin horas reales.
- La API de conversiones de Meta, en una segunda etapa.
- Sin aviso de cookies emergente; se explica en la política de privacidad.
