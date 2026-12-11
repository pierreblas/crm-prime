import { apiForward, relay } from "@/lib/api";

/**
 * Cobro del plan y de los tokens extra (Ajustes › Plan). Solo se reenvían
 * estas rutas, cada una con sus métodos; el estado del cobro llega con el plan
 * (/api/bff/plans/me), así que aquí no hace falta la raíz.
 */
const ROUTES: { re: RegExp; methods: string[] }[] = [
  { re: /^checkout$/, methods: ["POST"] },
  // La cifra antes de cobrar (precio, saldo de referidos y lo que queda por pagar).
  { re: /^quote$/, methods: ["POST"] },
  { re: /^payments\/[A-Za-z0-9_-]+$/, methods: ["GET"] },
  { re: /^card$/, methods: ["POST", "DELETE"] },
  { re: /^cancel$/, methods: ["POST"] },
  { re: /^reactivate$/, methods: ["POST"] },
];

type Ctx = { params: Promise<{ path: string[] }> };

async function forward(req: Request, { params }: Ctx) {
  const path = (await params).path.join("/");
  const route = ROUTES.find((r) => r.re.test(path) && r.methods.includes(req.method));
  if (!route) {
    return new Response(JSON.stringify({ message: "No encontrado" }), { status: 404 });
  }
  const body = req.method === "POST" ? await req.text() : undefined;
  return relay(await apiForward(`/billing/${path}`, { method: req.method, ...(body ? { body } : {}) }));
}

export const GET = forward;
export const POST = forward;
export const DELETE = forward;
