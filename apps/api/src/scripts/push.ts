/**
 * Los avisos al celular, desde la terminal.
 *
 *   check    comprueba la cuenta de Firebase: que Google la acepta y que
 *            Firebase deja enviar con ella. No envía nada a ningún celular.
 *
 * En producción, dentro del contenedor de la API:
 *   docker compose --env-file .env.production -f docker-compose.prod.yml exec api node dist/scripts/push.js check
 * En desarrollo:
 *   npm run push --workspace=apps/api -- check
 *
 * Nunca imprime la clave. El aviso de prueba a un celular de verdad se manda
 * desde la app: Mi cuenta › Avisos en el celular › Probar.
 */
import { existsSync } from "node:fs";
import { explainPushError, FcmSender } from "../modules/push/fcm.sender";
import { describePushConfig, pushConfig, PushConfigError, type FcmConfig } from "../modules/push/push.config";
import { testNotice } from "../modules/push/push.rules";

const RUN = "node dist/scripts/push.js";

// En desarrollo las variables están en el .env; en producción ya vienen del compose (y no se pisan).
for (const file of ["../../.env", ".env"]) {
  if (existsSync(file) && typeof process.loadEnvFile === "function") process.loadEnvFile(file);
}

async function check(): Promise<number> {
  let config: FcmConfig | null;
  try {
    config = pushConfig();
  } catch (e) {
    console.error(e instanceof PushConfigError ? e.message : String(e));
    return 1;
  }
  for (const line of describePushConfig(config)) console.log(line);
  if (!config) {
    console.log("\nPara activarlos: en Firebase › Configuración del proyecto › Cuentas de servicio, genera una clave privada.");
    console.log("Pon el archivo en FCM_SERVICE_ACCOUNT (en base64, en una sola línea) y vuelve a levantar la API.");
    return 1;
  }

  const sender = new FcmSender(config);
  console.log("");
  try {
    process.stdout.write("  Pedir permiso a Google con la cuenta de servicio… ");
    await sender.accessToken();
    console.log("bien");
  } catch (e) {
    console.log("FALLÓ");
    console.error(`\n${explainPushError((e as Error).message)}`);
    return 1;
  }

  // Un envío de ensayo a un celular que no existe: Firebase lo revisa todo y no
  // entrega nada. Que conteste «ese celular no vale» es la respuesta buena.
  process.stdout.write("  Preguntar a Firebase si deja enviar… ");
  const r = await sender.send("comprobacion-de-driony-este-celular-no-existe", testNotice("es"), { dryRun: true });
  if (r.ok || /^(INVALID_ARGUMENT|UNREGISTERED)/.test(r.detail)) {
    console.log("bien");
    console.log(`\nCorrecto: Firebase acepta la cuenta y el proyecto «${config.projectId}» puede enviar avisos.`);
    console.log("Falta probar en un celular: abre la app, acepta los avisos y toca «Probar» en Mi cuenta › Avisos en el celular.");
    return 0;
  }
  console.log("FALLÓ");
  console.error(`\n${explainPushError(r.detail)}`);
  return 1;
}

async function main(): Promise<number> {
  const [command] = process.argv.slice(2);
  if (command === "check") return check();
  console.log(`Uso:\n  ${RUN} check    comprueba la cuenta de Firebase (no envía nada a ningún celular)`);
  return command ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
