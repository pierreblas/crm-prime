/**
 * De qué anuncio llega cada visita a la web pública: se guarda en una cookie
 * propia (30 días) y la leen el alta y el formulario de la landing.
 *
 *   npm run test:adtouch --workspace=apps/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AdAttribution } from "@crm/shared";
import { capturesOn, nextAdTouch, readAdCookie, writeAdCookie } from "../src/lib/ad-touch";

const NOW = new Date("2026-12-09T15:00:00Z");
const OWN = "driony.com";
const url = (q: string, path = "/empieza") => new URL(`https://driony.com${path}${q}`);

test("con utm_* guarda los cinco, fbclid, la página y la web de la que venía", () => {
  const t = nextAdTouch(
    url("?utm_source=meta&utm_medium=paid&utm_campaign=lanzamiento&utm_content=video1&utm_term=crm&fbclid=abc"),
    "https://l.instagram.com/",
    null,
    NOW,
    OWN,
  );
  assert.deepEqual(
    { ...t, firstSeenAt: t?.firstSeenAt },
    {
      utmSource: "meta",
      utmMedium: "paid",
      utmCampaign: "lanzamiento",
      utmContent: "video1",
      utmTerm: "crm",
      fbclid: "abc",
      landingPath: "/empieza",
      referrer: "https://l.instagram.com/",
      firstSeenAt: NOW.toISOString(),
      eventId: null,
    },
  );
});

test("otro anuncio después reemplaza al primero (gana el último)", () => {
  const first = nextAdTouch(url("?utm_source=meta&utm_campaign=a"), null, null, NOW, OWN)!;
  const second = nextAdTouch(url("?utm_source=meta&utm_campaign=b"), null, first, NOW, OWN);
  assert.equal(second?.utmCampaign, "b");
});

test("sin anuncio y sin cookie, guarda la web externa de la que venía", () => {
  const t = nextAdTouch(url("", "/precios"), "https://www.google.com/", null, NOW, OWN);
  assert.equal(t?.referrer, "https://www.google.com/");
  assert.equal(t?.landingPath, "/precios");
  assert.equal(t?.utmSource, null);
});

test("sin anuncio, con cookie, no la toca; sin anuncio ni referrer, tampoco", () => {
  const current = nextAdTouch(url("?utm_source=meta"), null, null, NOW, OWN)!;
  assert.equal(nextAdTouch(url(""), "https://www.google.com/", current, NOW, OWN), null);
  assert.equal(nextAdTouch(url(""), null, null, NOW, OWN), null);
});

test("venir de la propia driony.com o de una empresa suya no cuenta como referrer", () => {
  assert.equal(nextAdTouch(url(""), "https://driony.com/blog/x", null, NOW, OWN), null);
  assert.equal(nextAdTouch(url(""), "https://acme.driony.com/inbox", null, NOW, OWN), null);
});

test("solo se captura en el dominio raíz, nunca en una empresa ni en la consola", () => {
  assert.equal(capturesOn("driony.com", "driony.com"), true);
  assert.equal(capturesOn("www.driony.com", "driony.com"), true);
  assert.equal(capturesOn("acme.driony.com", "driony.com"), false);
  assert.equal(capturesOn("admin.driony.com", "driony.com"), false);
  assert.equal(capturesOn("localhost:3016", "localhost:3016"), true);
  // Una sola empresa (sin subdominios): la web entera es la pública.
  assert.equal(capturesOn("crm.miempresa.com", ""), true);
});

test("un UTM larguísimo o con HTML se guarda recortado, como texto", () => {
  const t = nextAdTouch(url(`?utm_campaign=${encodeURIComponent("<script>" + "x".repeat(300))}`), null, null, NOW, OWN);
  assert.equal(t?.utmCampaign?.length, 200);
  assert.ok(t?.utmCampaign?.startsWith("<script>"));
});

test("la cookie va y vuelve igual; rota o vacía, no hay anuncio", () => {
  const t = nextAdTouch(url("?utm_source=meta&utm_campaign=c"), null, null, NOW, OWN)!;
  assert.deepEqual(readAdCookie(writeAdCookie(t)), t);
  assert.equal(readAdCookie(undefined), null);
  assert.equal(readAdCookie("no-es-json"), null);
  assert.equal(readAdCookie(encodeURIComponent(JSON.stringify({ utmSource: 5 }))), null);
  const roundTrip: AdAttribution | null = readAdCookie(writeAdCookie({ ...t, referrer: "https://x.test/?a=1&b=2" }));
  assert.equal(roundTrip?.referrer, "https://x.test/?a=1&b=2");
});

test("las constantes del middleware son las mismas que las compartidas", async () => {
  const shared = await import("@crm/shared");
  const local = await import("../src/lib/ad-touch");
  assert.equal(local.AD_COOKIE, shared.AD_COOKIE);
  assert.equal(local.AD_COOKIE_DAYS, shared.AD_COOKIE_DAYS);
});
