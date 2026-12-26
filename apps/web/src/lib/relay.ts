const JSON_HEADERS = { "content-type": "application/json" };

// Estados que por norma no llevan cuerpo: Node rechaza crear una respuesta
// con cualquiera de ellos y un cuerpo, aunque sea vacío.
const NO_BODY = new Set([101, 103, 204, 205, 304]);

/**
 * Reenvía al navegador la respuesta de la API. Sin módulos de Next para poder
 * probarla sola (test/relay.test.ts).
 */
export async function relay(res: Response): Promise<Response> {
  if (NO_BODY.has(res.status)) return new Response(null, { status: res.status });
  const text = await res.text();
  return new Response(text, { status: res.status, headers: JSON_HEADERS });
}
