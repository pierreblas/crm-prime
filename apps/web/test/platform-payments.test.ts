/**
 * Consola › Pagos: el mes que se pide (en la hora del operador), los filtros de
 * la lista y lo que sale en el CSV para contabilidad.
 *
 *   npm run test:platformpayments --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PlatformPaymentDto } from "@crm/shared";
import { currentMonth, filterPayments, monthLabel, monthRange, paymentCsvRows, shiftMonth, toCsv } from "../src/features/platform/platformFormat";

const pago = (o: Partial<PlatformPaymentDto> = {}): PlatformPaymentDto => ({
  id: "p1",
  org: { id: "o1", name: "Acme" },
  kind: "plan",
  reason: "first",
  description: "Plan Pro, 1 mes",
  amountCents: 4900,
  listCents: 4900,
  creditCents: 0,
  currency: "USD",
  status: "paid",
  method: "checkout",
  mediaLabel: "Yape",
  failureReason: null,
  createdAt: new Date(2026, 11, 5, 10, 0).toISOString(),
  paidAt: new Date(2026, 11, 5, 10, 2).toISOString(),
  ...o,
});

test("currentMonth: el mes de hoy como lo ve el operador", () => {
  assert.equal(currentMonth(new Date(2026, 11, 11, 9, 0)), "2026-12");
  assert.equal(currentMonth(new Date(2027, 0, 1, 0, 0)), "2027-01");
});

test("monthRange: del primer día del mes al primero del siguiente, en la hora del operador", () => {
  const r = monthRange("2026-12");
  assert.ok(r);
  const desde = new Date(r.from);
  const hasta = new Date(r.to);
  assert.deepEqual([desde.getFullYear(), desde.getMonth(), desde.getDate(), desde.getHours(), desde.getMinutes()], [2026, 11, 1, 0, 0]);
  assert.deepEqual([hasta.getFullYear(), hasta.getMonth(), hasta.getDate(), hasta.getHours()], [2027, 0, 1, 0], "diciembre termina al empezar enero del año siguiente");
});

test("monthRange: lo que no es un mes es null", () => {
  for (const raro of ["", "2026", "2026-13", "2026-00", "26-12", "diciembre", "2026-12-01"]) assert.equal(monthRange(raro), null, `«${raro}»`);
});

test("shiftMonth: el mes anterior y el siguiente cruzan de año", () => {
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2027-01", -1), "2026-12");
  assert.equal(shiftMonth("2026-06", -1), "2026-05");
});

test("monthLabel: el mes con palabras", () => {
  assert.equal(monthLabel("2026-12"), "diciembre de 2026");
  assert.equal(monthLabel("2027-01"), "enero de 2027");
});

test("filterPayments: por estado, y «sin terminar» junta los anulados y los que caducaron", () => {
  const filas = [
    pago({ id: "a", status: "paid" }),
    pago({ id: "b", status: "failed" }),
    pago({ id: "c", status: "pending" }),
    pago({ id: "d", status: "canceled" }),
    pago({ id: "e", status: "expired" }),
  ];
  const ids = (status: Parameters<typeof filterPayments>[1]["status"]) => filterPayments(filas, { status, q: "" }).map((p) => p.id);
  assert.deepEqual(ids("all"), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(ids("paid"), ["a"]);
  assert.deepEqual(ids("failed"), ["b"]);
  assert.deepEqual(ids("pending"), ["c"]);
  assert.deepEqual(ids("dropped"), ["d", "e"]);
});

test("filterPayments: busca por empresa sin importar mayúsculas ni tildes", () => {
  const filas = [pago({ id: "a", org: { id: "o1", name: "Clínica Dental Sonríe" } }), pago({ id: "b", org: { id: "o2", name: "Estudio Rojas" } })];
  assert.deepEqual(filterPayments(filas, { status: "all", q: "  clinica " }).map((p) => p.id), ["a"]);
  assert.deepEqual(filterPayments(filas, { status: "all", q: "ROJAS" }).map((p) => p.id), ["b"]);
  assert.deepEqual(filterPayments(filas, { status: "all", q: "nadie" }), []);
});

test("paymentCsvRows: una fila por pago, con el día y la hora del operador y los importes en dólares con punto", () => {
  const [conSaldo, fallido] = paymentCsvRows([
    pago({ id: "p_saldo", listCents: 4900, creditCents: 500, amountCents: 4400 }),
    pago({ id: "p_fallo", status: "failed", reason: "renewal", method: "auto", mediaLabel: null, paidAt: null, failureReason: "Fondos insuficientes" }),
  ]);
  assert.deepEqual(conSaldo, {
    fecha: "2026-12-05",
    hora: "10:02",
    empresa: "Acme",
    concepto: "Plan Pro, 1 mes",
    tipo: "Alta",
    precio: "49.00",
    saldo_usado: "5.00",
    cobrado: "44.00",
    moneda: "USD",
    estado: "pagado",
    medio: "Yape",
    motivo: "",
    id: "p_saldo",
  });
  assert.deepEqual(
    [fallido!.hora, fallido!.tipo, fallido!.estado, fallido!.medio, fallido!.motivo],
    ["10:00", "Renovación", "falló", "Tarjeta guardada", "Fondos insuficientes"],
    "sin confirmar, la fecha es la del pedido",
  );
});

test("paymentCsvRows: un pago cubierto entero con saldo lo dice en el medio", () => {
  const [fila] = paymentCsvRows([pago({ method: "credit", mediaLabel: null, listCents: 500, creditCents: 500, amountCents: 0 })]);
  assert.deepEqual([fila!.medio, fila!.cobrado, fila!.saldo_usado], ["Pagado con saldo", "0.00", "5.00"]);
});

test("el CSV de pagos se abre en Excel con una cabecera y una línea por pago", () => {
  const csv = toCsv(paymentCsvRows([pago(), pago({ id: "p2", org: { id: "o2", name: 'Rojas, "Hnos"' } })]));
  const lineas = csv.split("\n");
  assert.equal(lineas.length, 3);
  assert.equal(lineas[0], "fecha,hora,empresa,concepto,tipo,precio,saldo_usado,cobrado,moneda,estado,medio,motivo,id");
  assert.match(lineas[2]!, /"Rojas, ""Hnos"""/);
});
