# Chat de soporte en la app + consola con menú lateral

Fecha: 2026-12-16. Aprobado por el usuario en el chat («go, hagámoslo como dices»).

## Por qué

Los clientes no tienen cómo pedir ayuda desde Driony (solo «Reportar un problema»,
que no tiene respuesta). El usuario quiere que pidan soporte dentro de la app, que un
asesor de Driony responda en ese mismo chat, y que el equipo de Driony lo trabaje como
un mini CRM con equipo, visible también desde la consola (admin.driony.com).

## Enfoques

1. **Elegido: el soporte entra a la cuenta de empresa de Driony (`drionycrm`) como un
   canal más («Soporte»).** El equipo son los usuarios de esa cuenta y usan la Bandeja de
   siempre: asignar, notas, etiquetas, respuestas rápidas, app del celular, avisos. La
   consola resume y enlaza.
2. Bandeja propia dentro de la consola con cuentas de equipo nuevas: todo desde cero,
   dos bandejas que mantener, peor primera versión. Descartado.

## Decisiones del usuario

- Opción 1, con la cuenta `drionycrm.driony.com`.
- Menú lateral en la consola, ver opiniones, pruebas con fallos, pensar en volumen.

## Decisiones de Claude (a revisar por el usuario)

- La cuenta que atiende se elige en la consola (Soporte), no en el servidor.
- La IA de `drionycrm` no contesta el soporte: la conversación nace con la IA apagada y
  no dispara automatizaciones, flujos, embudo ni conversiones de Meta.
- Primera versión solo texto (en los dos sentidos). Un adjunto del asesor se rechaza al
  instante, antes de encolarlo, con un motivo claro (no se queda «en cola» reintentando).
- El cliente ve «Soporte de Driony», no el nombre del asesor.
- Solo usuarios de empresas (no la cuenta de la consola) abren el chat. Cada persona
  tiene su propio hilo; la consola agrupa por empresa.

## Cómo funciona

- **Del lado del cliente** (cualquier usuario de una empresa): «Hablar con soporte» en el
  menú «?» abre un panel con el chat. Sus mensajes y las respuestas se guardan en su
  propia empresa (`support_messages`, con RLS), así que leer su chat nunca cruza empresas.
- **Entrega al equipo**: cada mensaje del cliente se copia a la Bandeja de la cuenta de
  soporte (contacto «SOP.<usuario>» con nombre, correo, empresa, subdominio y plan;
  conversación `channelKind = "support"`). Si no hay cuenta configurada o falla, el
  mensaje queda «pendiente» y se entrega al configurarla o en el siguiente intento.
- **Respuesta**: el asesor responde en la Bandeja; el envío de un mensaje de canal
  «support» lo copia al hilo del cliente y avisa en vivo a su navegador (y numerito en
  el «?»). Sin ventana de 24 h.
- **Leído**: cuando el cliente abre el chat, los mensajes del asesor quedan como leídos
  en la Bandeja.

## Consola

- Menú lateral en vez de pestañas: Resumen, Empresas, Soporte, Opiniones, Pagos,
  Publicidad, Referidos, Implementaciones, Salud, Diario. La sección va en la URL.
- **Soporte**: cuenta que atiende, chats abiertos, sin responder, sin asignar, mediana de
  primera respuesta, empresas que más escriben, mensajes pendientes de entregar y lista
  de hilos con enlace a la Bandeja de la cuenta de soporte.
- **Opiniones** (antes «Feedback»): promedio de estrellas, reparto, tendencia frente al
  periodo anterior; responder a una opinión manda la respuesta por el chat de soporte
  de esa persona.
- Ficha de empresa: sus hilos de soporte.

## Volumen y fallos

- Límite por persona (mensajes por minuto y por día) y largo máximo del texto.
- El chat carga por partes (los últimos N, y «ver anteriores»).
- Índices por empresa+persona y por fecha; las cifras de la consola en SQL agregado.
- Reintentos idempotentes (una respuesta no se copia dos veces).
- La entrega va por persona y en tandas: el contacto y el chat de la Bandeja se buscan una
  vez por tanda y solo se copian los mensajes, en el orden en que el cliente los escribió.
  Un atraso grande (la cuenta estuvo sin elegir) sale en pasadas seguidas, 4 personas a la
  vez: 1.800 mensajes de 600 personas llegaron en 45 s en la prueba local.
- Pruebas: lógica pura (límites, cifras, filtros), y en el navegador con dos empresas:
  sin cuenta de soporte (pendiente → se entrega al configurarla), asesor responde,
  numerito, leído, otra empresa no ve nada, límite por minuto, adjunto rechazado.

## Fuera de esta versión

- Adjuntos y capturas de pantalla.
- Aviso por correo o al celular si el cliente no leyó la respuesta.
- Que la IA de `drionycrm` conteste primero.

## Comunidad (agregado el mismo día)

- El usuario pasó el enlace del grupo de WhatsApp (`chat.whatsapp.com/IoVVyyjZ6niENc9sOx0AOj`).
- Sale en el menú «?» («Únete a la comunidad», junto a «Hablar con soporte») y como
  tarjeta al final de «Primeros pasos». Solo en la nube (con `SAAS_BASE_DOMAIN`).
- Decisión de Claude: lo ven todos los usuarios de la empresa, también los vendedores
  (el usuario no dijo lo contrario). El enlace vive en `apps/web/src/lib/community.ts`.
- Desde el mismo día, también al terminar el alta (`SignupForm`): «Tu prueba de 7 días ya empezó», con el botón
  del grupo. Lo abre en otra pestaña y esta sigue al panel; sin elegir, entra sola en 25 s (el pase de entrada
  caduca en dos minutos). Quien eligió pagar un plan va directo al pago, sin la invitación.
