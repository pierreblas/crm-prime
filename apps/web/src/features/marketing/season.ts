/**
 * La temporada de Navidad de la web pública: cuándo nieva en la portada y cuándo el logo de la
 * página de enlaces lleva gorro. Va aparte de snow.ts para que también lo pueda leer el servidor
 * (aquel trae un hook del navegador).
 */

/** Del 1 de diciembre al 6 de enero (Reyes). Después se apaga sola. */
export function isSnowSeason(d: Date): boolean {
  const month = d.getMonth();
  return month === 11 || (month === 0 && d.getDate() <= 6);
}
