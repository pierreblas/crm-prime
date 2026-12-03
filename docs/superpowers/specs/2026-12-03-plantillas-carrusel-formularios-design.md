# Plantillas: menú propio, carrusel y formularios de WhatsApp

Fecha: 03-12-2026. Rama `feat/plantillas-carrusel`.

## Por qué

El dueño (03-12-2026): «la difusiones, plantillas de wsp y correo no me gustan donde se ven, no se puede ver en el mismo menu, además creo que en wsp su plantilla hay tipo carrusel creo flow, averigua bien documentación». Tras la revisión de la documentación de Meta aprobó todo («si todo») y eligió armar los formularios dentro de Driony («A, go»).

Hoy `/difusiones` tiene tres pestañas (Difusiones, Plantillas de WhatsApp, Plantillas de correo). Las plantillas se usan también en la bandeja, la agenda, los flujos, los seguimientos y la bienvenida de los formularios de Meta, así que no deben colgar de Difusiones.

## Qué se construye

1. **Menú.** En Automatización: «Difusiones» y «Plantillas», con «WhatsApp» y «Correo» debajo, siempre visibles cuando el menú está desplegado. Páginas: `/plantillas` (WhatsApp) y `/plantillas/correo`. `/difusiones` queda solo con las difusiones. Mismo permiso que antes (sección «automation»). El aviso de plan de difusiones ya no sale en las plantillas.
2. **Carrusel** (plantilla de Meta «media card carousel»): texto de arriba (hasta 1024, con variables) y de 2 a 10 tarjetas, cada una con imagen o video, texto opcional (hasta 160) y hasta 2 botones (respuesta rápida, web o llamar). Crear, ver como en el celular, enviar por todas las vías (difusiones, bandeja, agenda, flujos, seguimientos) e importar los hechos en Meta.
3. **Formularios de WhatsApp** (WhatsApp Flows): botón «Abrir formulario» en una plantilla. El formulario se arma en Driony (una pantalla, campos simples), Driony lo crea y publica en Meta y lo engancha al botón. Las respuestas llegan al chat con el nombre de cada pregunta.
4. **Arreglos**: (a) una plantilla importada con partes que Driony no sabe enviar ya no se puede elegir ni enviar (antes se enviaba incompleta y Meta la rechazaba); (b) no se crean plantillas de «Autenticación» desde Driony (Meta les pone un texto fijo).

Fuera: oferta por tiempo limitado, cupón con su propio tipo, catálogo/productos de Meta (piden un catálogo de Meta conectado).

## Hechos de Meta en los que se apoya (documentación leída el 03-12-2026)

- Carrusel: solo MARKETING; 2–10 tarjetas fijas al aprobar; en la creación solo hay BODY + CAROUSEL; «All cards defined on a template must have the same components»; encabezado de tarjeta image|video con `header_handle`; texto de tarjeta opcional, 160; hasta 2 botones por tarjeta (quick_reply, url, phone_number). Al enviar: `carousel.cards[]` con `card_index` y el medio del encabezado de cada tarjeta (obligatorio, por id).
- Botón FLOW: `type FLOW`, `text` (25) y `flow_id`; desde 2025 puede ir con otros botones; solo aparece en ejemplos de MARKETING (la lista de botones de utilidad no lo tiene). Al enviar: botón `sub_type flow` con `action.flow_token`.
- Flows API: `POST /{WABA}/flows` con `name`, `categories`, `flow_json`, `publish: true`; responde `id` y `validation_errors`; con errores queda en borrador. Publicar pide empresa verificada y buena calidad. Versión de Flow JSON recomendada: 7.3. La respuesta llega como `interactive.nfm_reply.response_json` con el `flow_token`.

## Decisiones tomadas por Claude

- Contenido del carrusel fijo en la plantilla: las fotos, textos y botones de cada tarjeta son los aprobados; en cada envío solo cambian las variables del texto de arriba. Sin variables en el texto ni en los enlaces de las tarjetas.
- Estructura común de las tarjetas definida una vez (imagen o video, si llevan texto, qué botones) y contenido por tarjeta: así siempre cumple la regla de «mismos componentes».
- Los medios de las tarjetas se suben a Meta en cada envío como hoy el encabezado, pero con una caché en memoria por número y archivo (6 h) que también aprovecha el encabezado normal.
- El mensaje guardado en el chat es el texto de arriba más una línea «(Carrusel de N tarjetas)».
- Formulario: una sola pantalla; campos texto corto, texto largo, correo, teléfono, número, fecha, una opción y varias opciones (2–20 opciones); límites de Meta en cada etiqueta. El botón de formulario solo en plantillas de Marketing y uno por plantilla.
- Se crea el Flow con `publish: true` y se comprueba que quedó publicado; si no, se borra el borrador y se dice el motivo (con la pista de la verificación de la empresa). Nombre del Flow único: nombre de la plantilla + marca de tiempo.
- `flow_token` = `drt:<id de la plantilla>`: con él, la respuesta se escribe con las preguntas tal como se armaron; sin él (formularios de otros), como hoy.
- El formulario de una plantilla ya creada no se edita (un Flow publicado no cambia sin volver a aprobar): para cambiarlo, otra plantilla.
- Formularios hechos en el editor de Meta: una plantilla importada con botón FLOW se puede enviar (lleva su `flow_id`), sin ver el formulario en Driony.

## Cómo se prueba

Pruebas de la API: armado de la creación y del envío de carrusel y de botón FLOW, lectura de plantillas importadas, Flow JSON del formulario, reglas, bloqueo de las de solo lectura, caché de medios. En el navegador, con una copia de la base de demo: menú, editor de carrusel y de formulario, vista previa. No se prueba contra Meta de verdad (crearía plantillas y formularios reales en la cuenta).

## Verificado (03-12-2026)

- Pruebas: `test:templatecarousel` 20/20, `templateheader` 15/15, `templatesend` 7/7, `wacontent` 14/14, `metaforms` 23/23; tipos de la API y de la web sin errores.
- En el navegador, contra una copia de la demo (borrada después): menú Plantillas › WhatsApp / Correo, Difusiones sin pestañas, carrusel de 2 tarjetas con imagen, texto y 2 botones (creado y guardado con sus tarjetas), plantilla con formulario de 4 preguntas (creada con el formulario), aviso de Utilidad sin formulario, Autenticación deshabilitada, insignias en la lista y vista previa del carrusel.
- Decisión de Claude tras la prueba: un carrusel a medio llenar dice qué falta y en qué tarjeta (texto, botón, enlace, teléfono) en vez de «todas las tarjetas deben llevar lo mismo».
- Sin probar contra Meta real: crear la plantilla y publicar el formulario crea cosas reales en la cuenta de WhatsApp Business.
