/**
 * La respuesta hablada del Copiloto, en partes para que empiece a sonar antes.
 *
 *   npm run test:speechparts --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { speechParts } from "../src/features/copilot/speech-parts";

test("una respuesta de varias frases se parte en la primera y el resto, sin perder ni cambiar nada", () => {
  const said = "Tienes 14 chats esperando respuesta; el que más, hace 3 días. El siguiente es Carlos Prueba, que preguntó por la talla 42. El resto está en pantalla.";
  const parts = speechParts(said);
  assert.deepEqual(parts, [
    "Tienes 14 chats esperando respuesta; el que más, hace 3 días.",
    "El siguiente es Carlos Prueba, que preguntó por la talla 42. El resto está en pantalla.",
  ]);
  assert.equal(parts.join(" "), said, "juntas dicen lo mismo");
  // La coletilla sola también da para una segunda parte.
  assert.deepEqual(speechParts("Tienes 14 chats esperando respuesta; el que más, hace 3 días. El resto está en pantalla."), [
    "Tienes 14 chats esperando respuesta; el que más, hace 3 días.",
    "El resto está en pantalla.",
  ]);
  // Preguntas y exclamaciones también cierran frase.
  assert.deepEqual(speechParts("¿Quieres que mueva la oportunidad de Carlos a Ganado? Confírmalo en la tarjeta de abajo."), [
    "¿Quieres que mueva la oportunidad de Carlos a Ganado?",
    "Confírmalo en la tarjeta de abajo.",
  ]);
  assert.deepEqual(speechParts("You have 14 chats waiting and the oldest has waited 3 days. The rest is on your screen."), [
    "You have 14 chats waiting and the oldest has waited 3 days.",
    "The rest is on your screen.",
  ]);
});

test("si la primera frase es larga, lo primero que suena se corta antes: en dos puntos o punto y coma", () => {
  // Respuestas reales del Copiloto (23-12-2026): con la primera frase entera, la voz tardaba de 2 a 3,5 s en empezar.
  const said =
    "En todo el equipo hay 1 oportunidad parada (3 días o más sin mensajes): Carlos Prueba — Zapatillas Runner Pro, en Contactado, por 189 PEN. Está sin responsable asignado y su último mensaje fue hace 3 días: abrir chat. El resto está en pantalla.";
  const parts = speechParts(said);
  assert.equal(parts[0], "En todo el equipo hay 1 oportunidad parada (3 días o más sin mensajes):");
  assert.equal(parts.join(" "), said);
  assert.deepEqual(speechParts("Dejé preparados tres cambios para Carlos Prueba: mover su oportunidad a Propuesta enviada y asignar el chat a Ana Soto. Confírmalos en la tarjeta."), [
    "Dejé preparados tres cambios para Carlos Prueba:",
    "mover su oportunidad a Propuesta enviada y asignar el chat a Ana Soto. Confírmalos en la tarjeta.",
  ]);
  // Las horas no son dos puntos de pausa.
  assert.deepEqual(speechParts("La cita de Carlos Prueba quedó para mañana a las 10:30 en la tienda del centro. El resto está en pantalla."), [
    "La cita de Carlos Prueba quedó para mañana a las 10:30 en la tienda del centro.",
    "El resto está en pantalla.",
  ]);
});

test("una coma solo parte cuando, sin ella, lo primero que suena sería muy largo", () => {
  // La primera frase tiene 190 letras y ni dos puntos ni punto y coma: se corta en la coma.
  const long =
    "Carlos Prueba tiene dos oportunidades abiertas en la etapa de propuesta enviada desde hace dos semanas, y la más grande es de 320 soles por las zapatillas que pidió el mes pasado en la tienda. El resto está en pantalla.";
  const parts = speechParts(long);
  assert.equal(parts[0], "Carlos Prueba tiene dos oportunidades abiertas en la etapa de propuesta enviada desde hace dos semanas,");
  assert.equal(parts.join(" "), long);
  // Con una frase de largo normal, las comas se dejan en paz.
  assert.deepEqual(speechParts("La más grande es Zapatillas Runner Pro, por 320 soles, y lleva 4 días sin respuesta. El resto está en pantalla."), [
    "La más grande es Zapatillas Runner Pro, por 320 soles, y lleva 4 días sin respuesta.",
    "El resto está en pantalla.",
  ]);
  // Y nunca dentro de un paréntesis, aunque la frase sea larga.
  const paren =
    "Carlos Prueba (el de Lima, que escribió ayer por la tarde) tiene dos oportunidades abiertas y una de ellas lleva cuatro días parada sin respuesta de nadie del equipo";
  assert.deepEqual(speechParts(paren), [paren]);
});

test("una respuesta larga sale en tres partes: cada una cabe en lo que dura sonando la anterior", () => {
  const said =
    "Carlos Prueba tiene dos oportunidades abiertas. La más grande es Zapatillas Runner Pro, por trescientos veinte soles, y lleva cuatro días sin respuesta. Te dejé un borrador para escribirle hoy.";
  const parts = speechParts(said);
  assert.deepEqual(parts, [
    "Carlos Prueba tiene dos oportunidades abiertas.",
    "La más grande es Zapatillas Runner Pro, por trescientos veinte soles, y lleva cuatro días sin respuesta.",
    "Te dejé un borrador para escribirle hoy.",
  ]);
  // Por larga que sea, cuatro partes como mucho; y siempre dicen lo mismo, en orden.
  const many = Array.from({ length: 9 }, (_, i) => `La oportunidad número ${i + 1} sigue esperando una respuesta.`).join(" ");
  const cut = speechParts(many);
  assert.ok(cut.length >= 3 && cut.length <= 4, String(cut.length));
  assert.equal(cut.join(" "), many);
  for (let i = 1; i < cut.length - 1; i++) assert.ok(cut[i]!.length <= 3 * cut[i - 1]!.length - 30, `la parte ${i + 1} (${cut[i]!.length}) no cabe tras la ${i} (${cut[i - 1]!.length})`);
});

test("lo corto se dice entero: una frase, o dos que no dan para partir", () => {
  assert.deepEqual(speechParts("No tienes oportunidades paradas."), ["No tienes oportunidades paradas."]);
  assert.deepEqual(speechParts("Listo. Confírmalo en la tarjeta."), ["Listo. Confírmalo en la tarjeta."]);
  assert.deepEqual(speechParts("  "), []);
  // Una sola frase sin pausas no tiene dónde partirse.
  const one = "Dejé preparado el cambio de etapa de la oportunidad de Carlos Prueba a Propuesta enviada y la asignación del chat a Ana Soto.";
  assert.deepEqual(speechParts(one), [one]);
  // Si el resto sería un suspiro, tampoco.
  assert.deepEqual(speechParts("Tienes 14 chats esperando respuesta; el que más, hace 3 días. Míralos."), [
    "Tienes 14 chats esperando respuesta; el que más, hace 3 días. Míralos.",
  ]);
});

test("la primera parte nunca es tan corta que se acabe antes de que llegue la segunda", () => {
  // «Sí.» no basta: se sigue hasta una frase que dé tiempo.
  const parts = speechParts("Sí. Tienes 5 contactos nuevos esta semana y 2 chats sin responder. El más antiguo es de Carlos Prueba, de ayer.");
  assert.deepEqual(parts, ["Sí. Tienes 5 contactos nuevos esta semana y 2 chats sin responder.", "El más antiguo es de Carlos Prueba, de ayer."]);
  // Ni unos dos puntos demasiado pronto.
  assert.deepEqual(speechParts("No tienes oportunidades paradas: 0 con 3 días o más sin mensajes. En todo el equipo hay 1 oportunidad parada de 3 abiertas."), [
    "No tienes oportunidades paradas: 0 con 3 días o más sin mensajes.",
    "En todo el equipo hay 1 oportunidad parada de 3 abiertas.",
  ]);
  for (const p of parts) assert.ok(p.length >= 24, p);
});

test("un punto que no acaba la frase no la parte: abreviaturas, cifras y listas", () => {
  const whole = (s: string) => assert.deepEqual(speechParts(s), [s], s);
  // El único punto seguido de mayúscula es el de «Sr.», y la frase no es tan larga como para cortar en la coma.
  whole("La oportunidad de más valor esta semana es la del Sr. Carlos Prueba, por 1.890 soles en total");
  // Los puntos y comas de las cifras no llevan espacio detrás.
  whole("Esta semana entraron 12 oportunidades por 4.350 dólares y cerraste 3 de ellas por 1.200,50 soles");
  whole("Hay dos opciones para mover a Carlos en el embudo y son la 1. 2 de ellas ya están cerradas hoy");
  // Con una abreviatura por medio, se parte en la frase siguiente.
  assert.deepEqual(speechParts("La oportunidad de más valor es la del Dr. Luis Prueba, por 1.890 soles. El resto está en pantalla."), [
    "La oportunidad de más valor es la del Dr. Luis Prueba, por 1.890 soles.",
    "El resto está en pantalla.",
  ]);
  // Una cifra al final de la frase sí la cierra.
  assert.deepEqual(speechParts("La oportunidad parada de más valor es de S/ 1.890. El resto está en pantalla."), [
    "La oportunidad parada de más valor es de S/ 1.890.",
    "El resto está en pantalla.",
  ]);
});
