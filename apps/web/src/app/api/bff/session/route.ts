import { requireAccessToken } from "@/lib/api";

/**
 * Renueva la sesión si está por caducar, y nada más. El trabajo lo hace el
 * middleware, por el que esta ruta sí pasa: lo usa quien va a llamar a una
 * ruta que no pasa por él (subir un archivo, ver middleware.ts). Sin sesión
 * responde como el resto del BFF, para que el navegador mande a entrar.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const token = await requireAccessToken();
  if (token instanceof Response) return token;
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}
