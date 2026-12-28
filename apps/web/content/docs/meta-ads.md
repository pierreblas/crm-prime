# Anuncios y leads de Meta

Driony recoge los contactos que llegan desde Facebook e Instagram por dos caminos, y guarda de dónde vino cada uno.

## Anuncios click-to-WhatsApp

Son los anuncios cuyo botón abre una conversación de WhatsApp. No hay que configurar nada: cuando alguien toca el anuncio y escribe, Meta adjunta a ese mensaje los datos del anuncio y Driony los guarda.

**En la bandeja:**

- El mensaje que llegó tras el clic lleva encima una tarjeta con el anuncio: titular, texto, el **saludo** que WhatsApp le mostró al cliente antes de escribir y el enlace «Ver anuncio».
- La fila de la conversación lleva la marca **Anuncio**.
- En **Detalles › Origen** ves el anuncio de este chat y, si fue otro, el primer anuncio que trajo al cliente.

**Si el cliente ya tenía el chat abierto** y vuelve tocando otro anuncio, también se registra: el mensaje lleva su tarjeta y el chat pasa a contar con ese último clic (es el que vale para las conversiones). Un flujo «Llega desde un anuncio», si tienes uno activo, arranca también en ese caso.

**El agente de IA** sabe por qué anuncio llegó el cliente (titular y texto) y qué saludo le mostró, así entiende un «¿cuánto cuesta?» sin más contexto y no repite el saludo.

**En el contacto** se guarda la primera vez:

- **Procedencia**: *anuncio*, con el titular o el identificador del anuncio;
- la **fuente** «Anuncio de Meta»;
- los parámetros **utm_*** que pongas en la URL del anuncio o en el texto prellenado del enlace `wa.me`.

Todo eso sale también por la [API pública](/docs/api) (`origin`, `utm`).

Lo que Meta envía y lo que no:

- El nombre de la **campaña** y del conjunto de anuncios no viene en el mensaje: solo el identificador del anuncio. Leerlos exige el permiso `ads_read` sobre tu cuenta publicitaria.
- Los anuncios en **Estados de WhatsApp** no traen el identificador del clic (`ctwa_clid`): el chat se marca como anuncio, pero no puede devolver conversiones.
- Al pulsar un **botón** no viaja el anuncio: solo en mensajes de texto, foto, audio, ubicación y similares.

## Lead Ads (formularios)

Los formularios de clientes potenciales de Facebook e Instagram entran al CRM en el momento en que alguien los envía:

1. **Ajustes › Canales › Formularios de Facebook → Conectar con Facebook**: autoriza con la cuenta que administra la página y marca las páginas.
2. **Elige los formularios que entran.** Driony lee los formularios de cada página y te los muestra: los activos salen marcados, los archivados no. Lo que dejes sin marcar queda apagado (sus leads no entran). Ahí mismo decides qué pasa con los **formularios que crees más adelante**: entran solos, como la página, o esperan a que los actives en la lista. Lo cambias cuando quieras en la lista de formularios («Nuevos»).
3. La **fuente** de esos leads es, si no eliges otra, **Formulario de Facebook** (se crea sola con el primer lead, también para los de Instagram). Si quieres, añade una **plantilla de bienvenida**: como el lead no te ha escrito, la ventana de 24 horas está cerrada y solo una plantilla aprobada puede abrir la conversación.
4. En **Oportunidad para sus leads** elige en qué etapa (de cualquier embudo) entra la oportunidad de cada lead, o «No crear oportunidad».
5. En **Formularios**, cada formulario puede ir a su propia etapa («Inscripción a cursos» a *Inscritos*, «Promo» a *Nuevo*) o apagarse (desmarcado, sus leads se ignoran). **Actualizar lista** vuelve a pedir los formularios a Meta.
6. **Configurar** abre la ventana del formulario, con todo en un sitio. Nada cambia hasta que pulsas **Guardar**:
   - **Dónde entran**: su etapa, su fuente (la de la página, la automática u otra: «Inscripción a cursos» con la fuente *Cursos*) y sus etiquetas, que se suman a las de la página. **Nueva etiqueta** la crea ahí mismo.
   - **A dónde va cada respuesta**: cada pregunta sale con el tipo que tiene en Meta (nombre, teléfono, opción múltiple, fecha…) y un ejemplo del último lead. Elige *Nombre*, *Teléfono*, *Email*, uno de tus campos o *No guardar*. **Crear campo…** crea el campo con el nombre de la pregunta, el tipo que le toca (una pregunta de opción múltiple se vuelve una lista con esas opciones) y una clave propuesta que puedes cambiar antes de crearlo (después ya no cambia). Sin elegir, cada respuesta va sola por el nombre de la pregunta: las estándar de Meta (nombre, teléfono, correo) a su sitio y el resto a un campo con ese nombre, si lo tienes; si no, se guarda pero no sale en la ficha. Si el formulario pide el WhatsApp con una pregunta propia, llévala a *Teléfono*: sin teléfono, el lead se queda pendiente.
   - **Así quedaría el contacto**: con las respuestas del último lead y lo que has elegido, ves el nombre, el teléfono, la fuente, las etiquetas, la oportunidad y cada campo antes de guardar.
   - **Leads recibidos**: los leads de ese formulario con su estado (procesado, sin teléfono, error). **Reprocesar** vuelve a pasar uno con la configuración actual: tras corregir a dónde va el teléfono, los pendientes se convierten en contactos; uno que falló se vuelve a leer en Meta. **Importar leads anteriores** trae los que Meta todavía guarda (conserva los de los últimos 90 días) y que aún no estén en Driony, con su fecha original.

Cada lead crea (o actualiza) el contacto con las respuestas del formulario. Si el cliente ya tiene una oportunidad en curso no se crea otra; si estaba ganada o perdida, se abre una nueva. Al entrar en la etapa corren sus automatizaciones y sus conversiones de Meta, como si la hubieras movido tú. Los leads **importados o reprocesados** son la excepción: pueden ser de hace semanas, así que crean o actualizan el contacto y su oportunidad, pero no reciben la plantilla de bienvenida ni arrancan flujos ni automatizaciones de etapa.

La lista de formularios y sus preguntas las da Meta con el permiso para administrar los anuncios de la página, que se pide al conectar. Si no lo diste, o conectaste la página antes de que Driony lo pidiera, aparecen solo los formularios de los que ya llegó algún lead, con las preguntas de esos leads, y la lista te ofrece **Volver a autorizar**: deja marcada la página y acepta todos los permisos para verlos todos. Un formulario nuevo entra como indique la página hasta que lo configures.

Con cada lead se guardan el **formulario** y, si Meta los da con el permiso de tu página, el **anuncio** y la **campaña**. En **Ajustes › Canales › Formularios de Facebook** ves cada lead recibido y si se procesó bien.

### Cuando el lead escribe por WhatsApp

Muchos formularios terminan con un botón para escribir por WhatsApp. Meta no une el formulario con el chat: la unión es el **teléfono**. Driony lo hace solo:

- Si el formulario trae el número **sin prefijo de país**, se le pone el del número de WhatsApp de tu empresa.
- Si escribe por WhatsApp **antes** de que llegue el lead, el contacto pasa de la fuente «WhatsApp» a «Formulario de Facebook». Una fuente que hayas puesto a mano no se toca.
- **México y Argentina**: WhatsApp identifica esos móviles con «+52 1» y «+54 9», y los formularios suelen traerlos sin ese dígito. Driony los reconoce como el mismo número: el chat cae en el contacto del lead, que pasa a tener el número de WhatsApp.

En el chat, **Detalles › Origen** muestra el formulario que llenó (con su campaña y anuncio si los hay), y el agente de IA sabe que ya dejó sus datos para no volver a pedírselos.

## Atribución en tus métricas

En la ficha del contacto distinguimos dos cosas:

- **Fuente**: comercial, la que tú defines y usas para repartir vendedores (Ajustes › Fuentes).
- **Procedencia**: técnica, por qué vía entró (anuncio, WhatsApp, webhook, importación) y con qué detalle (número, nombre de la clave de API, anuncio).

Con la API `stats/*` puedes cruzar fuente, embudo y vendedor en tu propio panel.

### Ventas por anuncio, en el Panel

El **Panel** tiene una tarjeta **Ventas por anuncio**: de los clientes que escribieron desde un anuncio de Meta en el periodo (WhatsApp, Instagram o Messenger), qué pasó después con ellos. Cada cliente cuenta una vez, para el último anuncio por el que escribió, y solo cuentan las oportunidades de después de ese clic.

Arriba salen tres respuestas: **el que más vende**, **el que mejor convierte** (entre los que tienen al menos 3 chats) y **el que trae chats sin ventas** (con al menos 5 chats). Debajo, la tabla, con estas variables por anuncio:

| Variable | Qué cuenta |
|---|---|
| Chats | Clientes que escribieron desde el anuncio |
| Potenciales | Llegaron a una etapa «potencial» o compraron |
| Ventas | Clientes que compraron |
| Compran | Ventas de cada 100 chats |
| Vendido | Valor de las ventas ganadas |
| Venta media | Valor medio de una venta (solo las que tienen valor) |
| Por cerrar | Valor de las oportunidades abiertas de quienes aún no compran |
| En curso | Aún no compran y tienen una oportunidad abierta |
| Perdidos | No compraron y su oportunidad se perdió |
| Días a la venta | Mediana de días desde que escribió hasta que compró |

Pulsa el título de una columna (o **Ordenar por**) para ordenar los anuncios por esa variable, y **Columnas** para elegir cuáles ver; la tabla se queda como la dejaste. La fila **Sin anuncio** compara con quienes empezaron a escribir sin venir de un anuncio.

Driony no conoce lo que gastaste en cada anuncio: para el costo por venta, cruza estas cifras con el gasto que ves en Meta.

Con **Organizar**, arriba a la derecha del Panel, cada persona mueve los bloques antes o después y oculta los que no usa. Se guarda en su navegador.

## Conversiones de anuncios

Driony devuelve a Meta las etapas del embudo de los chats que vinieron de un anuncio click-to-WhatsApp (Conversions API for Business Messaging), con el `ctwa_clid` del clic, para que las campañas optimicen hacia clientes de verdad y no solo hacia clics. También las de los leads de formularios, que se conectan aparte (más abajo).

En **Ajustes › Integraciones › Conversiones de anuncios (Meta)** activa cada número de WhatsApp. Al activarlo, Driony obtiene (o crea) el *dataset* de su cuenta de WhatsApp Business.

Qué se envía lo decides **etapa por etapa**: pulsa el engranaje de la etapa (en la columna del tablero del embudo o en **Ajustes › Embudos y etapas**) y, en «Conversiones de Meta», añade eventos. El embudo con el que nace tu empresa ya trae **Lead interesado** en la etapa Potencial y **Compra** (con el valor y la moneda de la oportunidad) en la Ganada. Al crear otro embudo eliges: si marcas **Es un embudo de ventas** nace igual; sin marcar (soporte, posventa, renovaciones) nace sin avisar nada, para no contarle a Meta ventas que no lo son.

En **Ajustes › Embudos y etapas** se ve de un vistazo: cada etapa dice qué avisa en la columna **Avisa a Meta**, y bajo las etapas hay un resumen del embudo con lo que envía, si alguna etapa con rol se quedó sin su evento (con un botón para añadirlo) y si las conversiones están activadas. Si cambias qué etapa es Potencial o Ganada, **su evento se mueve con el rol** y la pantalla te lo dice; nunca añade un evento que hubieras quitado.

Casi todos los negocios usan solo estos tres:

| Evento | Qué significa | Qué hace Meta |
|---|---|---|
| **Lead interesado** (`LeadSubmitted`) | Mostró interés real: pidió precio, dejó sus datos o quiere comprar. | Busca más gente así. |
| **Lead calificado** (`QualifiedLead`) | Tu equipo confirmó que es un buen cliente potencial. | Busca clientes de más calidad, no solo más chats. |
| **Compra** (`Purchase`) | Compró, con el valor de la oportunidad. | Busca compradores parecidos y mide cuánto vendieron tus anuncios. |

Para tiendas hay también *Vio un producto*, *Añadió al carrito*, *Empezó a pagar*, *Carrito abandonado* y los de pedido (creado, enviado, entregado, cancelado, devuelto), y para opiniones *Dio una valoración* y *Dejó una reseña*. Son todos los que Meta admite en WhatsApp; eventos con nombre propio no los acepta.

**La compra necesita el valor.** Al pasar a Ganada una oportunidad sin valor, el tablero y la bandeja te preguntan «¿Cuánto fue la venta?». Cuando la marca la IA, la oportunidad toma el precio del producto que vendió (por la cantidad, en la moneda de la oportunidad si el producto la tiene); un valor que ya puso una persona no se cambia. Si no hay producto, no está en el catálogo o eliges «Ganada sin valor», la compra no se envía con 0: espera, y sale sola en cuanto le pongas el valor a la oportunidad (en la tarjeta de Integraciones aparece como «Espera el valor»). Si antes de tener valor la oportunidad sale de la etapa de compra o se descarta, deja de esperar: esa compra no se envía. Los demás eventos marcados «con valor» salen sin valor si la oportunidad aún no lo tiene, nunca con 0.

Cuando una oportunidad cuyo chat vino de un anuncio llega a una etapa, se envían sus eventos, cada uno **una sola vez por oportunidad** (aunque salga de la etapa y vuelva, o el mismo evento esté en dos etapas), con el **último clic** del cliente que traiga `ctwa_clid`. Meta no quita duplicados en estos eventos, así que Driony se asegura de no mandarlos dos veces. Da igual quién la mueva: tú en el tablero o en la bandeja, el agente de IA con `mark_lead`, una automatización, un flujo, la [API pública](/docs/api) o el [servidor MCP](/docs/mcp).

**Cada clic cuenta para su oportunidad.** Si un cliente compró, su oportunidad se cerró y meses después vuelve por su cuenta, la oportunidad nueva no se le acredita al anuncio de entonces; si vuelve tocando otro anuncio, cuenta ese.

En la tarjeta de Integraciones (solo administradores) ves los últimos eventos. **Lo que falla se reintenta solo**: a los 5 minutos, a la media hora, a las 2 horas y a las 6. Si sigue fallando queda en «Falló», con el motivo, y puedes reintentarlo ahí; si ya no hay nada que enviar (el número tiene las conversiones apagadas, la oportunidad dejó la etapa de compra), «Reintentar» te dice por qué. Los chats que no vinieron de un anuncio no envían nada. Si una oportunidad que sí vino de un anuncio llega a una etapa con eventos y **el número que recibió el anuncio no tiene las conversiones activadas**, el evento queda como «No se envió» y la tarjeta te avisa de cuántos hay: activa el número y pulsa **Enviar ahora** en cada uno. Requiere que la app de Meta tenga el permiso `whatsapp_business_manage_events`.

### Conversiones de los formularios (campañas de clientes potenciales)

Las campañas con formulario de Facebook o Instagram también pueden aprender de quién compra. Es lo que Meta llama conectar tu CRM: Driony le devuelve las etapas de cada lead con el identificador que Meta le dio al lead, sin Zapier ni otra herramienta en medio.

1. En el **Administrador de eventos** de Meta pulsa **Conectar orígenes de datos**, elige **CRM** y crea un conjunto de datos nuevo para Driony (Meta recomienda no mezclarlo con el de tu sitio web).
2. Copia su **identificador** (el número bajo el nombre) y, en su pestaña **Configuración**, sección «API de conversiones», pulsa **Generar token de acceso**. Hace falta ser administrador del negocio; no hay que pedir ningún permiso para la app.
3. En **Ajustes › Integraciones › Conversiones de anuncios (Meta) › Formularios de clientes potenciales**, pulsa **Conectar** en la página y pega los dos datos. El token se guarda cifrado y no se vuelve a mostrar; para cambiar solo el conjunto de datos, deja el token vacío.

Desde ese momento, por cada lead de esa página:

- En cuanto entra sale **Lead recibido** (`Lead`), sin que tengas que configurarlo. Meta pide todas las etapas, también la primera, y solo deja configurar el embudo si recibe eventos de la mayoría de tus leads.
- Cada vez que su oportunidad llega a una etapa salen **los mismos eventos** que ya tienes en esa etapa (los de la tabla de arriba), una sola vez por oportunidad. Así una misma configuración sirve para WhatsApp y para formularios.
- El lead cuenta para **la oportunidad a la que llegó**: si esa se cierra y el cliente abre otra más adelante, las etapas de la nueva no se le acreditan a aquel formulario.
- La **compra no espera el valor**: sale al llegar a Ganada y lleva el valor si la oportunidad ya lo tiene.

Un cliente que llenó un formulario y además llegó por un anuncio de WhatsApp cuenta en los dos sitios, cada uno con su identificador. Los leads **importados o reprocesados** y los que quedan **sin teléfono** no envían nada hasta que se convierten en contacto.

Para que la campaña optimice hacia compras, Meta pide además: al menos 200 leads al mes, que la etapa que elijas ocurra dentro de los 28 días desde el lead, y que llegue a ella entre el 1 % y el 40 % de los leads. Los eventos tardan hasta una hora en verse en el Administrador de eventos; después Meta te pide ordenar ahí las etapas y elegir cuál optimizar, y el aprendizaje tarda de 2 a 4 semanas.

## Ventana gratuita de los anuncios

Cuando respondes en 24 horas a un chat que llegó de un anuncio click-to-WhatsApp, Meta abre una ventana de entrada gratuita: desde el 1 de octubre de 2026 dura hasta 7 días y en ella las plantillas no se cobran. Los mensajes libres (sin plantilla) siguen necesitando la ventana normal de 24 horas desde el último mensaje del cliente.
