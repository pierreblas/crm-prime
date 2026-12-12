/**
 * Adjuntar en la bandeja arrastrando o pegando: qué archivo se adjunta y
 * cuándo un pegado es texto y no un archivo.
 *
 *   npm run test:attach --workspace=apps/web
 */
import test from "node:test";
import assert from "node:assert/strict";
import { fileSizeLabel, isAttachable, pastedFiles, pickAttachment, uploadStatus } from "../src/features/inbox/attachFiles";

const f = (name: string, type: string) => ({ name, type });

test("lo que acepta el selector de archivos también se acepta al arrastrar", () => {
  for (const file of [
    f("foto.jpg", "image/jpeg"),
    f("captura.png", "image/png"),
    f("x.webp", "image/webp"),
    f("cotizacion.pdf", "application/pdf"),
    f("contrato.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    f("lista.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    f("notas.txt", "text/plain"),
    // Windows con Excel instalado dice que un CSV es «application/vnd.ms-excel».
    f("leads.csv", "application/vnd.ms-excel"),
    // Sin tipo (pasa con algunos .doc): basta la extensión.
    f("viejo.DOC", ""),
  ]) {
    assert.equal(isAttachable(file), true, file.name);
  }
});

test("lo que WhatsApp no recibe como foto o documento se rechaza antes de subirlo", () => {
  for (const file of [
    f("animado.gif", "image/gif"),
    f("iphone.heic", "image/heic"),
    f("video.mp4", "video/mp4"),
    f("audio.mp3", "audio/mpeg"),
    f("programa.exe", "application/x-msdownload"),
    f("carpeta.zip", "application/zip"),
  ]) {
    assert.equal(isAttachable(file), false, file.name);
  }
});

test("varios archivos: se adjunta el primero que sirve y se cuentan los demás", () => {
  const pick = pickAttachment([f("a.gif", "image/gif"), f("b.png", "image/png"), f("c.pdf", "application/pdf")]);
  assert.equal(pick.file?.name, "b.png");
  assert.equal(pick.skipped, 2);
});

test("ninguno sirve: no se adjunta nada y se sabe por qué", () => {
  assert.deepEqual(pickAttachment([f("a.gif", "image/gif")]), { file: null, skipped: 1 });
  assert.deepEqual(pickAttachment([]), { file: null, skipped: 0 });
});

test("pegar una captura de pantalla la adjunta", () => {
  const shot = f("image.png", "image/png");
  assert.deepEqual(pastedFiles(["Files"], [shot]), [shot]);
});

test("pegar celdas de Excel o texto de Word pega el texto, no una imagen", () => {
  // Excel y Word ponen también un dibujo de lo copiado en el portapapeles.
  const drawing = f("image.png", "image/png");
  assert.deepEqual(pastedFiles(["text/plain", "text/html", "Files"], [drawing]), []);
});

test("pegar texto normal no adjunta nada", () => {
  assert.deepEqual(pastedFiles(["text/plain"], []), []);
});

test("el tamaño se lee en KB o MB, y un archivo diminuto no dice 0 KB", () => {
  assert.equal(fileSizeLabel(300), "1 KB");
  assert.equal(fileSizeLabel(850 * 1024), "850 KB");
  assert.equal(fileSizeLabel(2.4 * 1024 * 1024), "2.4 MB");
  assert.equal(fileSizeLabel(0), null, "sin tamaño (un archivo guardado en una respuesta rápida): quien lo muestra pone otra cosa");
});

test("mientras sube se ve el porcentaje; al llegar al 100 % pasa a «preparando» hasta que el servidor responde", () => {
  assert.deepEqual(uploadStatus({ loaded: 0, total: 1000 }), { percent: 0, processing: false });
  assert.deepEqual(uploadStatus({ loaded: 450, total: 1000 }), { percent: 45, processing: false });
  assert.deepEqual(uploadStatus({ loaded: 999, total: 1000 }), { percent: 99, processing: false }, "no dice 100 % antes de tiempo");
  assert.deepEqual(uploadStatus({ loaded: 1000, total: 1000 }), { percent: 100, processing: true });
  assert.deepEqual(uploadStatus({ loaded: 500, total: 0 }), { percent: null, processing: false }, "sin total no se inventa un porcentaje");
});
