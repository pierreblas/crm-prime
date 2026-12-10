import { COUNTRIES } from "@crm/shared";

/** País por la zona horaria del equipo: dice dónde está la persona mejor que el idioma del navegador. */
const PAIS_POR_ZONA: Record<string, string> = {
  "America/Lima": "PE",
  "America/Mexico_City": "MX",
  "America/Monterrey": "MX",
  "America/Tijuana": "MX",
  "America/Cancun": "MX",
  "America/Bogota": "CO",
  "America/Santiago": "CL",
  "America/Guayaquil": "EC",
  "America/La_Paz": "BO",
  "America/Asuncion": "PY",
  "America/Montevideo": "UY",
  "America/Caracas": "VE",
  "America/Guatemala": "GT",
  "America/El_Salvador": "SV",
  "America/Tegucigalpa": "HN",
  "America/Managua": "NI",
  "America/Costa_Rica": "CR",
  "America/Panama": "PA",
  "America/Sao_Paulo": "BR",
  "America/New_York": "US",
  "America/Chicago": "US",
  "America/Denver": "US",
  "America/Los_Angeles": "US",
  "Europe/Madrid": "ES",
};

/** El país con el que arranca el campo del WhatsApp. Sin pistas, Perú. */
export function paisProbable(): string {
  try {
    const zona = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    const porZona = PAIS_POR_ZONA[zona] ?? (zona.startsWith("America/Argentina/") ? "AR" : undefined);
    if (porZona) return porZona;
    const region = new Intl.Locale(navigator.language).maximize().region;
    if (region && COUNTRIES.some((c) => c.code === region)) return region;
  } catch {
    /* sin Intl: se queda el de por defecto */
  }
  return "PE";
}
