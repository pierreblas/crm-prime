import { createFlowSchema, type CreateFlowInput, type FlowDto } from "@crm/shared";

/**
 * Duplicar, exportar e importar flujos. Todo pasa por crear un flujo nuevo,
 * que la API valida como cualquier otro, y nace inactivo: dos flujos con la
 * misma palabra clave competirían por los mismos mensajes.
 */

const NAME_MAX = 120;
const withSuffix = (name: string, suffix: string) => `${name.slice(0, NAME_MAX - suffix.length)}${suffix}`;

/** Una copia del flujo para editarla aparte. */
export function duplicateFlowInput(flow: FlowDto): CreateFlowInput {
  return {
    name: withSuffix(flow.name, " (copia)"),
    isActive: false,
    channelId: flow.channelId ?? null,
    triggers: flow.triggers,
    nodes: flow.nodes,
    edges: flow.edges,
  };
}

/** Lo que se descarga: el flujo sin su id ni su número de WhatsApp (son de la cuenta). */
export function flowExportFile(flow: FlowDto): { fileName: string; content: string } {
  const slug =
    flow.name
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "flujo";
  const data = { driony: "flujo", version: 1, name: flow.name, triggers: flow.triggers, nodes: flow.nodes, edges: flow.edges };
  return { fileName: `flujo-${slug}.json`, content: JSON.stringify(data, null, 2) };
}

/** Un archivo exportado, listo para crear el flujo; o por qué no se puede. */
export function parseFlowImport(text: string): { ok: true; input: CreateFlowInput } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "El archivo no es un archivo JSON. Usa uno descargado con «Exportar»." };
  }
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (!Array.isArray(obj.nodes) || !Array.isArray(obj.edges)) {
    return { ok: false, error: "El archivo no es un flujo de Driony. Usa uno descargado con «Exportar»." };
  }
  const parsed = createFlowSchema.safeParse({
    name: withSuffix(String(obj.name ?? "Flujo").trim() || "Flujo", " (importado)"),
    isActive: false,
    channelId: null,
    triggers: obj.triggers ?? [],
    nodes: obj.nodes,
    edges: obj.edges,
  });
  if (!parsed.success) {
    return { ok: false, error: "El archivo no tiene el formato de un flujo de esta versión de Driony." };
  }
  return { ok: true, input: parsed.data };
}
