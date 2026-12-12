/**
 * Subir un archivo sabiendo cuánto lleva. fetch no avisa del avance de la
 * subida; XMLHttpRequest sí, así que la bandeja puede enseñar «Subiendo…
 * 45 %» en vez de quedarse quieta hasta que termina.
 *
 * Devuelve el estado y el cuerpo tal cual, también en una respuesta de error
 * (quien llama lee su mensaje). Falla solo sin conexión, y al cancelar
 * termina con un error de nombre «AbortError», que no es para enseñarlo.
 */
export interface UploadProgress {
  loaded: number;
  /** 0 si el navegador no sabe el total. */
  total: number;
}

export function uploadWithProgress(
  url: string,
  body: FormData,
  opts: {
    onProgress?: (p: UploadProgress) => void;
    signal?: AbortSignal;
    /** Para las pruebas. */
    createXhr?: () => XMLHttpRequest;
  } = {},
): Promise<{ status: number; text: string }> {
  const cancelled = () => Object.assign(new Error("Subida cancelada"), { name: "AbortError" });
  if (opts.signal?.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const xhr = opts.createXhr ? opts.createXhr() : new XMLHttpRequest();
    const stop = () => xhr.abort();
    opts.signal?.addEventListener("abort", stop, { once: true });
    const done = () => opts.signal?.removeEventListener("abort", stop);
    xhr.upload.onprogress = (e) => opts.onProgress?.({ loaded: e.loaded, total: e.lengthComputable ? e.total : 0 });
    xhr.onload = () => {
      done();
      resolve({ status: xhr.status, text: xhr.responseText });
    };
    xhr.onerror = () => {
      done();
      reject(new Error("No se pudo subir el archivo: revisa tu conexión e inténtalo otra vez"));
    };
    xhr.onabort = () => {
      done();
      reject(cancelled());
    };
    xhr.open("POST", url);
    xhr.send(body);
  });
}
