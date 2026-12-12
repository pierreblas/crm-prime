/**
 * Adjuntar en la bandeja: lo comparten el selector de archivos, arrastrar y
 * soltar sobre el chat, y pegar (Ctrl+V) en el cuadro de mensaje.
 *
 * Son los tipos que el envío sabe mandar como foto o como documento. El
 * servidor admite también video y audio, pero la bandeja los mandaría como
 * documento, así que aquí no entran.
 */
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const DOC_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/plain",
  "text/csv",
];
const EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".txt", ".csv"];

/** El `accept` del selector de archivos. */
export const ATTACH_ACCEPT = [...IMAGE_TYPES, "application/pdf", ".doc", ".docx", ".xls", ".xlsx", ".txt", ".csv"].join(",");

type Named = { name: string; type: string };

/**
 * Por el tipo, o por la extensión cuando el navegador no da tipo (pasa con
 * algunos .doc). Un tipo conocido que no sirve (un GIF, un video) no se salva
 * por la extensión.
 */
export function isAttachable(file: Named): boolean {
  const type = file.type.toLowerCase();
  if (type) return IMAGE_TYPES.includes(type) || DOC_TYPES.includes(type);
  const name = file.name.toLowerCase();
  return EXTENSIONS.some((ext) => name.endsWith(ext));
}

/**
 * Se manda un archivo por mensaje: el primero que sirva. `skipped` cuenta los
 * que se quedan fuera, para decirlo en vez de perderlos en silencio.
 */
export function pickAttachment<F extends Named>(files: readonly F[]): { file: F | null; skipped: number } {
  const file = files.find(isAttachable) ?? null;
  return { file, skipped: file ? files.length - 1 : files.length };
}

/**
 * Lo pegado es un archivo solo si no trae texto. Al copiar celdas de Excel o
 * un párrafo de Word, el portapapeles lleva el texto y además un dibujo de lo
 * copiado: ahí lo que se quiere es el texto.
 */
export function pastedFiles<F>(types: readonly string[], files: readonly F[]): F[] {
  return types.includes("text/plain") ? [] : [...files];
}

/** Lo que se arrastra son archivos (no texto seleccionado ni un enlace). */
export function draggingFiles(types: readonly string[]): boolean {
  return types.includes("Files");
}

/** «850 KB», «2.4 MB». Nunca «0 KB»; null si no se sabe el tamaño. */
export function fileSizeLabel(bytes: number): string | null {
  if (!(bytes > 0)) return null;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Qué se enseña mientras sube: el porcentaje y, cuando ya salió todo, que se
 * está preparando (el servidor lo guarda antes de responder). No dice 100 %
 * antes de tiempo ni inventa un porcentaje si no se sabe el total.
 */
export function uploadStatus(p: { loaded: number; total: number }): { percent: number | null; processing: boolean } {
  if (!(p.total > 0)) return { percent: null, processing: false };
  if (p.loaded >= p.total) return { percent: 100, processing: true };
  return { percent: Math.min(99, Math.floor((p.loaded / p.total) * 100)), processing: false };
}
