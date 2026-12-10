/**
 * El CSV de la consola (empresas y publicidad). Algunas celdas las escribe
 * cualquiera: un UTM de la dirección, el nombre del formulario de la landing,
 * el nombre de una empresa. Abiertas en Excel, una celda que empieza por «=»,
 * «+», «-» o «@» se ejecuta como fórmula: se guardan como texto.
 *
 *   npm run test:platformcsv --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { toCsv } from "../src/features/platform/platformFormat";

test("una celda que Excel tomaría por fórmula se guarda como texto", () => {
  const csv = toCsv([
    { campaña: '=HYPERLINK("https://malo.test","clic")', a: "+51987654321", b: "-2+3", c: "@SUM(A1)", d: "\tTAB", e: "normal" },
  ]);
  const fila = csv.split("\n")[1]!;
  assert.ok(fila.startsWith(`"'=HYPERLINK(""https://malo.test"",""clic"")"`), fila);
  assert.ok(fila.includes(",'+51987654321,"), fila);
  assert.ok(fila.includes(",'-2+3,"), fila);
  assert.ok(fila.includes(",'@SUM(A1),"), fila);
  assert.ok(fila.includes(",'\tTAB,"), fila);
  assert.ok(fila.endsWith(",normal"), fila);
});

test("lo de siempre no cambia: comillas, comas y saltos entre comillas; vacío sin nada", () => {
  assert.equal(toCsv([{ a: 'dice "hola", y se va', b: null, c: 12 }]), 'a,b,c\n"dice ""hola"", y se va",,12');
  assert.equal(toCsv([]), "");
});
