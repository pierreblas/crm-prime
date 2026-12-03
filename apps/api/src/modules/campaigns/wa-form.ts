import type { WaForm, WaFormField } from "@crm/shared";

// Formularios de WhatsApp (WhatsApp Flows) armados en Driony: el Flow JSON que
// se publica en Meta y la lectura de las respuestas que vuelven al chat.
// https://developers.facebook.com/documentation/business-messaging/whatsapp/flows/guides/flowjson
// https://developers.facebook.com/documentation/business-messaging/whatsapp/flows/guides/components

/** Versión de Flow JSON que Meta recomienda para publicar (changelog de Flows, 2025). */
export const FLOW_JSON_VERSION = "7.3";
/** La única pantalla del formulario; el botón de la plantilla abre esta. */
export const FORM_SCREEN = "FORM";

const INPUT_TYPE: Partial<Record<WaFormField["type"], string>> = {
  text: "text",
  email: "email",
  phone: "phone",
  number: "number",
};

/** Identificador de cada opción en Meta: estable, corto y sin símbolos. */
export function optionId(index: number, text: string): string {
  const slug = text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 20);
  return `o${index + 1}${slug ? `_${slug}` : ""}`;
}

function component(field: WaFormField): Record<string, unknown> {
  const base = { name: field.id, label: field.label.trim(), required: field.required };
  switch (field.type) {
    case "textarea":
      return { type: "TextArea", ...base };
    case "date":
      return { type: "DatePicker", ...base };
    case "choice":
    case "choices":
      return {
        type: field.type === "choice" ? "RadioButtonsGroup" : "CheckboxGroup",
        ...base,
        "data-source": (field.options ?? [])
          .map((o) => o.trim())
          .filter(Boolean)
          .map((title, i) => ({ id: optionId(i, title), title })),
      };
    default:
      return { type: "TextInput", ...base, "input-type": INPUT_TYPE[field.type] ?? "text" };
  }
}

/**
 * El Flow JSON del formulario: una pantalla terminal con las preguntas y un
 * botón que cierra el formulario y devuelve las respuestas al chat. No usa
 * servidor propio (sin `data_exchange`), así que no hace falta endpoint.
 */
export function buildFlowJson(form: WaForm): Record<string, unknown> {
  const children: Record<string, unknown>[] = [];
  if (form.intro?.trim()) children.push({ type: "TextBody", text: form.intro.trim() });
  children.push(...form.fields.map(component));
  children.push({
    type: "Footer",
    label: form.submitLabel.trim(),
    "on-click-action": {
      name: "complete",
      payload: Object.fromEntries(form.fields.map((f) => [f.id, `\${form.${f.id}}`])),
    },
  });
  return {
    version: FLOW_JSON_VERSION,
    screens: [
      {
        id: FORM_SCREEN,
        title: form.title.trim(),
        terminal: true,
        success: true,
        data: {},
        layout: { type: "SingleColumnLayout", children },
      },
    ],
  };
}

const MAX_ANSWERS = 30;

function shown(value: unknown, field?: WaFormField): string {
  const titles = new Map((field?.options ?? []).map((o, i) => [optionId(i, o.trim()), o.trim()]));
  const one = (v: unknown) => titles.get(String(v)) ?? String(v);
  if (Array.isArray(value)) return value.map(one).join(", ");
  return one(value);
}

/**
 * La nota del chat cuando llega un formulario respondido. Con el formulario
 * armado en Driony, cada respuesta va con su pregunta tal cual se escribió;
 * sin él (formularios de otros), con el nombre del campo que mande Meta.
 */
export function formAnswersNote(responseJson: string | undefined, form?: WaForm | null): string {
  let data: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(responseJson ?? "null") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
  } catch {
    // Un JSON roto no impide avisar de que llegó.
  }
  const empty = (v: unknown) => v === null || v === undefined || (Array.isArray(v) ? v.length === 0 : !String(v).trim());
  const lines: string[] = [];
  if (form) {
    for (const f of form.fields) {
      if (!empty(data[f.id])) lines.push(`${f.label.trim()}: ${shown(data[f.id], f)}`);
    }
  } else {
    const label = (key: string) => key.replace(/^screen_\d+_/, "").replace(/_\d+$/, "").replace(/_/g, " ").trim() || key;
    const walk = (value: unknown, key: string) => {
      if (key === "flow_token" || lines.length >= MAX_ANSWERS) return;
      if (Array.isArray(value)) {
        if (value.length) lines.push(`${label(key)}: ${value.map(String).join(", ")}`);
      } else if (value && typeof value === "object") {
        for (const [k, v] of Object.entries(value)) walk(v, k);
      } else if (!empty(value)) {
        lines.push(`${label(key)}: ${String(value)}`);
      }
    };
    walk(data, "");
  }
  return lines.length ? `Formulario enviado:\n${lines.slice(0, MAX_ANSWERS).join("\n")}` : "Formulario enviado.";
}
