# El Copiloto hace cosas (y las confirma la persona)

20-12-2026. Pedido del dueño: «hagamos algo bien bacán, el copilot puede hacer tareas adentro, ¿no?, del aplicativo, ya que el MCP puede». Eligió la opción A («propone y tú confirmas con un clic») después de preguntar «¿cuál se vería más pro?».

## Por qué

El Copiloto de la cabecera solo leía: respondía, recomendaba y redactaba. Un asistente conectado desde fuera por MCP ya podía crear y mover oportunidades y dejar borradores, así que el de dentro hacía menos que el de fuera.

## Qué se quiere

- Pedirle varias cosas con palabras («mueve a Carlos a Propuesta enviada, asígnaselo a Ana y déjale un borrador») y que queden hechas con un clic.
- Que se vea serio: cada cambio con su antes y su después, un solo botón, las marcas una por una, la pantalla de atrás al día y «Deshacer».
- En lote: «déjales un borrador a los 3 que más esperan y ponles la etiqueta Retomar».

## Qué no

- Enviar mensajes a clientes (decisión del dueño del 06-12-2026).
- Borrar contactos u oportunidades, ni cambiar ajustes de la cuenta.
- Editar datos del contacto, cerrar chats o cambiar el modo de la IA: se pueden sumar después con el mismo mecanismo.

## Fracaso aunque funcione

- Que mueva la oportunidad equivocada sin que la persona lo vea antes.
- Que diga «listo, lo moví» cuando solo lo preparó.
- Que alguien haga por el Copiloto lo que no puede hacer a mano.
- Que el «Deshacer» sirva para borrar lo que no hizo esa persona.

## Enfoques

1. **Propone y la persona confirma (elegido).** El modelo nunca escribe: prepara la acción y la app la enseña en una tarjeta con un botón. Un malentendido se ve antes de que pase nada.
2. **Lo hace directo y avisa.** Más «mágico», pero con el modelo pequeño de la IA incluida un nombre mal entendido cambia lo que no era, sin aviso.
3. **Mixto** (lo inofensivo directo, lo demás con confirmación). Confunde: a veces pregunta y a veces no.

## Cómo quedó

**Siete acciones**: mover oportunidad (también ganada o perdida, con motivo), crear oportunidad, asignar chat, poner o quitar etiquetas, nota interna, borrador de respuesta en el chat y agendar cita.

**Dos mitades que no se fían una de otra** (`copilot-actions.service.ts`):

- *Proponer* (herramientas `propose_*` del modelo): resuelve al cliente (por el chat, el teléfono o el nombre), la etapa, la persona y la hora con el alcance de quien pregunta, y devuelve la acción ya con ids. No escribe nada. Si hay varios candidatos no elige: los devuelve y el Copiloto pregunta, con botones para responder con un toque.
- *Hacer* (`POST /ai/admin-copilot/actions`, una acción por llamada): lo que manda el navegador se vuelve a buscar con el alcance y los permisos de quien confirma, y se ejecuta por los mismos servicios que la app. Queda a nombre de esa persona (el historial de la oportunidad dice `user:<id>`).

**Permisos**: sin la sección del embudo no hay herramientas de oportunidades; asignar a otra persona pide el permiso de reasignar; fuera del alcance es «no encontrado».

**Lo que no se deshace se avisa antes**: una etapa con automatización o flujo, una etiqueta que arranca un flujo, una etapa que avisa a Meta (solo si la empresa tiene conversiones encendidas) y una cita con confirmación al cliente. Esas acciones no devuelven «Deshacer».

**Deshacer** (`copilot-undo.ts`): el servidor firma lo que hay que revertir (HMAC con una clave derivada de `JWT_ACCESS_SECRET`), para esa persona y esa empresa, durante 2 minutos. Sin tabla. Antes de revertir comprueba que todo siga como lo dejó; si alguien lo cambió después, no lo pisa. Volver una oportunidad a su etapa no dispara las automatizaciones de esa etapa (`moveDeal(..., { silent: true })`).

**Redes en código, no solo en las instrucciones**:

- Un borrador exige haber leído ese chat en la misma pregunta, la ventana abierta y que toda cifra de dinero salga de algo consultado (la misma comprobación de los mensajes propuestos).
- Si la respuesta dice que ya lo hizo («listo, lo moví»), vuelve una vez al modelo (`copilot-claims.ts`).
- Como mucho 20 acciones por pregunta.

**Pantalla** (`CopilotActions.tsx`): la tarjeta vive en el hilo y se guarda con él (navegar no la pierde). Casillas para hacer solo una parte, Enter con el cuadro vacío confirma, cada fila enseña su resultado o su fallo, y hay «Reintentar» para lo que falló. A la siguiente pregunta el modelo recibe qué pasó con la tarjeta.

## Decisiones tomadas sin consultar (se pueden cambiar)

- Encendido para todos, limitado por los permisos de cada uno: no hay un interruptor para dejar el Copiloto en solo lectura.
- 2 minutos de «Deshacer», 20 acciones por pregunta, 8 rondas por pregunta (antes 6).
- Un borrador con la ventana de WhatsApp cerrada no se prepara (por MCP sí se puede dejar y la Bandeja ofrece «Copiar»).
- Cada pregunta al Copiloto lleva un 30 % más de texto fijo que antes (las herramientas y reglas nuevas viajan en cada llamada): unos 12 000 tokens una pregunta sencilla, frente a unos 10 000. Se recortó desde un 38 % acortando descripciones.

## Probado

- 33 pruebas del servicio (`test:copilotactions`) y las 25 del Copiloto.
- Modelo real (gpt-5.6-luna), 14 pedidos, 33 comprobaciones: entiende, prepara y no cambia nada.
- Navegador de punta a punta con el modelo real, 81 comprobaciones: las siete acciones hechas y deshechas, los dos Carlos, lote parcial, aviso, fallo, celular y un vendedor sin permisos.
- Sin probar: canales reales (no hay ninguno conectado en la copia local) y la confirmación de una cita con el aviso al cliente encendido.
