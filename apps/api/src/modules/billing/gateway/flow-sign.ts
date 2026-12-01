import { createHmac } from "node:crypto";

/**
 * La firma que exige Flow en cada llamada (parámetro `s`): los parámetros
 * ordenados por nombre, cada nombre pegado a su valor sin separador, y
 * HMAC-SHA256 de esa cadena con la clave secreta, en hexadecimal.
 * Ejemplo de la documentación: «amount5000apiKeyXXXX-XXXX-XXXXcurrencyCLP».
 */
export function flowSign(params: Record<string, string | number>, secret: string): string {
  const toSign = Object.keys(params)
    .filter((k) => k !== "s")
    .sort()
    .map((k) => `${k}${params[k]}`)
    .join("");
  return createHmac("sha256", secret).update(toSign).digest("hex");
}
