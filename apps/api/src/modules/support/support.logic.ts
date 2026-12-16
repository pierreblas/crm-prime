/**
 * Lo que el chat de soporte decide sin tocar la base: cómo se llama el contacto
 * en la Bandeja de soporte, qué texto llega al cliente desde un mensaje de la
 * Bandeja y cómo se cita una opinión al responderla. Probado en
 * test/support-logic.test.ts.
 */

/** Cómo aparece quien escribe en la Bandeja de soporte: «Ana Pérez · Acme». */
export function supportContactName(user: { name: string | null; email: string }, org: { name: string }): string {
  const who = user.name?.trim() || user.email;
  return `${who} · ${org.name}`.slice(0, 120);
}

/** Lo que se guarda en el contacto para que el equipo sepa a quién atiende. */
export function supportContactInfo(
  user: { name: string | null; email: string; role: string },
  org: { name: string; slug: string; plan: string },
): Record<string, string> {
  return {
    soporte_correo: user.email,
    soporte_empresa: org.name,
    soporte_subdominio: org.slug,
    soporte_plan: org.plan,
    soporte_rol: user.role === "ADMIN" ? "Administrador" : "Vendedor",
  };
}

interface Interactive {
  header?: string | null;
  footer?: string | null;
  buttons?: { title: string }[];
  list?: { rows: { title: string }[] };
  carousel?: { cards: { body?: string | null; button: { title: string } }[] };
}

/**
 * El texto que recibe el cliente por un mensaje del equipo. Por ahora solo
 * texto: los botones y listas se aplanan («1) …»), como en TikTok; un adjunto
 * o una plantilla se rechazan con un motivo que el asesor entiende.
 */
export function supportReplyText(message: { type: string; content: string | null; interactive: unknown }): string {
  const i = message.interactive as Interactive | null;
  const body = message.content ?? "";
  if (i && (i.buttons?.length || i.list || i.carousel)) {
    const options = i.list
      ? i.list.rows.map((r) => r.title)
      : i.carousel
        ? i.carousel.cards.map((c) => c.body ?? c.button.title)
        : (i.buttons ?? []).map((b) => b.title);
    return [i.header, body, ...options.map((t, k) => `${k + 1}) ${t}`), i.footer]
      .filter((t): t is string => !!t?.trim())
      .join("\n");
  }
  if (message.type === "TEMPLATE") throw new Error("El chat de soporte no usa plantillas de Meta: escribe el mensaje normal.");
  if (message.type !== "TEXT") throw new Error("El chat de soporte solo admite texto por ahora: describe el archivo o pega un enlace.");
  if (!body.trim()) throw new Error("El mensaje está vacío.");
  return body;
}

/** Al responder una opinión, el cliente ve a qué se responde. */
export function feedbackReplyText(f: { rating: number | null; message: string }, reply: string): string {
  const stars = f.rating ? `${"★".repeat(f.rating)}${"☆".repeat(5 - f.rating)} ` : "";
  const said = f.message.trim();
  const quote = said ? `«${said.length > 160 ? `${said.slice(0, 157)}…` : said}»` : "";
  const head = `Sobre tu opinión ${stars}${quote}`.trim();
  return `${head}\n\n${reply.trim()}`;
}

/** Resumen de opiniones con estrellas de un periodo. */
export function opinionStats(ratings: number[]): { count: number; avg: number | null; stars: [number, number, number, number, number] } {
  const stars: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  let sum = 0;
  let count = 0;
  for (const r of ratings) {
    if (!Number.isInteger(r) || r < 1 || r > 5) continue;
    stars[r - 1]! += 1;
    sum += r;
    count += 1;
  }
  return { count, avg: count ? Math.round((sum / count) * 10) / 10 : null, stars };
}
