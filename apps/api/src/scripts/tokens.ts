/**
 * Los accesos de Meta guardados (páginas de Facebook y números de WhatsApp),
 * desde la terminal. Nunca imprime un acceso.
 *
 *   estado      cuántos hay, cuántos van cifrados y si este servidor puede abrirlos
 *   cifrar      cifra los que sigan en claro (la API ya lo hace sola al arrancar)
 *   descifrar   los deja en claro: SOLO justo antes de volver a una versión
 *               anterior al 21-12-2026, que no sabe leerlos cifrados
 *
 * En producción, dentro del contenedor de la API:
 *   docker compose --env-file .env.production -f docker-compose.prod.yml exec api node dist/scripts/tokens.js estado
 * En desarrollo:
 *   npm run tokens --workspace=apps/api -- estado
 */
import { existsSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { convertStoredTokens } from "../infra/prisma/sealed-tokens";

for (const file of ["../../.env", ".env"]) {
  if (existsSync(file) && typeof process.loadEnvFile === "function") process.loadEnvFile(file);
}

const MODES = { estado: "report", cifrar: "seal", descifrar: "open" } as const;

async function main(): Promise<number> {
  const mode = MODES[process.argv[2] as keyof typeof MODES];
  if (!mode) {
    console.error("Uso: tokens <estado|cifrar|descifrar>");
    return 1;
  }
  const db = new PrismaClient();
  try {
    // En una transacción: o se convierten todos o ninguno, y con todas las empresas a la vista.
    const report = await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_org', '*', true)`;
        return convertStoredTokens(tx, mode);
      },
      { timeout: 120_000 },
    );
    for (const r of report) {
      console.log(
        `${r.label}: ${r.total} · cifrados ${r.sealed} · en claro ${r.plain}` +
          (r.unreadable ? ` · ⚠ ${r.unreadable} no se pueden abrir` : "") +
          (mode === "report" ? "" : ` · cambiados ahora ${r.changed}`),
      );
    }
    return report.some((r) => r.unreadable) ? 1 : 0;
  } finally {
    await db.$disconnect();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error((e as Error).message);
    process.exit(1);
  },
);
