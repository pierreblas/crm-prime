import { formatFieldValue, readProductFile } from "@crm/shared";

export interface DetailField {
  key: string;
  label: string;
  type: string;
  unit: string | null;
}

/**
 * Los campos de un producto tal como los lee el agente: los datos con su nombre,
 * qué archivos tiene (solo el nombre del campo: ni la dirección ni la referencia,
 * para que no pueda pegarlas ni inventarlas) y los campos que le faltan. Estos
 * últimos se dicen porque, si no, una plantilla con «Temario» o [Con certificado
 * UNALM] invitaba al modelo a rellenarlos.
 */
export function productDetails(attributes: unknown, fields: DetailField[]): { details?: Record<string, string>; files?: string[]; missingDetails?: string[] } {
  const attrs = attributes && typeof attributes === "object" ? (attributes as Record<string, unknown>) : {};
  const details: Record<string, string> = {};
  const files: string[] = [];
  const missing: string[] = [];
  for (const f of fields) {
    const v = attrs[f.key];
    if (typeof v !== "string" || !v) missing.push(f.label);
    else if (f.type !== "file") details[f.label] = formatFieldValue(f, v);
    else if (readProductFile(v)) files.push(f.label);
    else missing.push(f.label);
  }
  return {
    ...(Object.keys(details).length ? { details } : {}),
    ...(files.length ? { files } : {}),
    ...(missing.length ? { missingDetails: missing } : {}),
  };
}

/** Sin tildes ni mayúsculas y con los espacios juntos: para buscar el nombre de un campo en un texto. */
const plain = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Los campos de producto que nombran las instrucciones del agente: «Temario»,
 * [Con certificado UNALM], «los horarios»… (sin importar tildes ni mayúsculas,
 * en singular o en plural). De esos se le dice al modelo si un producto no los
 * trae, para que quite su línea de la presentación. De los demás no: con la
 * lista entera de vacíos, un agente contestó a «información de Metagenómica
 * Shotgun II» con «Qué incluye y Requisitos no aparecen en la info», dos datos
 * que no estaban ni en su presentación ni en la pregunta.
 */
export function fieldsInInstructions(instructions: string, labels: string[]): string[] {
  const text = plain(instructions);
  if (!text) return [];
  return labels.filter((label) => {
    const l = plain(label);
    if (!l) return false;
    const stem = l.endsWith("s") ? l.slice(0, -1) : l;
    return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(stem)}(?:e?s)?(?![\\p{L}\\p{N}])`, "u").test(text);
  });
}

/**
 * Los archivos que NO tienen los productos encontrados, dichos con lo que hay que
 * hacer: solo con la lista de datos que faltan, gpt-5-mini ofrecía «¿te paso el
 * brochure?» de un curso que no lo tenía. Vacío si no falta ninguno.
 */
export function missingFilesNote(products: { name: string; missing: string[] }[], fileLabels: string[]): string {
  const gone = products.flatMap((p) => p.missing.filter((l) => fileLabels.includes(l)).map((l) => `«${l}» de ${p.name}`));
  if (!gone.length) return "";
  return ` No hay archivo para ${gone.join(", ")}: no lo ofrezcas ni prometas mandarlo; si lo pide, dile con naturalidad que de ese no lo tienes a mano y sigue ayudándole.`;
}
