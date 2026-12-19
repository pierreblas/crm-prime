# Agente: «Dónde contesta» (todos los canales, varios números)

19-12-2026. Pedido del dueño: «en la configuración del agente selecciona números, pero como sabes hay varios canales, ¿verdad? mejoremos las reglas». Eligió la opción A: todo se elige desde el agente y un agente puede atender varios números.

## Por qué

El agente tiene un desplegable «Atiende» que solo habla de números de WhatsApp, pero la IA también contesta en Messenger, Instagram y TikTok, y un embudo puede tener su propio agente. Hoy eso se configura en cuatro pantallas distintas, «Todos los números sin agente propio» en realidad cubre también los demás canales, y un agente solo puede tener un número de WhatsApp.

## Qué se quiere

- En el agente, una sola sección «Dónde contesta» con todos los sitios: números de WhatsApp, páginas con Messenger, cuentas de Instagram, cuentas de TikTok y embudos.
- Un agente puede atender varios números de WhatsApp.
- Las reglas dichas con claridad, en la pantalla, en el orden en que se aplican.
- Lo ya configurado se conserva.

## Qué no

- No cambia el orden de las reglas: embudo de la oportunidad abierta, luego el agente del canal, luego el principal.
- No se quitan las otras pantallas (Ajustes › Canales, Ajustes › Embudos): siguen sirviendo y muestran lo mismo.
- No se toca el canal «Soporte» de Driony: ahí la IA no contesta.

## Fracaso aunque funcione

- Que al desplegar algún número cambie de agente o se quede sin él.
- Que guardar un agente le quite en silencio un canal a otro sin que la pantalla lo haya dicho.

## Enfoques

1. **Todo desde el agente + varios números (elegido).** El agente de cada número pasa a guardarse en el número, igual que ya se hace con las páginas, TikTok y los embudos. Una migración que añade la columna y copia lo que había.
2. **Resumen con enlaces.** Se deja el desplegable de un número y debajo un resumen de dónde contesta, con enlaces a cada pantalla. Sin migración, pero se sigue configurando en varias pantallas y con un número por agente. Descartado por el dueño: explica mejor, no arregla.
3. **Tabla aparte «agente ↔ canal».** Más flexible de lo necesario (permitiría dos agentes en un canal, que no tiene sentido) y duplicaría lo que ya guardan páginas, TikTok y embudos.

## Diseño

### Datos

- `whatsapp_connections.botId` (nuevo, opcional, FK a `agent_configs`, `ON DELETE SET NULL`). Se rellena con el agente que tenía ese número en `agent_configs.channelId`.
- `agent_configs.channelId` deja de usarse. La columna **no se borra** en esta migración (así el código anterior seguiría arrancando si hubiera que volver atrás); se borra en una posterior.
- Las páginas (`messengerBotId`, `instagramBotId`), TikTok (`botId`) y los embudos (`botId`) ya guardan su agente: no cambian.

### API

- `GET /bots` añade `targets`: los sitios asignables de cada tipo, cada uno con el agente que tiene hoy. Solo los que están en uso: números activos, páginas activas con ese canal encendido, cuentas de TikTok activas y todos los embudos.
- Cada agente trae `attends`: los ids de lo que tiene asignado, por tipo. Desaparecen `channelId` y `channel`.
- Crear y editar aceptan `attends` (parcial, por tipo). Lo que llega de un tipo es la lista completa de ese tipo para el agente: lo marcado se le asigna (quitándoselo a quien lo tuviera) y lo suyo que ya no viene se suelta. Solo se sueltan sitios en uso, para no perder la asignación de un número desconectado.
- Un id que no existe o no está en uso: error 400 claro.
- Quién contesta (`resolveForConversation`): mismo orden; el del número se lee ahora del número.
- La ficha del número (Ajustes › Canales) ya no le quita el agente a otro número.

### Pantalla del agente

- En lo esencial, «Atiende» pasa a «Dónde contesta»: un resumen que lleva a la pestaña nueva. Si no contesta en ningún sitio, el aviso sigue a la vista.
- Pestaña nueva «Dónde contesta»:
  - «Agente principal» (todo lo que no tenga agente propio, también lo que se conecte después) o «Solo donde yo elija». El principal no deja de serlo desde su propia ficha: se releva eligiendo «Agente principal» en otro.
  - Casillas por canal. Cada fila dice quién contesta hoy ahí; al marcar algo de otro agente dice a quién se le quita.
  - Embudos aparte, con su regla: mandan sobre el canal.
  - «Cómo se decide quién contesta», en tres pasos.
- La lista de agentes resume dónde contesta cada uno.

### Decisiones de Claude (el dueño puede cambiarlas)

- La sección va como pestaña, con el resumen siempre a la vista arriba.
- El principal también puede marcar sitios concretos (le quedan aunque otro pase a ser el principal).
- Los canales sin nada conectado se nombran en una línea con enlace a Ajustes › Canales, sin grupo vacío.
- No se borra todavía la columna vieja.

## Pruebas

- API con doble de Prisma: varios números, quitar a otro, soltar, cada tipo de canal, ids inválidos, orden de las reglas, agente pausado.
- Migración sobre la base local con datos del formato anterior.
- Navegador de punta a punta (PC y celular): marcar, guardar, ver reflejado en Ajustes › Canales y en la lista.
