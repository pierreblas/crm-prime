# Landing de anuncios y tabla de publicidad · Plan de construcción

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** driony.com/empieza para los anuncios de Meta, con registro y formulario de implementación o reunión, y una tabla que guarda de qué anuncio viene cada cuenta y cada solicitud, visible en la pestaña «Publicidad» del admin y con las solicitudes también en el CRM propio.

**Architecture:** El middleware de la web guarda los UTMs en una cookie propia (`drn_ad`, 30 días) en el dominio raíz. El registro y el formulario la leen en sus acciones de servidor y la mandan a la API. Un módulo nuevo `marketing` en la API guarda cada conversión en `marketing_conversions` (tabla de plataforma, sin empresa); las solicitudes, además, entran a la empresa propia del cotizador por `LeadService.ingestLead` con una oportunidad en su etapa de entrada. El registro no depende del módulo: emite `organization.registered` y el módulo lo escucha (AuthModule → OrganizationsModule ya existe, y un import directo cerraría un círculo).

**Tech Stack:** NestJS + Prisma (PostgreSQL con RLS y rol `crm_app`), Next.js 15 (App Router, server actions, middleware), zod en `@crm/shared`, `node:test` con `tsx`.

**Spec:** `docs/superpowers/specs/2026-12-09-landing-anuncios-design.md`

## Global Constraints

- Ruta pública: `/empieza`. Botones: «Prueba gratis 15 días» (a `/signup`) y «Quiero que me lo implementen» (ancla `#implementacion`). Línea de confianza: «Sin tarjeta · plan Gratis después · partner de Meta».
- Implementación «a cotizar»; incluye: conectar su número (y seguir usando WhatsApp en el celular), armar el agente con su catálogo y sus preguntas frecuentes, los flujos de seguimiento y capacitar a su equipo.
- Cookie `drn_ad`, 30 días, solo en el dominio raíz (nunca en subdominios de empresa ni en `admin.`). Gana el último anuncio (URL con `utm_*` o `fbclid`); sin anuncio, solo se guarda la web externa de la que venía si aún no hay cookie.
- Cada UTM, como mucho 200 caracteres; `fbclid`, página de llegada y referrer, 500.
- Formulario: nombre, WhatsApp (misma regla que el alta, `signupPhoneSchema`), empresa obligatorios; correo, rubro (`BUSINESS_TYPES`), día (desde hoy, hora de Lima) y franja (`morning` | `afternoon`), mensaje (500) opcionales; `interest`: `implementation` | `meeting`.
- Antiabuso: campo trampa `website` (si llega lleno, la acción responde éxito y no envía nada); más de 20 solicitudes en el último minuto → 429 «Hay muchas solicitudes en este momento. Inténtalo en unos minutos.»; el mismo número en 10 minutos devuelve la solicitud anterior sin crear otra.
- Píxel: solo con `NEXT_PUBLIC_META_PIXEL_ID`; en páginas públicas y `/signup`, nunca en el panel. Eventos `PageView`, `Lead` (formulario), `CompleteRegistration` (alta), con `eventID` guardado en la tabla.
- Fuente en el CRM: «Landing de anuncios»; etiquetas `landing` y `implementación` | `reunión`; oportunidad «Implementación · {empresa}» o «Reunión · {empresa}».
- Si no hay empresa propia, o el CRM falla, la solicitud se guarda igual.
- Página de anuncios con `robots: noindex` (decisión de Claude: no compite con la portada en buscadores).
- Textos en español, de tú; estilo de marca de DESIGN.md (sin mayúsculas de estilo, radios de las fichas, estados con icono o palabra).

## Review Focus

1. Llega con UTMs a un subdominio de empresa o a `admin.` → no se guarda cookie (prueba en Task 2).
2. UTMs larguísimos o con HTML → se recortan a 200 y se pintan como texto (prueba en Task 2; React escapa).
3. WhatsApp escrito con `0052…` o espacios → se guarda normalizado; día pasado → rechazado (prueba en Task 1).
4. Empresa propia elegida pero sin embudo, o `ingestLead` que falla → la solicitud se guarda sin enlace al CRM y la consola lo dice (prueba en Task 3).
5. Sin número de píxel o con un bloqueador de anuncios → la página funciona y nada lanza error (prueba en Task 4).

---

### Task 1: Esquemas compartidos

**Files:**
- Create: `packages/shared/src/schemas/marketing.schema.ts` (y exportarlo desde el índice de `@crm/shared`)
- Modify: `packages/shared/src/schemas/organization.schema.ts` (`registerOrgSchema.attribution`)
- Test: `apps/api/test/marketing.test.ts` (primera parte) + script `test:marketing` en `apps/api/package.json`

**Interfaces:**
- Produces:
  - `AD_COOKIE = "drn_ad"`, `AD_COOKIE_DAYS = 30`, `AD_TEXT_MAX = 200`, `AD_URL_MAX = 500`
  - `adAttributionSchema` → `AdAttribution { utmSource, utmMedium, utmCampaign, utmContent, utmTerm, fbclid, landingPath, referrer: string | null; firstSeenAt: string | null (ISO); eventId: string | null }` (todo con `.default(null)`, recortes con `.transform`, no con error)
  - `marketingInterests = ["implementation", "meeting"]`, `marketingSlots = ["morning", "afternoon"]`
  - `marketingRequestSchema` → `MarketingRequestInput { name, phone, company, email?, businessType?, interest, preferredDate?, preferredSlot?, message?, attribution? }`
  - `MarketingConversionDto { id, kind: "signup" | "request", createdAt, org: { id, name, slug } | null, name, phone, email, company, businessType, interest, preferredDate, preferredSlot, message, utmSource, utmMedium, utmCampaign, utmContent, utmTerm, fbclid, landingPath, referrer, firstSeenAt, crmUrl: string | null }`
  - `MarketingReport { days: 7 | 30 | 90; crmReady: boolean; campaigns: { source: string; medium: string | null; campaign: string | null; signups: number; requests: number }[]; conversions: MarketingConversionDto[] }`
  - `registerOrgSchema` gana `attribution: adAttributionSchema.optional()`

- [ ] **Step 1: Pruebas que fallan** en `apps/api/test/marketing.test.ts`: «la solicitud pide nombre, WhatsApp y empresa» (falta cada uno → error en ese campo); «el WhatsApp se normaliza» (`"0052 1 55 1234 5678"` → `"+5215512345678"`); «el día no puede ser pasado» (ayer en hora de Lima → error en `preferredDate`; hoy → pasa); «los UTMs se recortan a 200 y la página a 500» (cadena de 300 → largo 200); «el alta acepta y guarda attribution, y sigue pasando sin ella».
- [ ] **Step 2:** `npx tsx --test test/marketing.test.ts` (en `apps/api`) → falla al importar `marketingRequestSchema`.
- [ ] **Step 3:** Escribir los esquemas. El «hoy» se calcula con `Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" })`.
- [ ] **Step 4:** `npm run build -w @crm/shared` y la prueba → pasa.
- [ ] **Step 5:** Commit `feat(publicidad): esquemas de la atribución y de la solicitud de la landing`.

### Task 2: Captura de UTMs en la web

**Files:**
- Create: `apps/web/src/lib/ad-touch.ts`
- Modify: `apps/web/src/middleware.ts` (escribir la cookie en `forward`; `"/empieza"` en `RAIZ_PERMITIDAS`)
- Test: `apps/web/test/ad-touch.test.ts` + script `test:adtouch`

**Interfaces:**
- Consumes: `AD_COOKIE`, `AD_COOKIE_DAYS`, `AdAttribution` (Task 1)
- Produces:
  - `capturesOn(host: string, baseDomain: string): boolean` — true solo en el dominio raíz (o `www.`); sin `baseDomain` (una sola empresa), true
  - `nextAdTouch(url: URL, referer: string | null, current: AdAttribution | null, now: Date, ownHost: string): AdAttribution | null` — devuelve el valor a guardar o `null` si no hay que tocar la cookie
  - `readAdCookie(raw: string | undefined): AdAttribution | null` (JSON roto → null) y `writeAdCookie(a: AdAttribution): string`

- [ ] **Step 1: Pruebas que fallan:** «con utm_* guarda los cinco, fbclid, página y referrer»; «otro anuncio después reemplaza al primero»; «sin anuncio y sin cookie, guarda la web externa de la que venía»; «sin anuncio, con cookie, no la toca»; «venir de la propia driony.com no cuenta como referrer»; «en `acme.driony.com` y `admin.driony.com` no captura»; «un utm de 300 caracteres o con `<script>` se guarda recortado a 200, tal cual como texto»; «cookie rota → null».
- [ ] **Step 2:** `npx tsx --test test/ad-touch.test.ts` (en `apps/web`) → falla.
- [ ] **Step 3:** Escribir `ad-touch.ts`; en el middleware, si `capturesOn` y `nextAdTouch` devuelve valor, `res.cookies.set(AD_COOKIE, writeAdCookie(v), { maxAge: 30 días, path: "/", sameSite: "lax", httpOnly: true, secure en https })`.
- [ ] **Step 4:** Prueba → pasa; `npx tsc --noEmit` en `apps/web` sin errores.
- [ ] **Step 5:** Commit `feat(publicidad): la web guarda de qué anuncio llega cada visita`.

### Task 3: Tabla y solicitudes en la API

**Files:**
- Modify: `apps/api/prisma/schema.prisma` (modelo `MarketingConversion` → `marketing_conversions`; relación `org Organization?` con `onDelete: SetNull` y su lista inversa en `Organization`)
- Create: `apps/api/prisma/migrations/20261209130000_marketing_conversions/migration.sql`
- Create: `apps/api/src/modules/marketing/{marketing.module.ts, marketing.service.ts, marketing.controller.ts}`
- Modify: `apps/api/src/modules/platform/implementations.service.ts` (dos métodos públicos), `platform.module.ts` (exportar `ImplementationsService` y `PlatformAdminGuard`), `apps/api/src/app.module.ts` (importar `MarketingModule`)
- Modify: `apps/api/src/i18n/messages.ts` (traducción de cada mensaje nuevo de error)
- Test: `apps/api/test/marketing.test.ts` (segunda parte), `apps/api/test/rls.test.ts`

**Interfaces:**
- Consumes: `marketingRequestSchema`, `AdAttribution` (Task 1); `LeadService.ingestLead(input, null, { via: "webhook", formName: "Landing de anuncios" })`; `runInOrg`, `runUnscoped`
- Produces:
  - Modelo: `id, kind ("signup" | "request"), orgId?, name?, phone?, email?, company?, businessType?, interest?, preferredDate? (AAAA-MM-DD), preferredSlot?, message?, utmSource?…utmTerm?, fbclid?, landingPath?, referrer?, firstSeenAt? (DateTime), crmContactId?, crmDealId? (texto, sin clave foránea: viven en otra empresa), eventId?, createdAt`; índices `(createdAt)` y `(phone, createdAt)`
  - `ImplementationsService.ownCrm(): Promise<{ orgId: string; slug: string; stageId: string } | null>` (null si no hay empresa propia o no tiene embudo)
  - `ImplementationsService.createOwnDeal(own, contactId: string, title: string): Promise<{ id: string }>` (misma creación y eventos que `linkCrm`)
  - `ImplementationsService.ownDealUrls(dealIds: string[]): Promise<Map<string, string>>` (solo las que siguen existiendo)
  - `MarketingService.createRequest(input: MarketingRequestInput): Promise<{ id: string; duplicate: boolean }>`
  - Ruta pública `POST /api/v1/marketing/requests` (204 no: devuelve `{ id }`)

- [ ] **Step 1: Pruebas que fallan** (dobles de prisma, LeadService e ImplementationsService): «guarda la solicitud con sus UTMs»; «con empresa propia, entra como lead con fuente, etiquetas y campos (empresa, correo, rubro, día, franja, mensaje y utm_*) y crea la oportunidad "Implementación · Sol SAC"»; «sin empresa propia, la guarda igual sin enlace»; «si el CRM falla, la guarda igual sin enlace»; «el mismo número en 10 minutos devuelve la anterior, sin otra fila ni otro lead»; «con 20 en el último minuto, responde 429 con el mensaje». En `rls.test.ts`: «la solicitud de la landing entra a la empresa propia con el rol restringido» (crea una empresa con embudo, la elige como propia en los ajustes del cotizador, llama a `createRequest`, comprueba contacto, oportunidad y fila).
- [ ] **Step 2:** Ejecutar → fallan.
- [ ] **Step 3:** Modelo, migración (`CREATE TABLE … IF NOT EXISTS`, índices, clave foránea a `organizations` con `ON DELETE SET NULL`; sin RLS: es de la plataforma, como las del cotizador; los permisos de `crm_app` llegan por los privilegios por defecto), `npm run db:generate -w @crm/api` (con la API apagada), servicio, controlador y módulo. Las escrituras y lecturas de la tabla van en `runUnscoped("publicidad: …")`.
- [ ] **Step 4:** `npx tsx --test test/marketing.test.ts`; `node ../../scripts/setup-rls-test-db.mjs` y `npx tsx --test test/rls.test.ts` → pasan; `npx tsx scripts/check-i18n.ts` no suma mensajes nuevos sin traducir.
- [ ] **Step 5:** Commit `feat(publicidad): tabla de conversiones y solicitudes de la landing al CRM propio`.

### Task 4: Alta con atribución y píxel de Meta

**Files:**
- Modify: `apps/api/src/modules/organizations/organization.service.ts` (emitir `organization.registered` con `{ orgId, attribution }` tras el alta; `@Optional() @Inject(EventEmitter2)`)
- Modify: `apps/api/src/modules/marketing/marketing.service.ts` (`@OnEvent("organization.registered", { async: true })` → `recordSignup`)
- Modify: `apps/web/src/app/signup/actions.ts` (leer `drn_ad` con `cookies()` y mandarla en `attribution`, junto al `eventId` que llega del formulario)
- Modify: `apps/web/src/app/signup/SignupForm.tsx` (genera `eventId`, dispara `CompleteRegistration` antes de saltar al subdominio)
- Create: `apps/web/src/lib/meta-pixel.ts`, `apps/web/src/features/marketing/MetaPixel.tsx`
- Modify: `apps/web/src/app/signup/page.tsx`, `apps/web/src/features/marketing/chrome.tsx` (`MarketingFooter` monta `<MetaPixel />`)
- Modify: `docker-compose.prod.yml` y `apps/web/Dockerfile` (`NEXT_PUBLIC_META_PIXEL_ID`), `apps/web/content/docs/autoalojado.md` (la variable), `apps/web/src/app/privacy/page.tsx` (píxel y cookie de UTMs)
- Test: `apps/api/test/marketing.test.ts` (tercera parte), `apps/web/test/meta-pixel.test.ts` + script `test:metapixel`

**Interfaces:**
- Consumes: `AdAttribution` (Task 1), `readAdCookie` (Task 2), `MarketingService` (Task 3)
- Produces:
  - `MarketingService.recordSignup(e: { orgId: string; attribution: AdAttribution | null }): Promise<void>` (nunca lanza: registra en el log)
  - `metaPixelId(raw: string | undefined): string | null` (vacío o espacios → null; solo cifras)
  - `trackMeta(event: "Lead" | "CompleteRegistration", eventId: string): void` (sin `window.fbq`, no hace nada)
  - `newEventId(): string` (`crypto.randomUUID()`)

- [ ] **Step 1: Pruebas que fallan:** «el alta emite organization.registered con la atribución»; «recordSignup guarda kind signup con orgId y UTMs; sin atribución, la guarda como directo»; «si la tabla falla, recordSignup no lanza»; `metaPixelId("")`, `(" 123 ")`, `("abc")`; «trackMeta sin fbq no lanza»; «trackMeta con fbq llama `track` con `{ eventID }`».
- [ ] **Step 2:** Ejecutar → fallan.
- [ ] **Step 3:** Implementar. `MetaPixel` usa `next/script` (`afterInteractive`) con el fragmento estándar de Meta (`init` + `PageView`) y devuelve `null` sin id.
- [ ] **Step 4:** Pruebas → pasan; `npx tsx --test test/signup-phone.test.ts test/signup-verification.test.ts` sigue en verde; tipos sin errores.
- [ ] **Step 5:** Commit `feat(publicidad): el alta guarda su anuncio y avisa al píxel de Meta`.

### Task 5: La página /empieza

**Files:**
- Create: `apps/web/src/app/empieza/page.tsx` (metadata con `robots: { index: false }`), `apps/web/src/app/empieza/actions.ts`
- Create: `apps/web/src/features/marketing/AdLanding.tsx` (secciones), `apps/web/src/features/marketing/AdRequestForm.tsx` (cliente)
- Modify: `apps/web/src/features/marketing/landing.css` (clases `lp-ad*`)

**Interfaces:**
- Consumes: `marketingRequestSchema`, `BUSINESS_TYPES`, `PLANS`, `TRIAL_DAYS` (shared); `readAdCookie` (Task 2); `trackMeta`, `newEventId`, `MetaPixel` (Task 4); `POST /api/v1/marketing/requests` (Task 3)
- Produces: `sendAdRequest(data: unknown): Promise<{ ok: true } | { ok: false; error: string; field?: string }>`

- [ ] **Step 1:** Secciones del spec: cabecera con el logo sin enlace; titular y dos botones; cuatro tareas del agente con una captura real de las que ya usa la portada; los cuatro planes desde `PLANS`; «Te lo dejamos funcionando» con lo que incluye, «te cotizamos según tu negocio» y el formulario (`id="implementacion"`); cinco preguntas frecuentes con respuestas que ya dicen la portada o la ayuda; cierre con la prueba gratis; `MetaPixel`. Primero el celular.
- [ ] **Step 2:** Acción: trampa `website` → `{ ok: true }` sin enviar; valida con `marketingRequestSchema`; agrega `attribution` de la cookie y el `eventId`; traduce 400/429 como el alta. Formulario: éxito «Listo, te escribimos por WhatsApp para coordinar» y `trackMeta("Lead", eventId)`; errores junto a su campo.
- [ ] **Step 3:** `npx tsc --noEmit` en `apps/web`; `npm run test:theme -w @crm/web` en verde.
- [ ] **Step 4:** Commit `feat(publicidad): landing /empieza para los anuncios`.

### Task 6: Pestaña «Publicidad» del admin

**Files:**
- Modify: `apps/api/src/modules/marketing/{marketing.service.ts, marketing.controller.ts}` (`report`, `GET /api/v1/platform/marketing?days=`, con `PlatformAdminGuard`)
- Create: `apps/web/src/app/api/bff/platform/marketing/route.ts`, `apps/web/src/features/platform/MarketingPanel.tsx`
- Modify: `apps/web/src/lib/bff.ts` (`fetchPlatformMarketing(days)`), `apps/web/src/features/platform/PlatformConsole.tsx` (pestaña `"ads"` → «Publicidad»), `apps/web/src/app/globals.css` (clases `pc-ads*`)
- Test: `apps/api/test/marketing.test.ts` (cuarta parte), `apps/api/test/rls.test.ts`

**Interfaces:**
- Consumes: `MarketingReport`, `MarketingConversionDto` (Task 1); `ImplementationsService.ownCrm`, `ownDealUrls` (Task 3)
- Produces: `MarketingService.report(days: 7 | 30 | 90): Promise<MarketingReport>`; `fetchPlatformMarketing(days: 7 | 30 | 90): Promise<MarketingReport>`

- [ ] **Step 1: Pruebas que fallan:** «report agrupa por fuente · medio · campaña con cuentas y solicitudes»; «sin UTMs, la fuente es el dominio del referrer o "directo"»; «solo trae lo de los últimos N días, lo más nuevo primero, hasta 500»; «crmUrl solo si la oportunidad sigue existiendo»; «crmReady false sin empresa propia». En `rls.test.ts`: «la pestaña Publicidad se lee con el rol restringido».
- [ ] **Step 2:** Ejecutar → fallan.
- [ ] **Step 3:** Implementar. Panel: selector 7/30/90 días; tabla corta por campaña; lista (fecha, tipo con icono y palabra, quién, de qué anuncio, «Ficha» que abre `OrgDrawer` o «Ver en el CRM» en otra pestaña); «Descargar CSV» en el navegador; aviso si `!crmReady`. Que quepa sin desplazarse a los lados de 1440 a 390 px (como la tabla de empresas).
- [ ] **Step 4:** Pruebas y tipos en verde.
- [ ] **Step 5:** Commit `feat(consola): pestaña «Publicidad» con las cuentas y solicitudes de cada anuncio`.

### Task 7: Comprobación de punta a punta

- [ ] **Step 1:** Copia local en modo SaaS (como la de la consola: base copiada de `crm_billing_demo`, Redis aparte, API y web en puertos libres, sin claves externas), con empresa propia elegida en el cotizador.
- [ ] **Step 2:** Navegador a 390 y 1440 px: `/empieza?utm_source=meta&utm_medium=paid&utm_campaign=prueba` → registrar una empresa → aparece en «Publicidad» con campaña «prueba»; enviar el formulario → aparece en «Publicidad» con «Ver en el CRM», y en el CRM de la empresa propia como contacto con sus UTMs y oportunidad «Reunión · …»; el mismo número otra vez → no duplica; la página no se sale de la pantalla y no da errores.
- [ ] **Step 3:** Suites completas: tipos (4 de 4), API sin base, web, `rls` (base rehecha) y `tenancy`.
- [ ] **Step 4:** Borrar la copia, su base y su Redis; notas del proyecto.
