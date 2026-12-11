# Referidos Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cada empresa recomienda Driony con un enlace; quien llega recibe USD 5 de saldo y quien recomienda gana USD 5 de saldo por cada mes de plan que su referido paga; el saldo se descuenta solo de los pagos de plan y todo se ve en la consola.

**Architecture:** Un libro de movimientos por empresa (`billing_credits`) cuyo saldo se resta al crear cada pago de plan y se devuelve si el pago no se completa. Una tabla de la plataforma (`referrals`) une a quien recomienda con la empresa nueva. El premio se escribe justo después de confirmarse un pago del referido, único por pago, y el barrido repasa los que falten. Las reglas viven como funciones puras en `@crm/shared` y `billing.logic.ts`; `BillingService` solo las guarda.

**Tech Stack:** NestJS + Prisma (PostgreSQL con RLS), Next.js (App Router), `@crm/shared` (zod), pruebas con `node:test` vía `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-10-referidos-design.md`

## Global Constraints

- Importes siempre en centavos enteros. `REFERRAL_WELCOME_CENTS = 500`, `REFERRAL_REWARD_CENTS_PER_MONTH = 500`, umbral de «no se cobra» = `BILLING_MIN_CHARGE_CENTS` (100, ya existe).
- `BillingPayment.amountCents` sigue siendo **lo que se cobra en la pasarela**; la comprobación de importe de `settle()` no se toca.
- Una empresa sin saldo cobra exactamente como hoy: mismas filas, mismos importes, mismos correos.
- El saldo solo se aplica a pagos de `kind: "plan"`; nunca a `pack`.
- El programa existe solo si `tenancyMode === "multi"` y hay pasarela (`BillingService.enabled()`).
- Migración escrita a mano e idempotente (`IF NOT EXISTS`), como las demás. Nunca `prisma format`.
- Toda inyección opcional de Nest lleva `@Optional() @Inject(Clase)` explícito.
- Textos en español, con el vocabulario de la spec: «saldo», «referidos», «Recomienda Driony», «Pagado con saldo».
- Sin commits ni push: el trabajo queda en la rama `feat/referidos` de esta copia hasta que el dueño diga «súbelo».
- Las pruebas con base usan el contenedor `crm-db` (puerto 5433) y su propia base de pruebas; nunca la de desarrollo.

## Review Focus

1. Dos pagos empezados a la vez por la misma empresa (doble clic, dos pestañas): el saldo se aparta una sola vez y nunca queda negativo. → prueba en la Tarea 3.
2. Un `?ref=` con forma rara (minúsculas, espacios, 40 caracteres, `../`, emoji): se normaliza o se ignora; el registro nunca falla por eso. → pruebas en las Tareas 1 y 5.
3. Quien recomendó fue desactivada o borrada: el pago del referido se confirma igual y no hay premio. → prueba en la Tarea 6.
4. El operador resta más saldo del que hay, o ajusta 0 o un decimal: se rechaza con un mensaje y el saldo no cambia. → prueba en la Tarea 10.
5. El referido cambia de periodo en la renovación (de mes a año): el premio usa el periodo del pago que se confirma, no el de la suscripción anterior. → prueba en la Tarea 6.

---

### Task 1: Reglas compartidas

**Files:**
- Create: `packages/shared/src/referrals.ts`
- Modify: `packages/shared/src/index.ts` (exportar `./referrals.js`), `packages/shared/src/billing.ts`, `packages/shared/src/schemas/organization.schema.ts`, `packages/shared/src/schemas/marketing.schema.ts`
- Test: `apps/api/test/referral-rules.test.ts`; script `"test:referralrules": "tsx --test test/referral-rules.test.ts"` en `apps/api/package.json`

**Interfaces — Produces:**

```ts
// referrals.ts
export const REFERRAL_WELCOME_CENTS = 500;
export const REFERRAL_REWARD_CENTS_PER_MONTH = 500;
export const REFERRAL_COOKIE_DAYS = 30;
export const REFERRAL_PARAM = "ref";
export const REFERRAL_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // sin 0 O 1 I L
export const REFERRAL_CODE_LENGTH = 7;
export function normalizeReferralCode(raw: unknown): string | null; // recorta, mayúsculas; null si no son 6-8 del alfabeto
export function newReferralCode(random?: () => number): string;
export function referralRewardCents(period: BillingPeriodKey): number; // 500 × periodMonths
export function applyCredit(a: { priceCents: number; balanceCents: number }): { creditCents: number; chargeCents: number };
export const BILLING_CREDIT_KINDS = ["welcome", "reward", "applied", "returned", "adjust"] as const;
export type BillingCreditKind = (typeof BILLING_CREDIT_KINDS)[number];
export const REFERRAL_STATUSES = ["trial", "paying", "stopped", "free"] as const;
export type ReferralStatus = (typeof REFERRAL_STATUSES)[number];
export function referralStatus(a: { subStatus: string | null; inTrial: boolean; firstPaidAt: Date | null }): ReferralStatus;
export interface ReferralStateDto { enabled: boolean; code: string | null; url: string | null; currency: string; balanceCents: number; earnedCents: number; welcomeCents: number; referrals: { name: string; since: string; status: ReferralStatus }[] }
export interface BillingQuoteDto { action: "pay" | "scheduled" | "applied"; description: string; priceCents: number; creditCents: number; chargeCents: number; currency: string; message: string | null }
export interface CreditMovementDto { id: string; kind: BillingCreditKind; cents: number; note: string | null; createdBy: string | null; createdAt: string; otherOrgName: string | null; paymentId: string | null }
export interface PlatformReferralDto { code: string | null; url: string | null; referredBy: { id: string; name: string; byOperator: boolean } | null; referredCount: number; balanceCents: number; movements: CreditMovementDto[] }
export interface ReferralReportDto { totals: { referrals: number; paying: number; rewardedMonthCents: number; appliedMonthCents: number; unusedCents: number }; rows: { id: string; createdAt: string; referrer: { id: string; name: string }; referred: { id: string; name: string }; status: ReferralStatus; plan: string; generatedCents: number; byOperator: boolean }[] }
export const adjustCreditSchema = z.object({ cents: z.number().int().refine((n) => n !== 0), note: z.string().trim().min(3).max(300) });
export const setReferrerSchema = z.object({ referrerOrgId: z.string().min(1).nullable() });
```

- `billing.ts`: `billingPaymentSchema` gana `listCents: z.number()` y `creditCents: z.number()`, y `method` admite `"credit"`; `billingStateSchema` gana `creditCents: z.number()` y `subscription.nextChargeCents: z.number()`.
- `registerOrgSchema` y el esquema de la solicitud de `/empieza` ganan `referralCode: z.string().max(64).optional()`; `MarketingConversionDto` gana `referredBy: { id: string; name: string } | null`.

`applyCredit`: `creditCents = min(balance, price)`; si queda un resto menor de `BILLING_MIN_CHARGE_CENTS` y se usó saldo, `chargeCents = 0`. Sin saldo devuelve `{ creditCents: 0, chargeCents: price }`. `referralStatus`: suscripción `active` o `past_due` → `paying`; si no, en prueba → `trial`; si no, con `firstPaidAt` → `stopped`; si no → `free`.

- [ ] **Step 1: Write the failing tests** (`referral-rules.test.ts`)

```ts
test("applyCredit: resta el saldo y nunca cobra menos de un dólar", () => {
  assert.deepEqual(applyCredit({ priceCents: 4900, balanceCents: 1500 }), { creditCents: 1500, chargeCents: 3400 });
  assert.deepEqual(applyCredit({ priceCents: 1900, balanceCents: 2000 }), { creditCents: 1900, chargeCents: 0 });
  assert.deepEqual(applyCredit({ priceCents: 1900, balanceCents: 1850 }), { creditCents: 1850, chargeCents: 0 });
  assert.deepEqual(applyCredit({ priceCents: 1900, balanceCents: 1800 }), { creditCents: 1800, chargeCents: 100 });
  assert.deepEqual(applyCredit({ priceCents: 1900, balanceCents: 0 }), { creditCents: 0, chargeCents: 1900 });
  assert.deepEqual(applyCredit({ priceCents: 1900, balanceCents: -300 }), { creditCents: 0, chargeCents: 1900 });
});
test("referralRewardCents: USD 5 por mes pagado", () => {
  assert.deepEqual(["month", "half", "year"].map((p) => referralRewardCents(p as any)), [500, 3000, 6000]);
});
test("normalizeReferralCode: acepta lo razonable e ignora lo raro", () => {
  assert.equal(normalizeReferralCode(" k7m2qxa "), "K7M2QXA");
  for (const raw of ["", "K7M", "K7M2QXA9Z", "K7M2QX0", "../../etc", "x".repeat(40), "K7M2Q🙂A", null, 12, undefined]) assert.equal(normalizeReferralCode(raw), null);
});
test("newReferralCode: 7 caracteres del alfabeto, y normaliza a sí mismo", () => {
  const c = newReferralCode(); assert.equal(c.length, 7); assert.equal(normalizeReferralCode(c), c);
});
test("referralStatus", () => {
  assert.equal(referralStatus({ subStatus: "active", inTrial: false, firstPaidAt: new Date() }), "paying");
  assert.equal(referralStatus({ subStatus: "past_due", inTrial: false, firstPaidAt: new Date() }), "paying");
  assert.equal(referralStatus({ subStatus: null, inTrial: true, firstPaidAt: null }), "trial");
  assert.equal(referralStatus({ subStatus: "ended", inTrial: false, firstPaidAt: new Date() }), "stopped");
  assert.equal(referralStatus({ subStatus: null, inTrial: false, firstPaidAt: null }), "free");
});
```

- [ ] **Step 2:** `npm run test:referralrules -w @crm/api` → FAIL (no existe el módulo).
- [ ] **Step 3:** Implementar `referrals.ts` y los cambios de esquemas.
- [ ] **Step 4:** `npm run test:referralrules -w @crm/api` → PASS; `npm run typecheck -w @crm/shared` → sin errores (los errores de tipos en `apps/*` por los campos nuevos se resuelven en sus tareas).

### Task 2: Base de datos

**Files:**
- Create: `apps/api/prisma/migrations/20261210120000_referrals/migration.sql`
- Modify: `apps/api/prisma/schema.prisma`, `apps/api/src/infra/tenant/tenant-scope.ts` (añadir `"BillingCredit"` a `TENANT_MODELS`), `apps/api/test/rls.test.ts`

**Interfaces — Produces (modelos Prisma):**

```prisma
// Organization: referralCode String? @unique  + relaciones
model Referral {            // tabla de la plataforma, sin RLS (como marketing_conversions)
  id            String    @id @default(cuid())
  referrerOrgId String
  referredOrgId String    @unique
  code          String
  byOperator    String?   // correo del operador si lo puso a mano
  firstPaidAt   DateTime?
  createdAt     DateTime  @default(now())
  referrer Organization @relation("ReferralsMade", fields: [referrerOrgId], references: [id], onDelete: Cascade)
  referred Organization @relation("ReferredBy", fields: [referredOrgId], references: [id], onDelete: Cascade)
  @@index([referrerOrgId, createdAt])
  @@map("referrals")
}
model BillingCredit {       // por empresa, con RLS (misma política que billing_payments)
  id         String   @id @default(cuid())
  orgId      String
  kind       String   // welcome | reward | applied | returned | adjust
  cents      Int      // con signo
  referralId String?
  paymentId  String?  // reward: el pago del referido; applied/returned: el pago propio
  note       String?
  createdBy  String?
  createdAt  DateTime @default(now())
  org Organization @relation(fields: [orgId], references: [id], onDelete: Cascade)
  @@unique([kind, paymentId])
  @@index([orgId, createdAt])
  @@map("billing_credits")
}
// BillingPayment: listCents Int?  (precio antes del saldo; null en los pagos antiguos)   creditCents Int @default(0)
// MarketingConversion: referralCode String?   referrerOrgId String?
```

La migración añade además un índice único parcial que Prisma no expresa: `CREATE UNIQUE INDEX IF NOT EXISTS "billing_credits_welcome_once" ON "billing_credits"("orgId") WHERE "kind" = 'welcome'`.

- [ ] **Step 1:** Añadir a `rls.test.ts` la prueba «el saldo de una empresa no lo ve otra»: crear una fila `adjust` de 1500 para `o_a` dentro de `runInOrg("o_a")`; desde `runInOrg("o_b")`, `prisma.billingCredit.findMany()` devuelve `[]` y un `create` con `orgId: "o_a"` es rechazado.
- [ ] **Step 2:** Desde `apps/api`: `node ../../scripts/setup-rls-test-db.mjs` y `npm run test:rls` → FAIL (el modelo no existe).
- [ ] **Step 3:** Escribir los modelos, la migración (tablas, claves foráneas, RLS de `billing_credits` con el bloque `DO $$` de `20261130120000_billing`) y añadir `BillingCredit` a `TENANT_MODELS`. `npx prisma generate` en `apps/api`.
- [ ] **Step 4:** `node ../../scripts/setup-rls-test-db.mjs` y `npm run test:rls` → PASS, sin fallos nuevos.

### Task 3: El saldo en los pagos

**Files:**
- Create: `apps/api/src/modules/billing/billing-credit.ts`
- Modify: `apps/api/src/modules/billing/billing.service.ts`
- Test: `apps/api/test/billing-service.test.ts` (añadir `billing_credits` y `referrals` al borrado de `beforeEach`)

**Interfaces:**
- Consumes: `applyCredit` (Task 1); modelos (Task 2).
- Produces:
  - `billing-credit.ts`: `creditBalance(db, orgId: string): Promise<number>` (suma de `cents`); `lockCredit(tx, orgId: string): Promise<void>` (`pg_advisory_xact_lock` por empresa).
  - `BillingService.creditBalance(): Promise<number>` (empresa en curso).
  - `createPayment(orgId, spec, method, createdBy)`: en **una** transacción toma el candado, lee el saldo, y para `spec.kind === "plan"` aplica `applyCredit`; guarda `listCents = spec.amountCents`, `creditCents`, `amountCents = chargeCents`, `method = "credit"` si `chargeCents === 0 && creditCents > 0`, y la fila `applied` (`-creditCents`, `paymentId`).
  - `protected closePending(paymentId: string, status: "failed" | "canceled" | "expired", reason: string, mediaLabel?: string | null): Promise<boolean>`: `pending → status` una sola vez y, si tenía `creditCents > 0`, la fila `returned` (`+creditCents`, `paymentId`) en la misma transacción. `markFailed` pasa a ser una llamada a `closePending`; la usan también la caducidad de `recheckPayment`, la anulación de `startCheckout` y la de `finishCardRegistration`.
  - `startCheckout` anula además los pendientes `method: "auto"` cuando la empresa **no tiene tarjeta guardada** (esperan el registro de tarjeta: no hay cobro en vuelo).
  - `protected applyPaid(payment: PaymentRow, now: Date, g: { mediaLabel: string | null; gatewayOrder?: string | null }): Promise<boolean>`: el cuerpo de la transacción de `settle()` extraído tal cual.
  - `protected payWithCredit(payment: PaymentRow): Promise<CheckoutResultDto>`: para `amountCents === 0`: `applyPaid(payment, now, { mediaLabel: "Saldo" })`, luego `onPaid`; devuelve `{ status: "paid", paymentId }`. `startCheckout` lo llama justo después de `createPayment`, antes de tocar la pasarela, el cliente o el registro de tarjeta.
  - `toDto`: `listCents: p.listCents ?? p.amountCents`, `creditCents`, `method` con `"credit"`.

- [ ] **Step 1: Write the failing tests.** Ayudante `const credit = (orgId: string, cents: number) => base.billingCredit.create({ data: { orgId, kind: "adjust", cents, createdBy: "test" } })` y `const balance = async (orgId: string) => (await base.billingCredit.aggregate({ where: { orgId }, _sum: { cents: true } }))._sum.cents ?? 0`.

```ts
test("con saldo, el primer pago cobra el resto", async () => {
  // credit(A, 1500); startCheckout(PRO, link)
  // pending: [amountCents, listCents, creditCents] = [3400, 4900, 1500]; balance(A) === 0
  // payCheckout + confirm → plan "pro"; balance(A) === 0
});
test("el saldo no se aplica a los paquetes de tokens", async () => {
  // credit(A, 1500); startCheckout({kind:"pack", pack:"20m", method:"link"})
  // pending.amountCents === packPriceCents("20m"); pending.creditCents === 0; balance(A) === 1500
});
test("un pago que no se completa devuelve el saldo: anulado por otro, rechazado y caducado", async () => {
  // a) dos startCheckout seguidos: el primero queda "canceled"; el segundo lleva creditCents 1500; balance(A) === 0
  // b) la pasarela simulada rechaza el pago y se confirma: status "failed"; balance(A) === 1500
  // c) recheckPayment(id, ahora + 25 h): status "expired"; balance(A) === 1500
  // en los tres: una sola fila "returned" por pago
});
test("un pago con tarjeta que esperaba el registro suelta su saldo al pedir otro", async () => {
  // credit(A, 1500); startCheckout(PRO, card) sin tarjeta → redirect; startCheckout(PRO, link)
  // el primero "canceled"; el segundo creditCents 1500; balance(A) === 0
});
test("saldo que cubre todo: se paga sin pasarela", async () => {
  // credit(A, 5000); r = startCheckout(PRO, link) → r.status === "paid"
  // pago: [status, method, amountCents, creditCents] = ["paid", "credit", 0, 4900]; plan "pro"; balance(A) === 100
});
test("un resto menor de un dólar no se cobra", async () => {
  // credit(A, 4850) → status "paid"; creditCents 4850; amountCents 0; balance(A) === 0
});
test("sin saldo, el pago es el de siempre", async () => {
  // startCheckout(PRO, link): [amountCents, listCents, creditCents, method] = [4900, 4900, 0, "checkout"]; ninguna fila en billing_credits
});
test("dos pagos a la vez no gastan el mismo saldo", async () => {
  // credit(A, 1500); await Promise.all([startCheckout(PRO, link), startCheckout(PRO, link)])
  // suma de creditCents de los pagos "pending" <= 1500; balance(A) >= 0
});
```

- [ ] **Step 2:** `npm run test:billingservice -w @crm/api` → las pruebas nuevas FAIL; las anteriores PASS.
- [ ] **Step 3:** Implementar `billing-credit.ts` y los cambios de `billing.service.ts`.
- [ ] **Step 4:** `npm run test:billingservice -w @crm/api` → todo PASS (las anteriores sin tocar sus aserciones).

### Task 4: Renovaciones con saldo y la cifra antes de cobrar

**Files:**
- Modify: `apps/api/src/modules/billing/billing.logic.ts`, `billing.service.ts`, `billing.controller.ts`, `billing-emails.ts`
- Test: `apps/api/test/billing-logic.test.ts`, `billing-service.test.ts`, `billing-emails.test.ts`

**Interfaces:**
- Produces:
  - `renewalAction(a: { sub; hasCard; now; graceDays; covered: boolean })` gana `{ kind: "credit" }`. Orden: activa y sin vencer → `none`; activa, vencida y cancelada → `end canceled`; activa, vencida y `covered` → `credit`; `past_due` y `covered` → `credit` (antes que el fin de la gracia y sin esperar a `nextAttemptAt`); el resto, como hoy.
  - `BillingService.nextCharge(plan: PlanKey, period: BillingPeriodKey): Promise<{ priceCents: number; creditCents: number; chargeCents: number }>` (empresa en curso; `covered = creditCents > 0 && chargeCents === 0`).
  - `processRenewal`: con acción `credit` crea el pago de renovación (queda en cero) y llama a `payWithCredit` → `"charged"`. Con tarjeta y saldo parcial, `createPayment` ya resta y se cobra el resto.
  - `BillingService.quote(input: StartCheckoutInput): Promise<BillingQuoteDto>`: **no escribe nada**. Para eso, la parte de lectura de `decide()` pasa a `private resolve(orgId, input)` y `decide()` aplica encima sus escrituras de hoy. `POST /billing/quote` (ADMIN, cuerpo `startCheckoutSchema`).
  - `state()`: `creditCents` y `subscription.nextChargeCents`.
  - `BillingNoticeData.credit?: string` («USD 15»): cuando viene, los correos `paid`, `renews_soon`, `pay_due` y `trial_ending` añaden la línea «Saldo de referidos: −USD 15» y su `amount` es lo que se cobra. `remindersFor` no manda `pay_due` si `chargeCents === 0`.

- [ ] **Step 1: Write the failing tests.**

```ts
// billing-logic.test.ts
test("renewalAction con saldo que cubre la renovación", () => {
  // activa, vencida, sin tarjeta, covered → { kind: "credit" }
  // activa, vencida, con tarjeta, covered → { kind: "credit" }
  // activa, vencida, cancelAtPeriodEnd, covered → { kind: "end", reason: "canceled" }
  // past_due dentro de la gracia, sin tarjeta, covered → { kind: "credit" }
  // past_due con la gracia terminada, covered → { kind: "credit" }
  // activa, vencida, sin tarjeta, covered: false → { kind: "await_link" } (como hoy)
});
// billing-service.test.ts
test("renovación cubierta por saldo y sin tarjeta: se renueva sola", async () => {
  // A paga PRO por enlace; periodEnd al pasado; credit(A, 4900); processRenewal(now) === "charged"
  // sub: status "active", periodEnd un mes después del anterior; pago: [reason, method, amountCents] = ["renewal", "credit", 0]; balance(A) === 0
});
test("renovación cancelada: termina y no gasta saldo", async () => {
  // igual, con cancelAtPeriodEnd → "ended"; balance(A) === 4900
});
test("con tarjeta y saldo parcial se cobra el resto", async () => {
  // A paga PRO con tarjeta; periodEnd al pasado; credit(A, 1500); processRenewal → "charged"
  // pago de renovación: [amountCents, creditCents] = [3400, 1500]
});
test("quote: la cifra antes de pagar, sin escribir nada", async () => {
  // credit(A, 1500); quote(PRO link) → { action: "pay", priceCents: 4900, creditCents: 1500, chargeCents: 3400, currency: "USD" }
  // billing_payments sigue vacía y balance(A) === 1500
  // con suscripción PRO activa, quote(starter mensual) → action "scheduled" y pendingPlan sigue null
});
test("state: saldo y próximo cobro", async () => {
  // A con PRO activo y credit(A, 1500): state.creditCents === 1500; state.subscription.nextChargeCents === 3400
});
// billing-emails.test.ts
test("los correos con saldo muestran el descuento", () => {
  // billingEmail("pay_due", { …, amount: "USD 34", credit: "USD 15" }) contiene "Saldo de referidos" y "USD 34"
  // sin credit, el texto es idéntico al de hoy
});
```

- [ ] **Step 2:** `npm run test:billinglogic -w @crm/api` y `npm run test:billingservice -w @crm/api` → las nuevas FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Ambos comandos → PASS.

### Task 5: Referidos en el alta y en la solicitud de `/empieza`

**Files:**
- Create: `apps/api/src/modules/referrals/referrals.service.ts`, `referrals.module.ts`
- Modify: `apps/api/src/modules/organizations/organization.service.ts` y su módulo, `apps/api/src/modules/marketing/marketing.service.ts` y su módulo, `apps/api/src/app.module.ts`
- Test: `apps/api/test/referrals.test.ts` (base `crm_referrals_test`, con el arranque de `billing-service.test.ts`); script `"test:referrals"`

**Interfaces — Produces (`ReferralsService`):**

```ts
ensureCode(orgId: string): Promise<string>;                                   // lo crea si falta; reintenta ante choque de único
lookup(code: unknown): Promise<{ orgId: string; name: string } | null>;       // empresa activa con ese código
resolveForSignup(code: unknown, admin: { email: string; phone: string | null }): Promise<{ referrerOrgId: string; code: string } | null>;
```

- `resolveForSignup`: normaliza, busca (`runUnscoped`), y devuelve `null` si no hay empresa activa o si el correo (sin mayúsculas) o el teléfono del administrador nuevo coincide con el de **cualquier usuario** de esa empresa. Nunca lanza: un error interno se registra y devuelve `null`.
- `OrganizationService.register`: llama a `resolveForSignup(input.referralCode, …)` antes de la transacción (solo en la nube) y, **dentro** de la transacción del alta, crea la fila `Referral` y la fila `BillingCredit` `welcome` de `REFERRAL_WELCOME_CENTS` para la empresa nueva.
- `MarketingService.createRequest`: guarda `referralCode` normalizado y `referrerOrgId` (de `lookup`); `report()` devuelve `referredBy`.

- [ ] **Step 1: Write the failing tests** (`referrals.test.ts`; empresas `ref_a` «Ferretería Lima» con código `K7M2QXA` y administrador `dueno@ferreteria.test` / `+51999000111`).

```ts
test("resolveForSignup: un código válido lleva a quien recomienda, también en minúsculas y con espacios", …);  // " k7m2qxa " → { referrerOrgId: "ref_a", code: "K7M2QXA" }
test("resolveForSignup: código inexistente, raro o de empresa desactivada → null, sin lanzar", …);          // "ZZZZZZZ", "../../x", "x".repeat(40), "K7M2Q🙂A", undefined
test("resolveForSignup: no vale recomendarse a sí mismo", …);                                              // mismo correo en mayúsculas → null; mismo teléfono → null
test("ensureCode: crea el código una vez y lo conserva", …);
test("alta con código: queda el referido y USD 5 de bienvenida", …);          // referrals: 1 fila (ref_a → nueva); billing_credits de la nueva: [["welcome", 500]]
test("alta con código inválido: la cuenta se crea igual, sin referido", …);
test("alta que falla a medias no deja referido suelto", …);                    // subdominio ya ocupado → lanza; ninguna fila en referrals ni en billing_credits para ese alta
test("solicitud de /empieza de alguien recomendado: guarda quién lo recomendó, sin saldo", …);  // fila con referrerOrgId "ref_a"; report().conversions[0].referredBy.name === "Ferretería Lima"; billing_credits vacía
```

- [ ] **Step 2:** `npm run test:referrals -w @crm/api` → FAIL.
- [ ] **Step 3:** Implementar el servicio, el módulo y las dos integraciones.
- [ ] **Step 4:** `npm run test:referrals -w @crm/api` → PASS; `npm run test:marketing -w @crm/api` y `npm run test:signupphone -w @crm/api` → PASS.

### Task 6: El premio

**Files:**
- Modify: `apps/api/src/modules/billing/billing.service.ts`, `billing-renewals.service.ts`, `billing-emails.ts`
- Test: `apps/api/test/billing-service.test.ts`, `billing-emails.test.ts`

**Interfaces:**
- Consumes: `referralRewardCents` (Task 1), `applyPaid` / `payWithCredit` (Task 3), `processRenewal` con saldo (Task 4).
- Produces:
  - `protected awardReferral(payment: PaymentRow, now: Date): Promise<boolean>`: solo para `kind === "plan"` y `reason` `first` o `renewal`. En `runUnscoped("referidos: premio por un pago confirmado")`: busca el `Referral` de `payment.orgId` cuya empresa que recomienda esté activa; crea el `BillingCredit` `reward` de `referralRewardCents(payment.period)` para ella con `paymentId: payment.id` (un `P2002` significa «ya dado» y devuelve `false`). Si `firstPaidAt` era `null`, lo fija y avisa a sus administradores con el correo nuevo `referral_first_paid`. Si quien recomienda tiene la suscripción `past_due`, llama a `processRenewal(now)` en su contexto.
  - Se llama después de `applyPaid` en `settle()` y en `payWithCredit()`, envuelta en `try/catch`: un fallo aquí se registra y **nunca** cambia el resultado del pago.
  - `awardMissingRewards(now: Date): Promise<number>`: pagos de plan `paid` (`first` o `renewal`) de los últimos 35 días, de empresas con `Referral`, sin fila `reward`; llama a `awardReferral` por cada uno. `sweep()` lo suma en `SweepResult.rewarded`.
  - `BillingNoticeKind` gana `"referral_first_paid"`; `BillingNoticeData.referredName?: string`.

- [ ] **Step 1: Write the failing tests** (`base.referral.create({ data: { referrerOrgId: A, referredOrgId: B, code: "K7M2QXA" } })`).

```ts
test("el pago del referido da USD 5 por cada mes que paga", …);        // B paga PRO mes → balance(A) 500; en casos aparte, 6 meses → 3000 y un año → 6000
test("un aviso repetido de la pasarela no da dos premios", …);         // confirm dos veces → una fila reward
test("la subida de plan y los paquetes no dan premio", …);
test("el premio cuenta aunque el referido pague con su saldo", …);     // credit(B, 4900); B paga PRO → balance(A) 500
test("el premio usa el periodo del pago que se confirma", …);          // B mensual con pendingPeriod "year"; renovación → balance(A) sube 6000
test("quien recomendó está desactivada: el pago se confirma y no hay premio", …);   // organization A isActive false → B "pro"; balance(A) 0
test("un fallo al dar el premio no cambia el pago", …);                // awardReferral que lanza (subclase de prueba) → settle devuelve "paid"
test("premio que llega en la gracia y salda la deuda: se renueva", …); // A en Inicial past_due sin tarjeta, credit(A, 1500); B paga → A "active", balance(A) 100
test("awardMissingRewards da el premio que faltó y no lo repite", …);  // pago "paid" de B insertado a mano → 1; otra vez → 0
test("un solo correo a quien recomendó, la primera vez que su referido paga", …);  // primer pago: 1 correo referral_first_paid; segundo: 0
```

- [ ] **Step 2:** `npm run test:billingservice -w @crm/api` → las nuevas FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** `npm run test:billingservice -w @crm/api` → PASS.

### Task 7: Lo que pide la pantalla del cliente (API)

**Files:**
- Create: `apps/api/src/modules/referrals/referrals.controller.ts`
- Modify: `referrals.service.ts`, `referrals.module.ts`
- Test: `apps/api/test/referrals.test.ts`

**Interfaces — Produces:**
- `ReferralsService.state(): Promise<ReferralStateDto>` (empresa en curso): `enabled` = nube con cobro activo; `url = ${webBaseUrl()}/?ref=${code}`; `earnedCents` = suma de sus filas `reward`; cada referido con **solo** `name`, `since`, `status`.
- `GET /referrals` (JWT, ADMIN) → `ReferralStateDto`. `GET /referrals/code/:code` (pública) → `{ name: string }` o 404.

- [ ] **Step 1: Write the failing tests.**

```ts
test("state: enlace, saldo, ganado y mis referidos con solo nombre, fecha y estado", …);  // Object.keys(row) deepEqual ["name", "since", "status"]
test("state: una empresa no ve los referidos de otra", …);
test("state: en prueba, pagando, dejó de pagar y en Gratis", …);
test("lookup público: solo el nombre", …);                                               // deepEqual { name: "Ferretería Lima" }; código inexistente → null
```

- [ ] **Step 2:** `npm run test:referrals -w @crm/api` → FAIL. **Step 3:** Implementar. **Step 4:** → PASS; `npm run typecheck -w @crm/api` → sin errores.

### Task 8: Capturar el enlace en la web

**Files:**
- Create: `apps/web/src/lib/referral-touch.ts`, `apps/web/src/app/api/referral/route.ts`, `apps/web/src/features/marketing/ReferralRibbon.tsx`
- Modify: `apps/web/src/middleware.ts`, `apps/web/src/app/signup/actions.ts`, `apps/web/src/app/empieza/actions.ts`, y las páginas públicas donde va la franja (`app/page.tsx`, `app/precios`, `app/empieza`, `app/signup`)
- Test: `apps/web/test/referral-touch.test.ts`; script `"test:reftouch"`

**Interfaces — Produces:**
- `REF_COOKIE = "drn_ref"`; `nextReferral(url: URL, current: string | null): string | null` (un `?ref=` válido reemplaza; uno inválido o ausente conserva); `readRefCookie(raw: string | undefined): string | null`.
- El middleware escribe la cookie en los mismos hosts que la de publicidad (`capturesOn`), 30 días, `httpOnly`, `sameSite: "lax"`.
- Las dos acciones mandan `referralCode` leído de la cookie en el servidor.
- `GET /api/referral` lee la cookie y devuelve `{ name }` o `{ name: null }`. `ReferralRibbon` es un componente de cliente que la consulta al montar y pinta «Te recomienda {name}: USD 5 menos en tu primer pago»; así las páginas públicas siguen siendo estáticas.

- [ ] **Step 1: Write the failing tests.**

```ts
test("nextReferral: un enlace válido gana al anterior; uno raro no borra lo que había", () => {
  assert.equal(nextReferral(new URL("https://driony.com/?ref=k7m2qxa"), null), "K7M2QXA");
  assert.equal(nextReferral(new URL("https://driony.com/precios?ref=B3C4D5E"), "K7M2QXA"), "B3C4D5E");
  assert.equal(nextReferral(new URL("https://driony.com/?ref=../x"), "K7M2QXA"), "K7M2QXA");
  assert.equal(nextReferral(new URL("https://driony.com/"), "K7M2QXA"), "K7M2QXA");
  assert.equal(nextReferral(new URL("https://driony.com/"), null), null);
});
test("readRefCookie: solo devuelve un código con forma válida", …);
```

- [ ] **Step 2:** `npm run test:reftouch -w @crm/web` → FAIL. **Step 3:** Implementar. **Step 4:** → PASS; `npm run test:adtouch -w @crm/web` → PASS.

### Task 9: Ajustes › Plan

**Files:**
- Create: `apps/web/src/features/plans/ReferralPanel.tsx`
- Modify: `apps/web/src/lib/bff.ts` (`fetchReferralState(): Promise<ReferralStateDto>`, `fetchBillingQuote(input: StartCheckoutInput): Promise<BillingQuoteDto>`), `apps/web/src/features/plans/PlanSettings.tsx`, `BillingPanel.tsx`, y la ruta BFF de referidos si el comodín de `bff/billing` no la cubre

**Lo que se ve (spec, «Lo que verá el cliente»):**
- Bloque «Recomienda Driony» bajo el plan actual, solo si `enabled`: enlace con «Copiar» y «Enviar por WhatsApp» (`https://wa.me/?text=` con el enlace), las tres frases de la spec con los importes de `REFERRAL_*`, «Tu saldo» y «Ganado hasta hoy», la lista de referidos con su estado («En prueba», «Pagando · te da USD 5 al mes», «Dejó de pagar», «En Gratis») y el enlace «Condiciones» a la ayuda de planes.
- `PlanCheckout`: pide `quote` al abrirse y al cambiar plan, periodo o forma de pago, y muestra precio, «Saldo de referidos −USD X» y «Pagas USD Y» antes del botón; el botón lleva la cifra («Ir a pagar USD 34», «Pagar USD 34 con Visa ••0366», «Pagar con mi saldo» si es cero). También en la subida de plan.
- `BillingStatus`: «Se renueva sola el 30 dic por USD 34 (USD 49 − USD 15 de saldo)» con `nextChargeCents`; si es cero, «Se renueva sola con tu saldo».
- `PaymentsList`: «USD 34 (USD 49 − USD 15 de saldo)» cuando `creditCents > 0`; estado «Pagado con saldo» cuando `method === "credit"`.
- Con saldo de bienvenida y sin pagos: «Tienes USD 5 de saldo de bienvenida».

- [ ] **Step 1:** Implementar siguiendo las clases y el estilo de `BillingPanel.tsx`.
- [ ] **Step 2:** `npm run typecheck -w @crm/web` y `npm run lint -w @crm/web` → sin errores. La comprobación en pantalla es la Tarea 12.

### Task 10: Consola (API)

**Files:**
- Create: `apps/api/src/modules/referrals/platform-referrals.controller.ts` (protegido como la ruta de la consola de `marketing`)
- Modify: `referrals.service.ts`, `referrals.module.ts`
- Test: `apps/api/test/referrals.test.ts`

**Interfaces — Produces (`ReferralsService`):**

```ts
report(): Promise<ReferralReportDto>;                 // «este mes» = mes de calendario en UTC
forOperator(orgId: string): Promise<PlatformReferralDto>;
setReferrer(orgId: string, referrerOrgId: string | null, actor: string): Promise<PlatformReferralDto>;
adjustCredit(orgId: string, input: { cents: number; note: string }, actor: string): Promise<PlatformReferralDto>;
```

- Rutas: `GET /platform/referrals`, `GET /platform/orgs/:id/referral`, `POST /platform/orgs/:id/referrer` (`setReferrerSchema`), `POST /platform/orgs/:id/credit` (`adjustCreditSchema`).
- `setReferrer`: rechaza con 400 ponerse a sí misma y poner uno cuando ya hay otro (primero se quita); guarda `byOperator`; no da bienvenida; quitar borra la fila y no toca el saldo.
- `adjustCredit`: con el candado de `lockCredit`, rechaza con 400 «El saldo no puede quedar en negativo» si `saldo + cents < 0`.
- Las tres escrituras dejan entrada en el diario de la consola (`referrer_set`, `referrer_removed`, `credit_adjusted`), como hace `PlatformService.audit`.

- [ ] **Step 1: Write the failing tests.**

```ts
test("ajustar saldo: suma y resta con nota, y queda en el diario", …);
test("ajustar saldo: no puede quedar en negativo, ni ser 0, ni decimal", …);   // saldo 1500, cents -2000 → 400 y saldo 1500; adjustCreditSchema rechaza 0 y 12.5
test("poner un referido a mano: sin bienvenida, y sus pagos siguientes dan premio", …);
test("no se puede recomendar a sí misma ni cambiar un referido sin quitarlo", …);
test("quitar un referido no toca el saldo ganado", …);
test("report: totales del mes y una fila por referido con lo que generó", …);
test("forOperator: enlace, quién la recomendó, cuántas recomendó, saldo y movimientos con la otra empresa", …);
```

- [ ] **Step 2:** `npm run test:referrals -w @crm/api` → FAIL. **Step 3:** Implementar. **Step 4:** → PASS; `npm run typecheck -w @crm/api` → sin errores.

### Task 11: Consola (web)

**Files:**
- Create: `apps/web/src/features/platform/ReferralsPanel.tsx` y las rutas BFF `apps/web/src/app/api/bff/platform/referrals/route.ts`, `orgs/[id]/referral/route.ts`, `orgs/[id]/referrer/route.ts`, `orgs/[id]/credit/route.ts`
- Modify: `apps/web/src/lib/bff.ts` (`fetchPlatformReferrals`, `fetchPlatformOrgReferral`, `setPlatformReferrer`, `adjustPlatformCredit`), `PlatformConsole.tsx` (pestaña `"refs"` «Referidos» después de «Publicidad»), `OrgDrawer.tsx` (bloque «Referidos» y desglose en «Cobros en línea»), `MarketingPanel.tsx` («Recomendado por …»)

**Lo que se ve (spec, «Lo que verá el operador»):**
- Pestaña: los cinco números de arriba y la tabla Fecha · Recomendó · Empresa nueva · Estado · Plan · Generado, con filtro por estado; un clic en cualquiera de las dos empresas abre su ficha.
- Ficha: enlace, quién la recomendó (con «Poner» / «Quitar», que pide confirmación), a cuántas recomendó, saldo, movimientos, y «Ajustar saldo» (importe en dólares con signo y nota obligatoria).
- «Cobros en línea»: columnas Precio · Saldo · Cobrado cuando algún pago tiene saldo; «Pagado con saldo» como medio.

- [ ] **Step 1:** Implementar con las clases de la consola (`pc-section`, `pc-table`, `Kpi`).
- [ ] **Step 2:** `npm run typecheck -w @crm/web` y `npm run lint -w @crm/web` → sin errores.

### Task 12: Ayuda, arquitectura y comprobación completa

**Files:**
- Modify: `apps/web/content/docs/planes.md` (sección «Recomienda Driony» con las condiciones: es saldo y no dinero, no se transfiere, solo cuentan pagos en línea, Driony puede quitar un referido o saldo si hay abuso), `ARCHITECTURE-MULTITENANT.md` (los usos nuevos de `runUnscoped`: buscar el código en el alta, escribir el premio, la consola)

- [ ] **Step 1:** Escribir la ayuda y la nota de arquitectura.
- [ ] **Step 2:** Desde `apps/api`: `npm run test:referralrules`, `test:billingrules`, `test:billinglogic`, `test:billingservice`, `test:billinggateway`, `test:referrals`, `test:marketing`, `test:signupphone`, `test:plans`, y `node ../../scripts/setup-rls-test-db.mjs` + `npm run test:rls` → todo PASS. Desde la raíz: `npm run typecheck` y `npm run lint` → sin errores.
- [ ] **Step 3:** Recorrido en el navegador con la pasarela simulada, en una base y puertos propios (nunca los de otra sesión): crear la empresa A, copiar su enlace; abrir el enlace sin sesión, ver la franja, crear la empresa B; en B ver «USD 5 de saldo de bienvenida» y pagar Pro viendo «Pagas USD 44»; en A ver el referido «Pagando» y «Tu saldo: USD 5»; en la consola ver la pestaña «Referidos», la ficha de A con sus movimientos, ajustar saldo y ver el diario. Capturas de cada pantalla.
