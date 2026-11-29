/**
 * Escribe la configuración de la app a partir de dónde vive tu Driony.
 *
 *   DRIONY_APP_URL     la dirección donde se entra (por defecto https://driony.com/login)
 *   DRIONY_APP_HOSTS   dominios por los que la app puede navegar, separados por coma
 *                      (por defecto el de la dirección y sus subdominios)
 *
 * Genera dos archivos, que van al repositorio con los valores de Driony:
 *   capacitor.config.json   lo que lee la app al compilarse
 *   www/config.js           lo que lee la pantalla de arranque
 *
 * Una instalación propia:   DRIONY_APP_URL=https://crm.tu-empresa.com npm run sync
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const start = new URL(process.env.DRIONY_APP_URL?.trim() || "https://driony.com/login");
const local = start.protocol === "http:";
if (local && !/^(localhost|127\.0\.0\.1|10\.0\.2\.2)$/.test(start.hostname)) {
  throw new Error("DRIONY_APP_URL tiene que ser https (http solo vale para probar en tu máquina)");
}

// Al probar en tu máquina van dos entradas: el nombre solo (Capacitor decide con él si un enlace
// se queda en la app) y la dirección con su puerto (por ahí abre el canal para hablar con el teléfono).
const hosts = (process.env.DRIONY_APP_HOSTS?.trim() || (local ? `${start.hostname},${start.origin}` : `${start.hostname},*.${start.hostname}`))
  .split(",")
  .map((h) => h.trim())
  .filter(Boolean);

const config = {
  appId: process.env.DRIONY_APP_ID?.trim() || "com.driony.app",
  appName: process.env.DRIONY_APP_NAME?.trim() || "Driony",
  webDir: "www",
  backgroundColor: "#07303a",
  server: {
    androidScheme: "https",
    // Fuera de estos dominios, un enlace se abre en el navegador del teléfono.
    allowNavigation: hosts,
    // Si la web no carga (sin internet), esta pantalla en vez del error del sistema.
    errorPath: "offline.html",
    // Solo al probar contra tu máquina: http y otro nombre para lo que la app lleva dentro.
    ...(local ? { cleartext: true, hostname: "driony-app.local" } : {}),
  },
  android: { backgroundColor: "#07303a" },
};

writeFileSync(join(root, "capacitor.config.json"), `${JSON.stringify(config, null, 2)}\n`);
writeFileSync(
  join(root, "www", "config.js"),
  `// Generado por scripts/configure.mjs: no lo edites a mano.\nwindow.DRIONY_APP = ${JSON.stringify({ start: start.toString(), hosts }, null, 2)};\n`,
);
console.log(`App configurada para ${start.origin} (${hosts.join(", ")})`);
