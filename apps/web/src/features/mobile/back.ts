/**
 * Qué hace el botón «atrás» de Android dentro de la app del celular.
 *
 * La app es la web, y la web guarda en su historial todo el camino: el
 * buscador de empresas, la pantalla de acceso y, después, el panel. Si «atrás»
 * siguiera ese historial tal cual, recién entrado te devolvería a la pantalla
 * de acceso. En una app eso no pasa: una vez dentro, la pantalla por la que
 * entraste ya no está detrás.
 *
 * Aquí solo se decide; quien lo ejecuta es `bridge.ts`.
 */

export type BackAction = "back" | "minimize";

/** Pantallas por las que se entra: acceso, alta y el pase entre direcciones. */
const ENTRY = /^\/(login|register|signup|handoff|auth)(\/|$)/;

export function isEntryPath(pathname: string): boolean {
  return ENTRY.test(pathname);
}

export interface BackInput {
  /** El teléfono dice que hay una página anterior. */
  canGoBack: boolean;
  /** Con la sesión iniciada: el panel está en pantalla. */
  inside: boolean;
  /**
   * Ruta de la página anterior dentro de esta misma dirección. `null` si en
   * esta dirección no hay ninguna (la anterior, si existe, es de otra: el
   * `driony.com` desde el que se llegó a `tu-empresa.driony.com`). `undefined`
   * si el navegador no lo sabe decir.
   */
  previous: string | null | undefined;
}

export function backAction({ canGoBack, inside, previous }: BackInput): BackAction {
  // Sin nada detrás, la app se va a segundo plano (no se cierra).
  if (!canGoBack) return "minimize";
  // Dentro del panel, lo de detrás solo vale si también es del panel.
  if (inside && previous !== undefined && (previous === null || isEntryPath(previous))) return "minimize";
  return "back";
}
