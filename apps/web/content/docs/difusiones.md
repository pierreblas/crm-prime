# Difusiones y plantillas

Una difusión es un envío masivo de una **plantilla aprobada por Meta** a un segmento de contactos. Es la única manera de escribir a quien no te ha escrito en las últimas 24 horas.

## Plantillas

Las plantillas tienen su propia entrada en el menú: **Plantillas › WhatsApp** (y **Plantillas › Correo** para los correos). Tiene dos pestañas: **De Meta** y **Mensajes normales** (más abajo). En **De Meta** ves las plantillas de tu cuenta de WhatsApp Business, con un buscador y filtros por estado: aprobada, en revisión, rechazada, pausada o borrador. Cada plantilla se abre en su propia pantalla. Puedes crear plantillas nuevas desde el CRM y enviarlas a revisión; Meta suele responder en minutos u horas. Hay tres formas:

- **Normal**: texto con variables, encabezado (texto, imagen, video, documento o ubicación), pie y botones.
- **Carrusel**: un texto arriba y de **2 a 10 tarjetas** que el cliente desliza, cada una con su foto o video, un texto corto (hasta 160 caracteres) y hasta 2 botones (respuesta rápida, ir a una web o llamar). Todas las tarjetas llevan lo mismo (todas imagen o todas video, todas con texto o ninguna, los mismos botones); eso se elige una vez arriba. Meta solo admite carruseles de **Marketing**. Las tarjetas salen tal cual en cada envío: lo que cambia por contacto es el texto de arriba.
- **Con formulario**: el botón **Abrir formulario** abre dentro de WhatsApp un formulario que armas en Driony (texto, correo, teléfono, número, fecha, una o varias opciones; hasta 20 preguntas). Las respuestas llegan al chat con cada pregunta tal cual la escribiste. Al crear la plantilla, Driony publica el formulario en Meta, y Meta pide tener la **empresa verificada** en el Business Manager y buena calidad en el número: si no lo publica, Driony te dice el motivo y no crea la plantilla. Solo en plantillas de Marketing, un formulario por plantilla; una vez creada no se puede cambiar (crea otra).

Las plantillas de **autenticación** (códigos de verificación) se crean en el panel de Meta y se importan.

**Crear una.** **Nueva plantilla** pregunta primero qué vas a crear: un **mensaje normal** o una **plantilla de Meta**. Si le vas a escribir a alguien que no te escribió hoy, o a muchos a la vez, elige plantilla de Meta. En la de Meta el formulario va a la izquierda y, a la derecha, cómo la verá el cliente (con los ejemplos de cada variable o con los huecos `{{1}}`) y una lista de lo que falta para mandarla a Meta: el botón se activa cuando todo está listo. El texto admite el formato de WhatsApp: `*negrita*`, `_cursiva_` y `~tachado~`. **Crear y enviar a Meta** la manda a revisión; **Guardar borrador** la guarda sin mandarla, y desde el borrador puedes seguir editándola y pulsar **Enviar a Meta** cuando quieras.

**Cambiar una que ya está en Meta.** Lo que Meta aprobó es lo que recibe el cliente, así que su texto no se edita en Driony. Usa **Duplicar** (en una rechazada, **Duplicar y corregir**): se abre una copia con todo, la ajustas y Meta la revisa como nueva. Lo que sí cambias en su ficha es el archivo del encabezado y lo que va en cada variable (lo ve tu equipo al enviarla desde la bandeja).

**Mensajes normales.** Son textos listos para responder rápido, con imagen o documento si quieres. No pasan por Meta, así que sirven apenas los guardas, pero solo en chats abiertos (el cliente te escribió en las últimas 24 horas). Cada uno tiene un **atajo**, por ejemplo `/precio`: en la bandeja lo escribes, o lo eliges en **Respuestas rápidas**, y se inserta con el nombre del cliente si usaste `{{nombre}}` (o su teléfono con `{{telefono}}`). Son las mismas respuestas rápidas que ves en **Ajustes › Respuestas rápidas**: se editan en cualquiera de los dos sitios.

Si importas de Meta una plantilla con partes que Driony aún no sabe enviar (un catálogo de productos, un código de verificación o variables dentro de las tarjetas), la ves en la lista con un aviso, pero no aparece para elegir en los envíos.

Si la plantilla lleva una **imagen, un video o un documento arriba**, Driony guarda ese archivo con ella y lo manda siempre que el envío no elija otro: en los flujos, los seguimientos, las citas y la bienvenida de los formularios. Si la plantilla está en Meta y Driony todavía no tiene su archivo, **lo trae solo** (el de muestra con el que se aprobó) al enviarla, al abrir «Enviar plantilla» o al **Importar de Meta**; si ya tenía uno, lo conserva. En la lista ves si lo tiene; con **Subir** o **Cambiar** lo eliges tú, también en las aprobadas, porque no cambia nada en Meta. Si falta, Driony no la envía y dice por qué, en vez de que Meta la rechace.

Cuando un envío falla, el **motivo** se ve debajo del mensaje en la bandeja, con el código de Meta.

Consejos para que las aprueben:

- Nada de mensajes genéricos tipo «Hola»: la plantilla debe tener un propósito claro.
- Las variables (`{{1}}`, `{{2}}`) necesitan un ejemplo.
- Marketing, utilidad y autenticación son categorías distintas y se cobran distinto; elige bien.

## Crear una difusión

1. **Difusiones → Nueva**: nombre, número desde el que sale y plantilla.
2. **Audiencia**: el recuento se actualiza mientras eliges. Siempre son solo contactos con consentimiento (los que escribieron BAJA/STOP quedan fuera).
   - **Etiquetas**: con *alguna* o con *todas* las que marques.
   - **No repetir** (activado por defecto, 7 días): deja fuera a quien recibió otra difusión hace poco. Demasiados mensajes de marketing bajan la calidad de tu número.
   - **Más filtros**: excluir etiquetas, contactos con una oportunidad abierta en ciertas etapas, fuente, país (por el prefijo del teléfono) y actividad (escribió en los últimos N días, o lleva más de N días sin escribir).
3. Rellena las variables de la plantilla (pueden tomar datos del contacto).
4. **Enviar una prueba** a tu propio número para ver cómo llega. El nombre del contacto sale como «Prueba».
5. **Enviar ahora** o **programar** fecha y hora.

**Desde el embudo**: el botón **Difusión** de la barra del tablero ofrece tres formas: *las que estás viendo* (lo que queda con los filtros puestos), *elegir una por una* (marcas las tarjetas y pulsas **Difusión** en la barra de abajo) o *una etapa entera*. El megáfono de la cabecera de cada columna hace lo mismo para su etapa. El asistente se abre ya rellenado y, al enviar, guardar o cancelar, te devuelve al embudo.

**Quién la recibe.** El recuento dice cuántos la recibirán y quién queda fuera: los que pidieron la baja y los que te escribieron por Messenger, Instagram o TikTok (no tienen número de WhatsApp). Con oportunidades elegidas a mano lo dice contra ellas («9 de los 12 contactos elegidos») y con nombres.

**Cuánto puede costar.** El resumen muestra un **costo estimado**: los destinatarios de cada país por la tarifa pública de Meta para la categoría de la plantilla, en dólares. Es un tope («hasta USD…»): Meta cobra solo los mensajes entregados y lo carga a tu cuenta de WhatsApp Business, no lo cobra Driony. Si tu cuenta de Meta se factura en otra moneda, Meta usa su hoja de tarifas en esa moneda.

## Resultados

Cada difusión muestra su estado (borrador, programada, enviando, enviada, cancelada) y, mientras se envía, una barra de avance. Abre **Ver resultados** para ver la ficha:

- **Embudo**: enviados → entregados → leídos → respondieron, y los fallidos. «Respondieron» cuenta a quien te escribió en los 7 días siguientes al envío.
- **Destinatarios**: cada contacto con su estado, el motivo si falló y un acceso directo a su chat. Puedes filtrar por respondieron, leídos, sin entregar o fallidos, y exportar la lista a CSV.
- **Etiquetar a quienes respondieron**: les pone una etiqueta para seguir con ellos (un flujo, una etapa o la próxima difusión).
- **Reintentar los fallidos**: vuelve a enviar solo a quien sigue con consentimiento. Revisa antes el motivo: un número sin WhatsApp volverá a fallar.

**Por qué falla un envío.** El motivo sale debajo de cada destinatario, explicado y con el código de Meta entre paréntesis. Los más comunes: *método de pago* de la cuenta de WhatsApp Business sin configurar (Meta #131042, se arregla en Meta Business Suite › Configuración de pagos de WhatsApp); *la cantidad de variables no coincide* con la plantilla (#132000: sincroniza las plantillas y vuelve a crear la difusión); *la plantilla no existe en ese idioma* (#132001); el número *no usa WhatsApp* (#131026), o Meta no lo entregó para *no saturar al cliente de marketing* (#131049). Las plantillas creadas en Meta con variables con nombre (`{{nombre}}` en vez de `{{1}}`) se rellenan igual que las demás. Si un contacto no tiene nombre y la plantilla lo usa, va «cliente»: una variable vacía haría fallar el envío.
- **Duplicar**: crea un borrador con la misma plantilla, variables y audiencia.

Las métricas se calculan a partir del último estado de cada mensaje, así que no se inflan si WhatsApp avisa dos veces o fuera de orden.

## La vía de Meta para el marketing

Meta tiene una vía propia para las plantillas de **marketing**: la *API de mensajes de marketing*. Desde el **13 de octubre de 2027** es la única por la que las envía, y las cuentas de WhatsApp Business creadas desde el 13 de abril de 2027 ya solo tienen esa. Los mensajes normales y las plantillas de utilidad o de autenticación no cambian.

**Qué cambia para ti.**

- **El precio, no**: la misma tarifa por mensaje entregado.
- **La entrega la decide Meta**: busca que el mensaje llegue a quien más probablemente lo lea, y puede no entregárselo a algunas personas (por ejemplo, si la plantilla tiene mala calidad). Solo se cobra lo entregado. En una prueba de Meta, los envíos por esta vía tuvieron de media un 13,9 % más de clics.
- **Lo demás, igual**: las mismas plantillas, el mismo número, las respuestas entran en la bandeja y el agente contesta como siempre.

**Qué tienes que hacer.** Aceptar una vez las condiciones de esa API. Lo hace quien administra tu cuenta de Meta:

1. En **Plantillas › WhatsApp**, si a tu cuenta le falta, hay un aviso con el botón **Abrir el Administrador de WhatsApp**. Solo lo ve quien administra Driony.
2. En la portada del Administrador de WhatsApp, busca el aviso de la «API de mensajes de marketing» y acepta sus condiciones.
3. Vuelve a Driony y pulsa **Ya acepté, comprobar**.

Si tienes números en varias cuentas de WhatsApp Business, cada cuenta se acepta por separado: el aviso te dice cuáles faltan. Se puede posponer 30 días; cuando falten 60 días para la fecha, ya no.

**Mientras no aceptes**, tus difusiones salen como hasta ahora. **Después de aceptar**, las plantillas de marketing salen por la vía nueva sin que cambies nada. Si esa vía rechaza un envío por algo suyo (Meta tarda hasta 10 minutos en preparar una plantilla nueva, o una que llevaba una semana sin usarse), Driony lo reintenta por la de siempre mientras Meta lo permita.

Si pasa la fecha y tu cuenta no aceptó, las plantillas de marketing fallan con el motivo «Meta ya no envía plantillas de marketing por la vía antigua» (#131063).

Si alojas Driony en tu servidor, `WHATSAPP_MARKETING_API=off` devuelve todos los envíos a la vía de siempre.

## Lo que debes saber de WhatsApp

- **Consentimiento**: solo escribe a quien aceptó recibir mensajes. Los reportes de spam bajan la calidad de tu número y Meta puede limitarlo.
- **Límites de envío**: un número nuevo puede iniciar conversaciones con un número limitado de clientes al día; el límite sube automáticamente con el uso y la calidad.
- **Respuestas**: cuando un contacto responde a una difusión, se abre la ventana de 24 horas y la conversación aparece en la bandeja como cualquier otra, con el agente de IA si lo tienes activo.
