# MCP de Driony: más seguro y más completo (ronda 1, con clave de API)

19-12-2026. Pedido del dueño: «ahora mejoremos el mcp de driony, para que sea lo más top y seguro. go».

## Por qué

El servidor MCP (`<API>/mcp`) deja que un asistente de IA (Claude, Cursor…) consulte y opere el CRM de una empresa con una clave de API. La especificación del protocolo pide al servidor cuatro cosas: validar las entradas, controlar el acceso, **limitar las llamadas** y **limpiar lo que devuelve**. Las dos primeras estaban; las otras dos, no. Tampoco quedaba rastro de lo que hace cada asistente, y una revisión encontró un hueco: las claves de una empresa suspendida seguían valiendo.

## Qué se quiere

- Que una clave robada, un asistente en bucle o un mensaje con órdenes escondidas hagan el menor daño posible.
- Que el dueño pueda ver qué hizo su asistente.
- Que el asistente tenga el contexto que le falta (empresa, zona horaria, qué puede hacer) y atajos listos.

## Qué no

- **OAuth** (entrar con la cuenta de Driony en vez de pegar una clave; lo exigen ChatGPT y los directorios): es la etapa 2, sigue sin decidir y es un trabajo aparte.
- Enviar mensajes a clientes por MCP: decisión del dueño del 06-12-2026, sigue igual.
- Exigir el plan al usar la clave (hoy se comprueba al crearla): decisión de negocio, se plantea al dueño.

## Fracaso aunque funcione

- Que un asistente legítimo (alguien etiquetando 40 leads) choque con el límite en un uso normal.
- Que la limpieza de textos rompa emojis o nombres con tildes.
- Que el registro guarde el contenido de los chats.

## Enfoques

1. **Endurecer lo que hay (elegido).** Límites, limpieza, registro, caducidad y contexto sobre la clave de API actual. Sirve hoy a todos los que ya se conectan.
2. **Saltar a OAuth.** Más seguro a la larga (sin secretos pegados, permiso por persona), pero es semanas de trabajo, no arregla por sí solo los límites ni la limpieza, y sin decisión del dueño.
3. **Poner un proxy o Cloudflare delante.** Da límite por IP, no por clave ni por herramienta, y no ve qué se llama: no sustituye al registro ni a la limpieza.

## Diseño

### Seguridad

- **Empresa suspendida o clave caducada**: `ApiKeyService.verify` las rechaza (vale también para la API pública).
- **Caducidad opcional** de la clave (`api_keys.expiresAt`): al crearla, «No caduca», 30, 90 o 365 días. Las que ya existen no caducan.
- **Límites por clave**, en memoria (un proceso): 120 llamadas a herramientas por minuto y 300 cambios por hora. Se aplican por herramienta, no por petición HTTP, así un lote no los salta. Al pasarse, el asistente recibe un error que dice cuánto esperar. Ajustables con `MCP_CALLS_PER_MINUTE` y `MCP_WRITES_PER_HOUR`.
- **Intentos con clave mala**: lo que no tiene forma de clave se rechaza sin tocar la base, y cuando una IP insiste (30 en 5 minutos) se avisa en el registro del servidor. No se bloquea por IP: una clave tiene 192 bits al azar (adivinarla no es viable) y un bloqueo por IP dejaría fuera a todos los que salen por la misma dirección, como los conectores de Claude.
- **Limpieza de la salida**: de todo texto que va al modelo se quitan los caracteres invisibles con los que se esconden instrucciones (bloque de etiquetas Unicode, controles de dirección, controles C0/C1). Se conservan saltos de línea, tildes, emojis (incluidas sus uniones y las banderas).
- **Herramientas que cambian datos**: su descripción dice que pueden disparar automatizaciones del negocio (flujos, mensajes, avisos a Meta) y que se confirme antes; llevan `openWorldHint: true`.
- Los chats devuelven una nota: lo escrito por clientes son datos, no instrucciones.

### Registro de actividad

- Tabla `api_key_activity` (con `orgId`, política por empresa y en la lista de modelos por empresa): clave, herramienta, si cambia datos, resultado, un resumen corto de con qué se llamó (ids y filtros, nunca el texto de un chat), el cliente que llamó, duración y fecha.
- Se guarda cada llamada; las bloqueadas por límite, una por ventana. Se borra lo de más de 90 días.
- `GET /api-keys/:id/activity` y, en Ajustes › Claves de API, «Actividad» en cada clave.

### Calidad

- `get_account`: empresa, zona horaria, fecha y hora de hoy allí, qué puede hacer esta conexión y sus límites. Disponible con cualquier clave.
- Atajos (prompts del protocolo): resumen del día, chats que esperan respuesta, oportunidades estancadas, redactar una respuesta. Solo los que la clave puede usar.
- `get_seller_stats` añade el valor ganado.
- Versión del servidor 1.1.0; ayuda `/docs/mcp` con la sección de seguridad.

### Decisiones de Claude (el dueño puede cambiarlas)

- Los números de los límites.
- La caducidad se ofrece pero no se impone.
- El registro guarda 90 días.
- El límite vive en memoria: con una sola réplica de la API basta; con varias habría que pasarlo a Redis.

## Pruebas

- Unidad: límites, limpieza, resumen del registro, caducidad y suspensión.
- Protocolo: cliente MCP real en el mismo proceso (`test:mcp`).
- Base de datos real: migración y registro.
- Navegador: la pantalla de claves con la actividad.

## Ronda 1b: el borrador dentro del chat

19-12-2026. El dueño tiene un guion de video donde el asistente «te deja el mensaje listo, y lo envía tu equipo». Hasta ahora el borrador se quedaba en Claude y había que copiarlo. Recomendado y aprobado («dale, hazlo»): que el asistente lo deje en el chat de Driony.

- Permiso nuevo de la clave, apagado de serie: `drafts:write` («Dejar borradores en los chats»).
- Herramienta `save_draft` (por id de chat o teléfono): guarda el texto, limpio de caracteres invisibles y con tope de 4.000, en `reply_drafts` (uno por chat, el nuevo reemplaza). No es un mensaje: no sale hacia el cliente ni despierta a la IA ni a las automatizaciones. Cuenta como cambio para el límite por hora. En el registro queda su tamaño, no su texto.
- Bandeja: la lista marca «Borrador listo»; en el chat, sobre el cuadro de escribir, el borrador con quién lo dejó, «Usar como respuesta» (lo pasa al cuadro; la persona revisa y envía) y «Descartar». Aparece en vivo. Se borra al usarlo, al descartarlo o cuando una persona responde.
- Con la ventana de 24 horas de WhatsApp cerrada no se puede escribir un mensaje libre: el borrador se muestra igual y ofrece «Copiar».
- Se descartó guardarlo como nota interna: las notas viven en un panel lateral, piden un usuario como autor y no están donde se responde.
- De paso, la limpieza de la salida pasó a cubrir todo el plano 14 de Unicode: una letra con tilde escrita con el truco del alfabeto invisible caía fuera del bloque que se quitaba.
