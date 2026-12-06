import { tenancyMode } from "../../infra/tenant/tenant.context";

/**
 * Desarrollo local: una sola empresa y fuera de producción.
 *
 * Es el único sitio donde valen los atajos que permiten probar sin cuenta de
 * Meta (simular un mensaje entrante, recibir un webhook sin firma). En la
 * nube nunca: ahí un atajo es de todas las empresas a la vez. Y tampoco en
 * una instalación propia en marcha: la imagen de Docker corre con
 * `NODE_ENV=production`.
 */
export function isLocalDev(nodeEnv: string | undefined = process.env.NODE_ENV, mode: "single" | "multi" = tenancyMode): boolean {
  return mode !== "multi" && nodeEnv !== "production";
}
