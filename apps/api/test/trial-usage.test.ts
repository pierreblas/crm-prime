/**
 * Los correos de la prueba gratis: cuándo toca cada uno, qué plan se recomienda
 * y qué se le dice a cada empresa según lo que usó. Sin base de datos.
 *
 *   npm run test:trials --workspace=apps/api
 */
import test from "node:test";
import assert from "node:assert/strict";
import { PLANS, TRIAL_EMAIL_KINDS, cheapestPlanFor, trialEmailDue, trialEmailDueAt } from "@crm/shared";
import { billingEmail, type TrialEmailFacts } from "../src/modules/billing/billing-emails";
import { freePlanChanges, trialEmailFacts, type TrialUsage } from "../src/modules/billing/trial-usage";

const DAY = 86_400_000;
const ends = new Date("2026-12-30T15:00:00Z");
const at = (days: number) => new Date(ends.getTime() - days * DAY);

test("cuándo toca cada correo: 3 días antes, el último día y 3 días después; uno a la vez", () => {
  assert.equal(trialEmailDue(ends, at(5)), null, "con 5 días por delante, ninguno");
  assert.equal(trialEmailDue(ends, at(3)), "trial_ending");
  assert.equal(trialEmailDue(ends, at(1.5)), "trial_ending");
  assert.equal(trialEmailDue(ends, at(1)), "trial_last_day", "las últimas 24 horas son del último día");
  assert.equal(trialEmailDue(ends, at(0.1)), "trial_last_day");
  assert.equal(trialEmailDue(ends, at(-0.5)), null, "recién terminada: todavía no");
  assert.equal(trialEmailDue(ends, at(-2.9)), null);
  assert.equal(trialEmailDue(ends, at(-3)), "trial_ended");
  assert.equal(trialEmailDue(ends, at(-4.9)), "trial_ended", "con margen por si el servidor estuvo parado");
  assert.equal(trialEmailDue(ends, at(-5.1)), null, "pasado el margen ya no sale: un despliegue no escribe a pruebas viejas");
  assert.equal(trialEmailDue(ends, at(-90)), null);
  assert.equal(trialEmailDue(null, at(0)), null, "sin prueba, nada");
  // Lo que dice la consola («toca el…») coincide con cuando de verdad sale.
  for (const kind of TRIAL_EMAIL_KINDS) {
    const due = trialEmailDueAt(kind, ends);
    assert.equal(trialEmailDue(ends, new Date(due.getTime() + 60_000)), kind, `${kind}: sale justo después de su hora`);
    assert.notEqual(trialEmailDue(ends, new Date(due.getTime() - 60_000)), kind, `${kind}: no sale antes`);
  }
});

test("plan recomendado: el más barato en el que cabe lo que tiene, lo que usa y su IA", () => {
  const small = { numbers: 1, users: 2, contacts: 300, deals: 20, activeContacts: 150, aiTokens: 4_000_000, features: [] as never[] };
  assert.equal(cheapestPlanFor(small)?.key, "starter");
  assert.equal(cheapestPlanFor({ ...small, features: ["coexistence"] })?.key, "starter", "la coexistencia ya está en Inicial");
  assert.equal(cheapestPlanFor({ ...small, features: ["broadcasts"] })?.key, "pro", "las difusiones piden Pro");
  assert.equal(cheapestPlanFor({ ...small, users: 5 })?.key, "pro", "cinco personas no caben en Inicial");
  assert.equal(cheapestPlanFor({ ...small, aiTokens: 30_000_000 })?.key, "pro", "la IA que gastaría al mes también cuenta");
  assert.equal(cheapestPlanFor({ ...small, aiTokens: 80_000_000 })?.key, "business");
  assert.equal(cheapestPlanFor({ ...small, aiTokens: null, contacts: 1500 })?.key, "starter", "con clave propia no hay cupo que mirar");
  assert.equal(cheapestPlanFor({ ...small, numbers: 40 }), null, "si no cabe en ninguno público, no se recomienda");
  assert.notEqual(cheapestPlanFor({ ...small, contacts: 0, users: 1 })?.key, "free", "nunca recomienda Gratis");
});

const usage = (over: Partial<TrialUsage> = {}): TrialUsage => ({
  numbers: 1,
  coexistence: 1,
  otherChannels: 0,
  users: 2,
  contacts: 180,
  openDeals: 9,
  activeContacts: 140,
  chats: 150,
  aiChats: 132,
  aiReplies: 418,
  deals: 9,
  aiTokensSince: 2_000_000,
  aiTokensMonth: 2_000_000,
  campaigns: 0,
  apiKeys: 0,
  ownKey: false,
  ...over,
});
const ctx = (over: Partial<Parameters<typeof trialEmailFacts>[1]> = {}) => ({
  since: at(7),
  endsAt: ends,
  now: at(3),
  aiIncluded: true,
  currency: "USD",
  timeZone: "America/Lima",
  ...over,
});

test("los datos de la empresa deciden qué versión del correo sale", () => {
  assert.equal(trialEmailFacts(usage(), ctx()).stage, "used");
  assert.equal(trialEmailFacts(usage({ chats: 0, aiChats: 0, aiReplies: 0, deals: 0 }), ctx()).stage, "no_chats", "canal conectado y ningún chat");
  assert.equal(trialEmailFacts(usage({ numbers: 0, coexistence: 0, chats: 0, aiChats: 0 }), ctx()).stage, "no_channel");
  assert.equal(trialEmailFacts(usage({ numbers: 0, coexistence: 0, otherChannels: 1, chats: 0 }), ctx()).stage, "no_chats", "Messenger, Instagram o TikTok también son un canal");
  assert.equal(trialEmailFacts(usage({ numbers: 0, coexistence: 0 }), ctx()).stage, "used", "si entraron chats, la usó aunque luego desconectara");
});

test("la IA de la prueba se proyecta a 30 días para elegir el plan", () => {
  // 2 M en 4 días → 15 M al mes: no cabe en Inicial (12 M), sí en Pro.
  assert.equal(trialEmailFacts(usage(), ctx()).fit?.key, "pro");
  // 1 M en 4 días → 7,5 M al mes: cabe en Inicial.
  assert.deepEqual(trialEmailFacts(usage({ aiTokensSince: 1_000_000 }), ctx()).fit, { key: "starter", name: "Inicial", price: "USD 19 al mes" });
  assert.equal(trialEmailFacts(usage({ ownKey: true }), ctx()).fit?.key, "starter", "con su propia clave la IA no cuenta");
  assert.equal(trialEmailFacts(usage({ aiTokensSince: 1_000_000, campaigns: 2 }), ctx()).fit?.key, "pro", "ya mandó difusiones");
  assert.equal(trialEmailFacts(usage({ chats: 0 }), ctx()).fit, null, "a quien no la usó no se le recomienda plan");
});

test("qué cambia en Gratis: solo lo que el plan aplica y lo que a esa empresa le toca", () => {
  const base = freePlanChanges(usage(), true);
  assert.equal(base.length, 2);
  assert.match(base[0]!, /La IA incluida baja de 12 M a 2,5 M de tokens al mes\./);
  assert.match(base[1]!, /difusiones/);
  assert.equal(freePlanChanges(usage({ ownKey: true }), true).length, 1, "con clave propia no se habla del cupo");
  assert.equal(freePlanChanges(usage(), false).length, 1, "ni si el servidor no presta la IA");
  const big = freePlanChanges(usage({ users: 4, numbers: 2, contacts: 900 }), true).join(" ");
  assert.match(big, /Tu equipo tiene 4 personas y Gratis admite 2: nadie pierde su acceso/);
  assert.match(big, /Tienes 2 números de WhatsApp y Gratis admite 1/);
  assert.match(big, /Tienes 900 contactos y Gratis admite 500: quien te escriba entra igual/);
  assert.equal(PLANS.free.limits.users, 2, "si cambian los límites de Gratis, revisar estas frases");
});

test("cupo de IA: avisa solo si ya gastó más de lo que trae Gratis y la prueba termina este mes", () => {
  const over = trialEmailFacts(usage({ aiTokensMonth: 4_100_000 }), ctx({ now: at(0.5) }));
  assert.deepEqual(over.aiOver, { used: "4,1 M", free: "2,5 M", until: "1 de enero" });
  assert.equal(trialEmailFacts(usage({ aiTokensMonth: 1_000_000 }), ctx({ now: at(0.5) })).aiOver, null, "aún le queda cupo de Gratis");
  assert.equal(trialEmailFacts(usage({ aiTokensMonth: 4_100_000, ownKey: true }), ctx({ now: at(0.5) })).aiOver, null);
  // Termina ya en enero y hoy es diciembre: el cupo vuelve a empezar el día 1, no hay corte.
  const newYear = new Date("2027-01-01T05:00:00Z");
  assert.equal(trialEmailFacts(usage({ aiTokensMonth: 4_100_000 }), ctx({ endsAt: newYear, now: new Date(newYear.getTime() - DAY / 2) })).aiOver, null);
});

test("el último día dice «hoy» o «mañana» según el día en la zona del cobro", () => {
  // La prueba termina a las 15:00 UTC = 10:00 en Lima del 30.
  assert.equal(trialEmailFacts(usage(), ctx({ now: new Date("2026-12-30T12:00:00Z") })).when, "hoy");
  assert.equal(trialEmailFacts(usage(), ctx({ now: new Date("2026-12-29T16:00:00Z") })).when, "mañana");
  // 03:00 UTC del 30 todavía es 29 en Lima.
  assert.equal(trialEmailFacts(usage(), ctx({ now: new Date("2026-12-30T03:00:00Z") })).when, "mañana");
});

// ── Lo que dice cada correo ──────────────────────────────────

const data = {
  orgName: "Acme",
  planName: "Pro",
  amount: "USD 49 al mes",
  date: "30 de diciembre",
  url: "https://acme.driony.test/settings?tab=plan",
  orgUrl: "https://acme.driony.test",
  helpUrl: "https://driony.test/diagnostico",
};
const facts = (over: Partial<TrialEmailFacts> = {}): TrialEmailFacts => ({
  stage: "used",
  chats: 150,
  aiChats: 132,
  aiReplies: 418,
  deals: 9,
  fit: { key: "starter", name: "Inicial", price: "USD 19 al mes" },
  changes: ["La IA incluida baja de 12 M a 2,5 M de tokens al mes.", "Las difusiones con plantillas dejan de estar disponibles."],
  aiOver: null,
  when: "mañana",
  ...over,
});

test("3 días antes: sus resultados, el plan que le alcanza y que pagar ahora no quita días", () => {
  const m = billingEmail("trial_ending", { ...data, trial: facts(), canPay: true });
  assert.equal(m.subject, "Tu prueba de Pro termina el 30 de diciembre");
  assert.match(m.text, /Desde que abriste tu cuenta, tu agente de IA atendió 132 chats y envió 418 respuestas, y se crearon 9 oportunidades\./);
  assert.match(m.text, /por lo que usaste te alcanza con Inicial \(USD 19 al mes\); seguir con Pro cuesta USD 49 al mes\./);
  assert.match(m.text, /no pierdes los días de prueba/);
  assert.match(m.text, /Gratis sin perder nada/);
  assert.match(m.html, /settings\?tab=plan/);
  assert.match(m.html, /Elegir mi plan/);
  const noPay = billingEmail("trial_ending", { ...data, trial: facts() });
  assert.doesNotMatch(noPay.text, /periodo pagado/, "sin pago en línea no se promete");
  const pro = billingEmail("trial_ending", { ...data, trial: facts({ fit: { key: "pro", name: "Pro", price: "USD 49 al mes" } }) });
  assert.match(pro.text, /Para seguir con él \(USD 49 al mes\)/, "si lo que le calza es Pro, no se le compara con Pro");
  assert.doesNotMatch(pro.text, /te alcanza con/);
});

test("los números se dicen bien en singular, y sin agente se cuentan los chats que entraron", () => {
  const uno = billingEmail("trial_ending", { ...data, trial: facts({ aiChats: 1, aiReplies: 1, deals: 1 }) }).text;
  assert.match(uno, /atendió 1 chat y envió 1 respuesta, y se creó 1 oportunidad\./);
  const sinAgente = billingEmail("trial_ending", { ...data, trial: facts({ aiChats: 0, aiReplies: 0, deals: 0, chats: 12 }) }).text;
  assert.match(sinAgente, /Desde que abriste tu cuenta, entraron 12 chats a tu bandeja\./);
  // En español las cifras de cuatro dígitos van juntas; desde cinco, con punto.
  const miles = billingEmail("trial_ending", { ...data, trial: facts({ aiChats: 1250, aiReplies: 12500, deals: 0 }) }).text;
  assert.match(miles, /atendió 1250 chats y envió 12\.500 respuestas\./);
});

test("último día: dice cuándo termina, qué cambia en Gratis (en lista) y, si toca, el aviso del cupo de IA", () => {
  const m = billingEmail("trial_last_day", { ...data, trial: facts(), canPay: true });
  assert.equal(m.subject, "Último día de tu prueba de Pro");
  assert.match(m.text, /Tu prueba de Pro termina mañana, 30 de diciembre\. Después tu cuenta pasa al plan Gratis\./);
  assert.match(m.text, /Esto cambia en Gratis:\n\n- La IA incluida baja de 12 M a 2,5 M de tokens al mes\.\n- Las difusiones/);
  assert.match(m.html, /&bull;/, "la lista sale con viñetas");
  assert.match(m.text, /No se borra nada/);
  assert.match(m.text, /por lo que usaste te alcanza con Inicial \(USD 19 al mes\)/);
  assert.doesNotMatch(m.text, /cupo de IA/, "sin exceso no se asusta a nadie");
  const hoy = billingEmail("trial_last_day", { ...data, trial: facts({ when: "hoy", aiOver: { used: "4,1 M", free: "2,5 M", until: "1 de enero" } }) });
  assert.match(hoy.text, /termina hoy, 30 de diciembre/);
  assert.match(hoy.text, /Tu agente se quedará sin cupo de IA/);
  assert.match(hoy.text, /ya usó 4,1 M de tokens de IA y Gratis incluye 2,5 M al mes\. Al terminar la prueba, termina los chats que ya atiende y los nuevos pasan a tu equipo hasta el 1 de enero/);
});

test("3 días después: sigue en Gratis, puede volver, dónde contar qué faltó, y es el último", () => {
  const m = billingEmail("trial_ended", { ...data, trial: facts(), contactEmail: "hola@driony.test" });
  assert.equal(m.subject, "Tu prueba de Pro terminó: tu cuenta sigue en Gratis");
  assert.match(m.text, /terminó el 30 de diciembre y tu cuenta está en el plan Gratis\. No se borró nada/);
  assert.match(m.text, /tu agente de IA atendió 132 chats/);
  assert.match(m.text, /Puedes volver cuando quieras: por lo que usaste te alcanza con el plan Inicial \(USD 19 al mes\)\./);
  assert.match(m.text, /Cuéntanos qué te faltó en hola@driony\.test/);
  assert.match(m.text, /https:\/\/driony\.test\/diagnostico/);
  assert.match(m.text, /Es el último correo sobre tu prueba\./);
  assert.doesNotMatch(billingEmail("trial_ended", { ...data, trial: facts() }).text, /qué te faltó en/, "sin correo de contacto no se inventa uno");
});

test("a quien no conectó su WhatsApp no se le pide pagar: se le ayuda a conectarlo", () => {
  const t = facts({ stage: "no_channel", chats: 0, aiChats: 0, aiReplies: 0, deals: 0, fit: null, changes: [] });
  const antes = billingEmail("trial_ending", { ...data, trial: t });
  assert.equal(antes.subject, "Tu prueba de Pro termina el 30 de diciembre y tu WhatsApp aún no está conectado");
  assert.match(antes.text, /falta conectar tu WhatsApp/);
  assert.match(antes.text, /sin dejar de usar WhatsApp Business en tu celular\. Esa forma de conectar no está en el plan Gratis\./);
  assert.match(antes.html, /https:\/\/acme\.driony\.test\/settings\?tab=channels/);
  assert.match(antes.html, /Conectar mi WhatsApp/);
  assert.match(antes.html, /https:\/\/driony\.test\/diagnostico/);
  assert.doesNotMatch(antes.text, /USD|atendió/, "ni precios ni resultados que no tuvo");
  const ultimo = billingEmail("trial_last_day", { ...data, trial: t });
  assert.match(ultimo.subject, /Último día de tu prueba de Pro: tu WhatsApp aún no está conectado/);
  assert.match(ultimo.text, /termina mañana, 30 de diciembre/);
  const despues = billingEmail("trial_ended", { ...data, trial: t });
  assert.equal(despues.subject, "Tu prueba de Pro terminó");
  assert.match(despues.text, /sin que tu agente de IA llegara a atender un chat/);
  assert.match(despues.html, /Agendar sesión gratis/);
  assert.match(despues.text, /Es el último correo sobre tu prueba\./);
});

test("con el canal conectado y ningún chat, se le invita a probarlo", () => {
  const t = facts({ stage: "no_chats", chats: 0, aiChats: 0, aiReplies: 0, deals: 0, fit: null, changes: [] });
  const m = billingEmail("trial_ending", { ...data, trial: t });
  assert.equal(m.subject, "Tu prueba de Pro termina el 30 de diciembre");
  assert.match(m.text, /ya conectaste tu canal, pero todavía no entró ningún chat a Driony/);
  assert.match(m.text, /Escríbele a tu número desde otro celular/);
  assert.match(m.html, /Abrir Driony/);
  assert.doesNotMatch(m.text, /falta conectar/);
});

test("ningún correo de la prueba deja un hueco ni nombra a Meta como socio", () => {
  const stages = ["used", "no_chats", "no_channel"] as const;
  for (const kind of TRIAL_EMAIL_KINDS) {
    for (const stage of stages) {
      const t = stage === "used" ? facts() : facts({ stage, chats: 0, aiChats: 0, aiReplies: 0, deals: 0, fit: null, changes: [] });
      const m = billingEmail(kind, { ...data, trial: t, canPay: true });
      assert.doesNotMatch(`${m.subject} ${m.text}`, /undefined|null|NaN|Partner/, `${kind}/${stage}`);
      assert.match(m.text, /30 de diciembre/, `${kind}/${stage}: la fecha`);
      assert.match(m.text, /Te llega este correo porque eres administrador de Acme/, `${kind}/${stage}: por qué le llega`);
    }
  }
});
