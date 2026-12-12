/**
 * La subida de archivos de la bandeja no pasa por el middleware.
 *
 * Next 15.5 copia el cuerpo de la petición para el middleware (runtime
 * nodejs) y después lo devuelve sin esperar a que termine
 * (`requestData.body.finalize()` sin await en next-server.js). Si el archivo
 * llega en varios trozos, la ruta lo encuentra a medias y falla con
 * «Response body object should not be disturbed or locked»: 2 de cada 20
 * PDF de 1,2 MB en la prueba del 12-12-2026. Además solo copia 10 MB y
 * Driony admite 16. La sesión se renueva antes con /api/bff/session, que sí
 * pasa por el middleware.
 *
 *   npm run test:uploadmiddleware --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config } from "../src/middleware";

const runs = (url: string) => unstable_doesMiddlewareMatch({ config, url });

test("subir un archivo no pasa por el middleware", () => {
  assert.equal(runs("/api/bff/media"), false);
});

test("todo lo demás sigue pasando: descargar un archivo, renovar la sesión, el resto del BFF y las páginas", () => {
  assert.equal(runs("/api/bff/media/4d654c60-9713-4c6d-8272-261505d55677"), true);
  assert.equal(runs("/api/bff/session"), true);
  assert.equal(runs("/api/bff/conversations"), true);
  assert.equal(runs("/api/bff/mediafoo"), true, "solo esa ruta exacta");
  assert.equal(runs("/"), true);
  assert.equal(runs("/settings"), true);
  assert.equal(runs("/api/auth/session"), false, "como antes");
});
