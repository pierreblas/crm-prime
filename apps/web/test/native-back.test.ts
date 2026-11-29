/**
 * El botón «atrás» de Android dentro de la app del celular: una vez dentro,
 * no puede devolverte a la pantalla por la que entraste.
 *
 *   npm run test:back --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { backAction, isEntryPath } from "../src/features/mobile/back";

test("las pantallas por las que se entra", () => {
  for (const p of ["/login", "/login/forgot", "/login/reset", "/register", "/signup", "/handoff", "/auth/expired"]) {
    assert.equal(isEntryPath(p), true, p);
  }
  for (const p of ["/", "/account", "/contacts", "/loginx", "/settings/login", "/docs/login"]) {
    assert.equal(isEntryPath(p), false, p);
  }
});

test("recién entrado: detrás de la bandeja está el acceso → la app se va a segundo plano", () => {
  assert.equal(backAction({ canGoBack: true, inside: true, previous: "/login" }), "minimize");
  assert.equal(backAction({ canGoBack: true, inside: true, previous: "/signup" }), "minimize");
});

test("recién entrado desde otra dirección (driony.com → tu-empresa.driony.com): tampoco se sale del panel", () => {
  // En la dirección de la empresa no hay página anterior, pero el teléfono sí la tiene: es la de driony.com.
  assert.equal(backAction({ canGoBack: true, inside: true, previous: null }), "minimize");
});

test("dentro del panel, atrás vuelve a la pantalla anterior", () => {
  assert.equal(backAction({ canGoBack: true, inside: true, previous: "/" }), "back");
  assert.equal(backAction({ canGoBack: true, inside: true, previous: "/contacts" }), "back");
});

test("sin página anterior, la app se va a segundo plano", () => {
  assert.equal(backAction({ canGoBack: false, inside: true, previous: null }), "minimize");
  assert.equal(backAction({ canGoBack: false, inside: false, previous: null }), "minimize");
});

test("antes de entrar, atrás sigue el camino normal (del acceso de la empresa al buscador de empresas)", () => {
  assert.equal(backAction({ canGoBack: true, inside: false, previous: null }), "back");
  assert.equal(backAction({ canGoBack: true, inside: false, previous: "/login" }), "back");
});

test("si el navegador no sabe decir cuál es la anterior, se comporta como antes", () => {
  assert.equal(backAction({ canGoBack: true, inside: true, previous: undefined }), "back");
});
