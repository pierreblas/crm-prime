# El Copiloto con voz: se le habla y responde hablando

21-12-2026. Pedido del dueño: «al copiloto como un asistente, que te hable y responda con audio, ponerle voz». Decidió que el costo «se descuenta de los tokens del plan».

## Qué se quiere

- Hablarle en vez de escribir, sobre todo en el celular.
- Que responda en voz alta, con una voz natural.
- Que siga siendo seguro: lo que propone hacer se confirma con el botón.

## Qué no

- Conversación en vivo (interrumpirlo, que conteste al instante): es otro tipo de modelo, más caro, y obligaría a rehacer las protecciones del Copiloto (no inventar precios, no decir «ya lo hice», permisos).
- Confirmar la tarjeta con la voz: un «sí» mal oído no debe mover una oportunidad.

## Lo que se encontró al mirar los precios

- OpenAI **apaga el 6-01-2027** su «texto a voz» de siempre (`/v1/audio/speech`: `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts`). El relevo que da, `gpt-realtime-2.1-mini`, solo habla por una sesión de la API Realtime (WebSocket) y avisa de que «puede no coincidir palabra por palabra».
- OpenAI **apaga el 26-02-2027** `whisper-1` y los `gpt-4o-*-transcribe` (Driony usaba `gpt-4o-mini-transcribe`). El relevo para archivos es `gpt-transcribe`: mismo punto de entrada, acepta palabras clave, se cobra por minuto (0,0045 USD) y no reporta tokens.

## Enfoques para la voz de respuesta

1. **Realtime de OpenAI, leyendo un resumen ya escrito y comprobando lo dicho (elegido).** Misma clave de siempre, sin nada que configurar. Como el modelo conversa y no «lee», se compara su transcripción con el texto: casi todas las palabras y todas las cifras; si no coincide se repite una vez y, si insiste, lo dice la voz del aparato.
2. **ElevenLabs.** Lee tal cual y suena muy bien, pero es otro proveedor, otra clave que el dueño tendría que poner y otra factura.
3. **Solo la voz del navegador.** Gratis y exacta, pero en muchas computadoras suena a robot. Queda como respaldo.

## Cómo quedó

**Hablarle** (`POST /ai/admin-copilot/transcribe`, todo el equipo): el micrófono graba hasta 60 s, el audio se pasa a texto con `gpt-transcribe` y se pregunta como siempre (aparece escrito en el hilo). Lleva de pista los nombres propios de la cuenta: equipo, etapas, etiquetas y los clientes recientes que esa persona puede ver. El audio no se guarda.

**Responde con voz** (`POST /ai/admin-copilot/speak`): solo si la pregunta fue hablada y el altavoz está encendido. Dice `speech`, un resumen de una o dos frases (240 caracteres) que sale en código de la respuesta ya escrita: sin formato, sin enlaces, sin el mensaje para el cliente y sin tablas. El audio vuelve como WAV.

**Costo, del cupo del plan:**

- Dictado: 20 tokens por segundo de audio (lo que reportaba el modelo anterior, para que el cupo de los clientes no cambie con el relevo).
- Voz: convertida a tokens del plan por lo que costó de verdad (`voiceCostTokens`), porque un token de audio cuesta 80 veces uno del plan. Medido: una respuesta de 9 a 10 s son unos 15.000 a 18.000 tokens; la pregunta misma, unos 12.000.

**De paso:** el dictado de toda la app (notas de voz de clientes, «Dictar» al armar un agente) pasa a `gpt-transcribe`. A Driony le cuesta un 50 % más por minuto que el modelo anterior (0,0045 frente a 0,003 USD); a los clientes se les descuenta lo mismo que antes.

## Decisiones tomadas sin consultar (se pueden cambiar)

- La voz viene encendida cuando se le habla; cada persona la silencia con el altavoz y se recuerda.
- Lo dictado se envía solo, sin pasar por el cuadro de escribir: la tarjeta es la red.
- Voz `marin` (la que OpenAI recomienda); se cambia con `AI_VOICE` sin desplegar código.
- Relevar ya el modelo de dictado de toda la app, dos meses antes del apagado.
- `ws` declarado como dependencia de la API (ya venía instalado por socket.io).

## Probado

- 12 pruebas nuevas (`test:copilotvoice`) y las del Copiloto.
- Navegador de punta a punta con modelos reales, 36 comprobaciones: un audio de verdad entra por el micrófono (el navegador usa un archivo como micrófono), se entiende con los nombres bien, sale la tarjeta, lo dice en voz alta, se confirma con el botón y se deshace; altavoz silenciado (no gasta); voz del servidor caída (habla el aparato); escribir (no habla); cancelar y Escape; celular; un vendedor.
- 10 frases leídas por la voz real: las 10 iguales al texto, cifras incluidas.
- Sin probar: una persona hablando con ruido de fondo y acentos distintos (el audio de prueba lo generó una voz sintética), iPhone/Safari y la app de Android.
