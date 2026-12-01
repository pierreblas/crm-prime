# Cobro de planes con Flow · Plan de construcción

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** que una empresa elija su plan o compre tokens extra en Ajustes › Plan, pague con Flow (tarjeta guardada que se renueva sola, o pago único) y quede activa sola, con renovación, 7 días de gracia y bajada a Gratis, detrás de una interfaz de pasarela que admita otras más adelante.

**Architecture:** Driony lleva la suscripción en sus propias tablas (`billing_*`, por empresa y con RLS); la pasarela solo guarda la tarjeta y mueve dinero, a través de `BillingGateway` (Flow y una simulada). Las reglas de dinero y fechas son funciones puras en `@crm/shared` y en `billing.logic.ts`, probadas sin base; el servicio solo persiste. Un barrido cada 10 minutos cobra renovaciones, reintenta, avisa y baja a Gratis; los avisos de Flow solo traen un `token` y siempre se confirman preguntando a Flow.

**Tech Stack:** NestJS + Prisma (PostgreSQL con RLS), Next.js 15 + TanStack Query, `node:test` con `tsx`, `fetch` nativo y `node:crypto` (sin SDK de Flow).

**Spec:** `docs/superpowers/specs/2026-11-30-cobro-de-planes-flow-design.md`

## Global Constraints

- «Flow» es la pasarela de pagos. En el código todo se llama `billing` / pasarela; nunca `flow` a secas fuera de `gateway/flow*` (choca con los flujos de automatización).
- Precios, periodos y descuentos salen de `PLANS`, `BILLING_PERIODS`, `periodPrice` y `AI_PACKS` de `@crm/shared`; no se copian a la pasarela ni a la base.
- Importes en **centavos** (`Int`) en la base y entre módulos; moneda `BILLING_CURRENCY` (por defecto `USD`).
- Gracia `BILLING_GRACE_DAYS` = 7; reintentos con tarjeta los días 3 y 6 de la gracia; avisos sin tarjeta 7 y 3 días antes y el día; aviso de renovación con tarjeta 7 días antes solo para periodos `half` y `year`.
- Subir de plan: `(precio nuevo − precio actual) × ms que quedan / ms del periodo`, redondeado a centavos; menos de 100 centavos no se cobra.
- Meses de calendario: 31 ene + 1 mes = último día de febrero.
- Variables: `BILLING_GATEWAY` (`flow` | `fake`), `BILLING_CURRENCY`, `BILLING_GRACE_DAYS`, `BILLING_FLOW_API_KEY`, `BILLING_FLOW_SECRET_KEY`, `BILLING_FLOW_API_URL` (`https://sandbox.flow.cl/api` | `https://www.flow.cl/api`), `BILLING_SWEEP=off` para apagar el barrido.
- Sin pasarela configurada o en instalación propia (`TENANCY_MODE=single`), Ajustes › Plan queda como hoy.
- Solo administradores pagan, cambian tarjeta o cancelan. Los vendedores ven el plan como hoy.
- Las empresas sin `billing_subscriptions` (las de hoy, llevadas a mano) no las toca el barrido.
- Las claves de Flow nunca van a la base, a registros ni al navegador; de la tarjeta, solo marca y 4 dígitos.
- Textos de Ajustes › Plan, consola y correos en español (esas pantallas no están traducidas).
- Los avisos de Flow: POST `application/x-www-form-urlencoded` con solo `token`; se confirma con `payment/getStatus` o `customer/getRegisterStatus`. Estados de pago de Flow asumidos (a verificar en sandbox): 1 pendiente, 2 pagado, 3 rechazado, 4 anulado.

## Review Focus

1. **El mismo aviso llega dos veces a la vez** (confirmación y vuelta del navegador) → el plan se alarga una sola vez y el paquete se crea una sola vez.
2. **Aviso con importe o moneda distintos de lo pedido** → no activa nada, el pago queda `failed` con motivo y hay evento en la bitácora.
3. **Pago confirmado durante la gracia** → el periodo nuevo cuenta desde el vencimiento, no desde el día del pago, y se limpian reintentos.
4. **Volver de Flow sin haber pagado, o con un `p`/`c` ajeno o inventado** → nada cambia y la redirección va al subdominio de la empresa del pago, nunca a uno de la petición.
5. **Renovar a fin de mes** (periodo que empezó el 31) → la siguiente fecha es el último día del mes siguiente, sin saltarse meses.

---

### Task 1: Reglas de cobro puras en `@crm/shared`

**Files:**
- Create: `packages/shared/src/billing.ts`
- Modify: `packages/shared/src/index.ts` (exportar)
- Test: `apps/api/test/billing-rules.test.ts`; script `test:billingrules` en `apps/api/package.json`

**Interfaces:**
- Produces:
  - `BILLING_GRACE_DAYS = 7`, `BILLING_RETRY_DAYS = [3, 6] as const`, `BILLING_LINK_REMINDER_DAYS = [7, 3, 0] as const`, `BILLING_CARD_NOTICE_DAYS = 7`, `BILLING_MIN_CHARGE_CENTS = 100`
  - `addCalendarMonths(d: Date, months: number): Date` (UTC, recorta al último día)
  - `periodMonths(period: BillingPeriodKey): number`
  - `planPriceCents(plan: PlanKey, period: BillingPeriodKey): number` (de `periodPrice`; 0 para `free`)
  - `packPriceCents(pack: AiPackKey): number`
  - `upgradeCents(a: { from: PlanKey; to: PlanKey; period: BillingPeriodKey; periodStart: Date; periodEnd: Date; now: Date }): number` (0 si no sube o queda < `BILLING_MIN_CHARGE_CENTS`)
  - `formatCents(cents: number, currency: string): string` → `"USD 49"`, `"USD 15,50"`
  - Zod: `billingMethodSchema = z.enum(["card", "link"])`, `startCheckoutSchema` = unión discriminada por `kind`: `{ kind: "plan", plan: PlanKey (no free), period: BillingPeriodKey, method }` | `{ kind: "pack", pack: AiPackKey, method }`
  - Tipos DTO: `BillingPaymentDto { id, kind: "plan"|"pack", reason: "first"|"renewal"|"upgrade"|"pack", description, amountCents, currency, status: "pending"|"paid"|"failed"|"canceled"|"expired", method: "auto"|"checkout", mediaLabel: string|null, failureReason: string|null, createdAt, paidAt: string|null }`, `BillingStateDto { enabled: boolean; currency: string; subscription: { plan, period, status: "active"|"past_due"|"ended", periodEnd, cancelAtPeriodEnd, pendingPlan: PlanKey|null, pendingPeriod: BillingPeriodKey|null, graceEndsAt: string|null, lastFailure: string|null } | null; card: { brand: string; last4: string } | null; payments: BillingPaymentDto[] }`, `CheckoutResultDto = { status: "redirect"; url: string; paymentId: string } | { status: "paid" | "failed" | "pending"; paymentId: string; message?: string }`

- [ ] **Step 1: Write the failing tests** (`billing-rules.test.ts`)
  - `addCalendarMonths`: 2026-11-30 +1 → 2026-12-30; 2027-01-31 +1 → 2027-02-28; 2028-01-31 +1 → 2028-02-29; 2026-08-31 +6 → 2027-02-28; +12 desde 2026-11-30 → 2027-11-30; conserva la hora UTC.
  - `planPriceCents`: starter/month 1900, pro/month 4900, pro/half 26500, pro/year 47000, business/year 143000, free 0. `packPriceCents("20m")` 1200, `("60m")` 2900.
  - `upgradeCents`: starter→pro mensual, periodo 2026-11-01→2026-12-01, now 2026-11-16 → 1500; pro→starter → 0; pro→pro → 0; diferencia que queda en 80 centavos → 0; now ≥ periodEnd → 0.
  - `formatCents(4900, "USD")` "USD 49", `(1550, "USD")` "USD 15,50", `(143000, "USD")` "USD 1.430".
  - `startCheckoutSchema` rechaza `plan: "free"` y acepta `{ kind: "pack", pack: "60m", method: "link" }`.
- [ ] **Step 2:** `npm run test:billingrules -w @crm/api` → FAIL (`Cannot find` / exports undefined).
- [ ] **Step 3:** implementar en `billing.ts`; `npm run build -w @crm/shared`.
- [ ] **Step 4:** `npm run test:billingrules -w @crm/api` → PASS.
- [ ] **Step 5:** commit `Billing: pure charging rules (calendar months, prices in cents, upgrade difference)`.

### Task 2: Tablas con aislamiento por empresa

**Files:**
- Modify: `apps/api/prisma/schema.prisma` (cuatro modelos y relaciones en `Organization`)
- Create: `apps/api/prisma/migrations/20261130120000_billing/migration.sql`
- Modify: `apps/api/src/infra/tenant/tenant-scope.ts` (`TENANT_MODELS` += `BillingCustomer`, `BillingSubscription`, `BillingPayment`, `BillingEvent`)
- Test: `apps/api/test/rls.test.ts` (caso nuevo)

**Interfaces:**
- Produces (Prisma):
  - `BillingCustomer` (`billing_customers`): `id`, `orgId`, `gateway`, `gatewayCustomerId`, `email`, `cardBrand?`, `cardLast4?`, `cardSavedAt?`, timestamps; `@@unique([orgId, gateway])`.
  - `BillingSubscription` (`billing_subscriptions`): `id`, `orgId @unique`, `gateway`, `plan`, `period`, `status` (`active`|`past_due`|`ended`), `periodStart`, `periodEnd`, `cancelAtPeriodEnd Boolean @default(false)`, `pendingPlan?`, `pendingPeriod?`, `graceEndsAt?`, `nextAttemptAt?`, `attempts Int @default(0)`, `lastFailure?`, timestamps; `@@index([status, periodEnd])`, `@@index([nextAttemptAt])`.
  - `BillingPayment` (`billing_payments`): `id` (= orden enviada a la pasarela), `orgId`, `gateway`, `kind`, `reason`, `plan?`, `period?`, `pack?`, `amountCents Int`, `currency`, `status`, `method` (`auto`|`checkout`), `gatewayToken?`, `gatewayOrder?`, `mediaLabel?`, `failureReason?`, `coversFrom?`, `coversTo?`, `createdBy?` (userId o `system`), `paidAt?`, timestamps; `@@index([orgId, createdAt])`, `@@index([status, createdAt])`, `@@unique([gateway, gatewayToken])`.
  - `BillingEvent` (`billing_events`): `id`, `orgId`, `kind`, `paymentId?`, `dedupeKey?`, `details Json?`, `createdAt`; `@@unique([orgId, dedupeKey])`.
- Migración idempotente (`IF NOT EXISTS`) con la política `<tabla>_tenant_isolation` igual a `20261124120000_agent_corrections`, claves foráneas a `organizations` con `ON DELETE CASCADE`. CHECKs: `status` y `kind` en sus listas, `amountCents >= 0`.

- [ ] **Step 1: Write the failing test** en `rls.test.ts`: `"cobros: con el rol restringido cada empresa ve y escribe solo sus cobros"` — desde `o_a` crea un cliente, una suscripción, un pago y un evento; desde `o_b`, `SELECT` crudo sin `WHERE` sobre las cuatro tablas devuelve 0 filas, un `UPDATE` cruzado toca 0 y un `INSERT` con `orgId = 'o_a'` se rechaza.
- [ ] **Step 2:** desde `apps/api`: `npm run pretest:rls` y `npm run test:rls` → FAIL (la tabla no existe). *En esta máquina npm no corre `pretest` solo (`ignore-scripts=true`): siempre los dos comandos.*
- [ ] **Step 3:** modelos, migración, `TENANT_MODELS`; `npx prisma generate` en `apps/api`; aplicar a la base de desarrollo con `npx prisma migrate deploy`.
- [ ] **Step 4:** `npm run pretest:rls && npm run test:rls` → todo PASS; `npx tsc --noEmit -p tsconfig.json` limpio.
- [ ] **Step 5:** commit `Billing: tables for customers, subscriptions, payments and events, isolated per company`.

### Task 3: La pasarela: interfaz, Flow y simulada

**Files:**
- Create: `apps/api/src/modules/billing/gateway/billing-gateway.ts`, `gateway/flow-sign.ts`, `gateway/flow.gateway.ts`, `gateway/fake.gateway.ts`, `gateway/index.ts` (fábrica según `BILLING_GATEWAY`)
- Test: `apps/api/test/billing-gateway.test.ts`; script `test:billinggateway`

**Interfaces:**
- Produces:
  - `BILLING_GATEWAY = Symbol("BILLING_GATEWAY")`
  - `interface BillingGateway { readonly name: string; ensureCustomer(a: { orgId: string; name: string; email: string }): Promise<{ customerId: string }>; startCardRegistration(a: { customerId: string; returnUrl: string }): Promise<{ url: string }>; finishCardRegistration(token: string): Promise<{ ok: boolean; customerId: string; brand: string | null; last4: string | null }>; removeCard(customerId: string): Promise<void>; chargeSavedCard(a: { customerId: string; orderId: string; amountCents: number; currency: string; subject: string }): Promise<GatewayPayment>; createCheckout(a: { orderId: string; amountCents: number; currency: string; subject: string; email: string; confirmUrl: string; returnUrl: string }): Promise<{ url: string; token: string; gatewayOrder: string | null }>; getPayment(token: string): Promise<GatewayPayment>; }`
  - `interface GatewayPayment { orderId: string; status: "pending" | "paid" | "failed" | "canceled"; amountCents: number; currency: string; gatewayOrder: string | null; mediaLabel: string | null; failureReason: string | null }`
  - `flowSign(params: Record<string, string | number>, secret: string): string` (HMAC-SHA256 hex sobre nombres ordenados, `nombre+valor` sin separador, sin `s`)
  - `class FlowGateway implements BillingGateway` con `constructor(cfg: { apiKey: string; secretKey: string; apiUrl: string }, fetchImpl = fetch)`
  - `class FakeGateway implements BillingGateway` con estado en memoria y controles de prueba: `nextChargeFails: string | null`, `paidTokens: Set<string>`, `amountOverride?: number`
  - `createGateway(): BillingGateway | null` (null sin configuración; `fake` solo si `BILLING_GATEWAY=fake`)

- [ ] **Step 1: Write the failing tests**
  - `flowSign({ currency: "CLP", apiKey: "XXXX-XXXX-XXXX", amount: 5000 }, "k")` firma la cadena `amount5000apiKeyXXXX-XXXX-XXXXcurrencyCLP` (comparar con `createHmac` de `node:crypto`).
  - `FlowGateway` con `fetch` simulado: `createCheckout` hace POST a `<apiUrl>/payment/create`, cuerpo `application/x-www-form-urlencoded` con `commerceOrder`, `subject`, `currency`, `amount` (`49` para 4900 centavos, `15.5` para 1550), `email`, `urlConfirmation`, `urlReturn`, `paymentMethod=9`, `apiKey` y `s` correcta; devuelve `url = respuesta.url + "?token=" + token`.
  - `getPayment` hace GET a `<apiUrl>/payment/getStatus?...&token=...&s=...`; mapea `status` 1→pending, 2→paid, 3→failed, 4→canceled; `amount` 49 → 4900; `paymentData.media` → `mediaLabel`; con `lastError` usa su mensaje como `failureReason`.
  - `chargeSavedCard` → POST `customer/charge` con `customerId`, `amount`, `subject`, `commerceOrder`, `currency`.
  - `startCardRegistration` → POST `customer/register` con `url_return`; `finishCardRegistration` → GET `customer/getRegisterStatus`, `status` "1" = ok, con `creditCardType` y `last4CardDigits`.
  - Respuesta HTTP 400/401 de Flow → lanza `Error` con el `message` de Flow y sin la clave en el texto.
  - `createGateway()` → null sin variables; `FakeGateway` con `BILLING_GATEWAY=fake`.
- [ ] **Step 2:** `npm run test:billinggateway -w @crm/api` → FAIL.
- [ ] **Step 3:** implementar. Timeout de 30 s por llamada (`AbortSignal.timeout`).
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** commit `Billing: gateway interface with Flow and a fake one for tests`.

### Task 4: Aplicar un pago (lógica pura) y el servicio de cobro

**Files:**
- Create: `apps/api/src/modules/billing/billing.logic.ts`, `billing.service.ts`, `billing.module.ts`
- Modify: `apps/api/src/app.module.ts` (importar `BillingModule`)
- Test: `apps/api/test/billing-logic.test.ts`; script `test:billinglogic`; caso nuevo en `rls.test.ts`

**Interfaces:**
- Consumes: Task 1 (reglas), Task 2 (modelos), Task 3 (`BillingGateway`, `GatewayPayment`).
- Produces:
  - `type SubState` = campos de `BillingSubscription` que usa la lógica (`plan, period, status, periodStart, periodEnd, cancelAtPeriodEnd, pendingPlan, pendingPeriod, graceEndsAt`).
  - `paymentEffect(a: { sub: SubState | null; payment: { reason; plan?; period?; pack? }; paidAt: Date }): { sub: Partial<SubState> & { status: "active" } | null; orgPlan: PlanKey | null; orgPaidUntil: Date | null; pack: { tokens: number } | null }`
    - `first`: periodo desde `paidAt`; `renewal`: desde el `periodEnd` anterior (también en gracia) y aplica `pendingPlan`/`pendingPeriod`; `upgrade`: cambia el plan, no la fecha; `pack`: solo paquete. Limpia `graceEndsAt`, `nextAttemptAt`, `attempts`, `lastFailure`.
  - `BillingService`:
    - `state(): Promise<BillingStateDto>`
    - `startCheckout(input: StartCheckoutInput, userId: string): Promise<CheckoutResultDto>` (pago único y, con tarjeta guardada, cobro directo; tarjeta sin guardar → registro primero, Task 5)
    - `confirm(token: string): Promise<{ orgSlug: string; paymentId: string } | null>` — busca el pago por `gatewayToken` sin empresa (`runUnscoped`), entra a su empresa (`runInOrg`), pregunta a la pasarela y llama a `settle`.
    - `settle(paymentId: string, g: GatewayPayment): Promise<"paid" | "failed" | "ignored">` — compara importe y moneda; paso `pending → paid` con `updateMany({ where: { id, status: "pending" } })` dentro de `$transaction` junto con suscripción, `organizations.plan`/`planExpiresAt` y `ai_packs` (6 meses, `priceCents`, `createdBy: "billing"`); evento `payment_paid` o `payment_mismatch`.
    - `paymentStatus(id: string): Promise<BillingPaymentDto>` (para la pantalla que espera la confirmación)
  - Pedir otro pago por lo mismo anula (`canceled`) el `pending` anterior de esa empresa.

- [ ] **Step 1: Write the failing tests** (`billing-logic.test.ts`, sin base):
  - primer pago pro/month el 2026-11-30T15:00Z → periodo hasta 2026-12-30T15:00Z, `orgPlan "pro"`, `orgPaidUntil` igual.
  - renovación en gracia: `periodEnd` 2026-12-30, pagado el 2027-01-03 → nuevo `periodEnd` 2027-01-30 y `graceEndsAt` null.
  - renovación con `pendingPlan "starter"`, `pendingPeriod "year"` → plan starter, 12 meses, pendientes en null.
  - subida a business → plan business, misma `periodEnd`.
  - paquete 60m → `pack.tokens 60_000_000`, `sub` null, `orgPlan` null.
  - Caso nuevo en `rls.test.ts` (base real): `"cobros: un pago se aplica una sola vez y un importe distinto no activa nada"` — dos `settle` en paralelo del mismo pago dejan una sola suscripción con un solo periodo y `planExpiresAt` correcto; `settle` con `amountCents` distinto deja el pago `failed`, el plan en `free` y un evento `payment_mismatch`.
- [ ] **Step 2:** `npm run test:billinglogic -w @crm/api` y `npm run pretest:rls && npm run test:rls` → FAIL.
- [ ] **Step 3:** implementar `billing.logic.ts`, `BillingService`, `BillingModule` (provee `BILLING_GATEWAY` con `createGateway()`).
- [ ] **Step 4:** ambos PASS; tipos limpios.
- [ ] **Step 5:** commit `Billing: apply a confirmed payment once, to the plan or a token pack`.

### Task 5: Tarjeta guardada, rutas públicas y rutas de Ajustes

**Files:**
- Create: `apps/api/src/modules/billing/billing.controller.ts`, `billing-public.controller.ts`
- Modify: `billing.service.ts`
- Test: `apps/api/test/billing-service.test.ts`; script `test:billingservice`

**Interfaces:**
- Consumes: Task 4.
- Produces:
  - `BillingService.startCardRegistration(userId: string, paymentId?: string): Promise<{ url: string }>` — `ensureCustomer` (nombre de la empresa, correo del administrador), `returnUrl = <publicApiBase>/api/v1/billing/gateway/card-return?` + `p=<paymentId>` o `c=<billingCustomerId>`.
  - `BillingService.finishCardRegistration(token: string, ref: { p?: string; c?: string }): Promise<{ orgSlug: string; paymentId: string | null } | null>` — exige que el `customerId` que devuelve la pasarela sea el del cliente de esa referencia; guarda marca y 4 dígitos; con `p`, cobra ese pago con `chargeSavedCard` y llama a `settle`.
  - `BillingService.removeCard(userId)`, `cancelRenewal(userId)`, `reactivate(userId)`.
  - Rutas con sesión (`JwtAuthGuard` + `RolesGuard` + `@Roles(Role.ADMIN)` salvo `GET /billing`): `GET /billing`, `POST /billing/checkout`, `GET /billing/payments/:id`, `POST /billing/card`, `DELETE /billing/card`, `POST /billing/cancel`, `POST /billing/reactivate`. Límite: 10 pagos o registros por empresa por hora (en memoria, como el de acceso) → 429.
  - Rutas públicas bajo `/billing/gateway/`: `POST confirm` (cuerpo `token`) → 200 `"ok"` siempre; `GET|POST return?p=` y `GET|POST card-return?p=|c=` → confirman y redirigen 303 a `orgWebUrl(slug) + "/settings?tab=plan&pago=<paymentId>"` (o `&tarjeta=ok`); con referencia desconocida, a `webBaseUrl()`.

- [ ] **Step 1: Write the failing tests** (servicio con `FakeGateway` y Prisma simulado en memoria para las cuatro tablas y `organizations`):
  - pago único: `startCheckout({ kind: "plan", plan: "pro", period: "month", method: "link" })` → `redirect` con la URL simulada y un pago `pending`; la confirmación con su token deja el plan en `pro`.
  - con tarjeta guardada: `method: "card"` cobra al momento → `paid` sin redirección; con `nextChargeFails = "Tarjeta bloqueada"` → `failed` con ese motivo y el plan sigue igual.
  - tarjeta sin guardar: `method: "card"` → redirección a registrar; `finishCardRegistration` con la `p` del pago guarda `Visa ••0366` y deja el plan activo.
  - `finishCardRegistration` con una `c` de otra empresa (el `customerId` no coincide) → `null` y nada guardado.
  - `confirm` con un token desconocido → `null`, sin escribir.
  - un vendedor: `POST /billing/checkout` → 403 (metadato de roles en el controlador).
  - el undécimo pago en una hora → 429.
- [ ] **Step 2:** `npm run test:billingservice -w @crm/api` → FAIL.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** PASS; también `test:billinglogic` y `test:billinggateway`.
- [ ] **Step 5:** commit `Billing: pay once or save a card, with public return routes`.

### Task 6: Renovaciones, gracia, cambios de plan y tokens extra

**Files:**
- Modify: `billing.logic.ts` (decisiones del barrido y de cambios de plan), `billing.service.ts`
- Create: `apps/api/src/modules/billing/billing-renewals.service.ts`
- Test: `billing-logic.test.ts` (casos nuevos), `billing-service.test.ts` (casos nuevos)

**Interfaces:**
- Produces:
  - `renewalAction(a: { sub: SubState & { nextAttemptAt; attempts }; hasCard: boolean; now: Date; graceDays: number }): { kind: "none" } | { kind: "charge"; attempt: number } | { kind: "await_link" } | { kind: "end"; reason: "canceled" | "unpaid" }`
  - `planChange(a: { sub: SubState; to: PlanKey; period: BillingPeriodKey; now: Date }): { kind: "upgrade"; cents: number } | { kind: "upgrade_free" } | { kind: "at_renewal" } | { kind: "blocked_past_due" }`
  - `BillingRenewalsService.sweep(now = new Date()): Promise<{ charged: number; failed: number; ended: number; reminded: number; rechecked: number }>` cada 10 min (`setInterval` + `unref`, se apaga con `BILLING_SWEEP=off`), una empresa a la vez dentro de `runInOrg`; recorre: renovaciones vencidas, reintentos con `nextAttemptAt <= now`, fin de gracia, cancelaciones vencidas, avisos (Task 7) y pagos `pending` con token de entre 10 min y 24 h (preguntar a la pasarela) o de más de 24 h (`expired`).
  - `BillingService.startCheckout` entiende ahora cambios de plan con suscripción activa (`upgrade` cobra la diferencia; `at_renewal` guarda `pendingPlan`/`pendingPeriod` y devuelve `{ status: "paid" }` sin cobro) y paquetes (`kind: "pack"`).
  - Bajar a Gratis: `organizations.plan = "free"`, suscripción `ended`; `planExpiresAt` queda como estaba.

- [ ] **Step 1: Write the failing tests**
  - `renewalAction`: activa vencida con tarjeta → `charge 1`; sin tarjeta → `await_link`; `cancelAtPeriodEnd` vencida → `end canceled`; `past_due` con `nextAttemptAt` vencido y `attempts 1` → `charge 2`; `past_due` con `graceEndsAt <= now` → `end unpaid`; activa no vencida → `none`.
  - `planChange`: starter→pro mismo periodo a mitad → `upgrade 1500`; pro→starter → `at_renewal`; pro mensual→pro anual → `at_renewal`; diferencia de 80 centavos → `upgrade_free`; en `past_due` → `blocked_past_due`.
  - Servicio + barrido con `FakeGateway`: renovación con tarjeta que pasa alarga un periodo; que falla → `past_due`, `graceEndsAt = periodEnd + 7 d`, `nextAttemptAt = periodEnd + 3 d`, motivo guardado; segundo fallo → `nextAttemptAt = periodEnd + 6 d`; fin de gracia → plan `free`; una empresa sin suscripción con `planExpiresAt` vencido no se toca; pago `pending` de hace 30 min que la pasarela ya da por pagado se aplica; uno de hace 25 h → `expired`.
  - Paquete con tarjeta guardada: se cobra y aparece en `ai_packs` con 20 M y 6 meses.
- [ ] **Step 2:** `npm run test:billinglogic -w @crm/api && npm run test:billingservice -w @crm/api` → FAIL.
- [ ] **Step 3:** implementar; registrar `BillingRenewalsService` en `BillingModule`.
- [ ] **Step 4:** PASS (las tres baterías de cobro).
- [ ] **Step 5:** commit `Billing: renewals, grace period, plan changes and token packs`.

### Task 7: Avisos por correo y en el panel

**Files:**
- Create: `apps/api/src/modules/billing/billing-emails.ts`
- Modify: `billing-renewals.service.ts`, `billing.service.ts`, `packages/shared/src/schemas/platform.schema.ts` (`myPlanSchema.billing: billingStateSchema.nullable()`), `apps/api/src/modules/plans/plans.service.ts` (`mine()` incluye `billing`)
- Test: `billing-service.test.ts` (casos nuevos), `apps/api/test/billing-emails.test.ts` en la misma batería `test:billingservice`

**Interfaces:**
- Produces: `billingEmail(kind: BillingNoticeKind, d: { orgName: string; planName: string; amount: string; date: string; reason?: string; url: string }): RenderedEmail` con `renderSystemEmail`, `BillingNoticeKind = "paid" | "renews_soon" | "pay_due" | "charge_failed" | "grace_last_day" | "downgraded" | "canceled"`; `BillingService.notify(orgId, kind, dedupeKey, data)` manda a los administradores activos con `SystemMailer` (sin correo configurado, solo deja el evento) y no repite un `dedupeKey` (evento `notice:<kind>:<clave>`).

- [ ] **Step 1: Write the failing tests**
  - cada `kind` produce asunto y texto en español con el importe y la fecha; `charge_failed` incluye el motivo; ninguno contiene la palabra `token`.
  - el barrido con un enlace que vence en 7 días manda `pay_due` una vez; una segunda pasada no lo repite; con tarjeta y periodo `year` manda `renews_soon` a 7 días y con `month` no.
  - `mine()` de una empresa en `past_due` devuelve `billing.subscription.status "past_due"` y `lastFailure`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS.
- [ ] **Step 5:** commit `Billing: notices by email and in the plan data`.

### Task 8: Ajustes › Plan en la web

**Files:**
- Create: `apps/web/src/app/api/bff/billing/[...path]/route.ts` (solo `^(|checkout|card|cancel|reactivate|payments/[A-Za-z0-9_-]+)$`), `apps/web/src/features/plans/BillingPanel.tsx`, `apps/web/src/features/plans/PlanCheckout.tsx`, `apps/web/src/features/plans/BillingNotice.tsx`
- Modify: `apps/web/src/lib/bff.ts` (`fetchBilling`, `startCheckout`, `fetchBillingPayment`, `startCardRegistration`, `removeCard`, `cancelRenewal`, `reactivateRenewal`), `PlanSettings.tsx` (botón «Elegir» en cada tarjeta para administradores con cobro habilitado; correo como enlace secundario), `apps/web/src/components/AppShell.tsx` (`BillingNotice` para administradores), `apps/web/src/app/globals.css`
- Test: recorrido en el navegador con la pasarela simulada (Task 10); tipos con `npx tsc --noEmit`

**Interfaces:**
- Consumes: rutas de Task 5, DTOs de Task 1, `billing` de Task 7 en `useMyPlan()`.
- Produces: la pantalla del dibujo del diseño. Al volver con `?pago=<id>`: «Estamos confirmando tu pago» y consulta `GET /billing/payments/:id` cada 3 s hasta `paid`/`failed` (máximo 2 min), luego invalida `MY_PLAN_KEY` y `["ai-status"]`. Con `?tarjeta=ok`, aviso «Tarjeta guardada». `BillingNotice`: si `past_due`, franja con el motivo, los días que quedan y «Pagar ahora».

- [ ] **Step 1:** implementar la ruta del BFF y las funciones de `bff.ts`.
- [ ] **Step 2:** implementar `PlanCheckout` (elige método; tarjeta guardada → «Pagar USD 49 con Visa ••0366»), `BillingPanel` (estado, tarjeta, cancelar/reactivar, pagos), `BillingNotice`.
- [ ] **Step 3:** `cd apps/web && npx tsc --noEmit` limpio; `npm run check:i18n -w @crm/web` sin fallos nuevos (ya fallan `alerts.pushChannel` e `inbox.previewSticker`).
- [ ] **Step 4:** commit `Billing: choose, pay and manage the plan in Settings`.

### Task 9: Consola del operador, textos públicos y documentación

**Files:**
- Modify: `apps/api/src/modules/platform/platform.service.ts` (`detail()` añade `billing`), `platform.controller.ts` (`POST platform/orgs/:id/billing/cancel`), `packages/shared/src/schemas/platform.schema.ts`, `apps/web/src/features/platform/OrgDrawer.tsx` (sección «Cobros»), `apps/web/src/features/marketing/Pricing.tsx`, `apps/web/content/docs/planes.md`, `.env.example`, `DESIGN.md` si hay estilos nuevos
- Test: caso en `billing-service.test.ts`: cancelar desde la consola deja `cancelAtPeriodEnd` y un evento con el operador

- [ ] **Step 1:** test que falla → **Step 2:** implementar → **Step 3:** PASS y tipos limpios.
- [ ] **Step 4:** textos: precios y `planes.md` (cómo se paga, renovación, gracia, cancelar, tokens extra con Flow), `.env.example` con las variables y la URL de pruebas.
- [ ] **Step 5:** commit `Billing: operator view, pricing copy and docs`.

### Task 10: Comprobación de punta a punta

- [ ] **Step 1:** batería completa de la API (todos los `test:*`, con `npm run pretest:rls` antes de `test:rls`), tipos de API y web.
- [ ] **Step 2:** app de ejemplo (API 3011, web 3012) con `BILLING_GATEWAY=fake`: pago único, tarjeta, renovación forzando fechas, fallo y gracia, bajada a Gratis, compra de tokens, vista de vendedor; capturas en escritorio y celular.
- [ ] **Step 3:** con las claves de pruebas de Flow en el `.env` (las pone el dueño): pago único en USD, registro de la tarjeta de prueba de Perú aceptada `5293138086430769` y la rechazada `4551708161768059` (vencimiento cualquiera, CVV 123), cobro automático en USD y los números de estado reales; ajustar el mapeo si difieren.
- [ ] **Step 4:** devolver la app de ejemplo a como estaba, apagar servidores y Docker; bitácora, decisiones y pendientes en Obsidian.
