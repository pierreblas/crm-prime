/**
 * La voz del copiloto: hablarle (dictado) y que responda hablando.
 *
 * Lo que no puede fallar: que diga en voz alta algo distinto de lo escrito,
 * que lea lo que no se lee (un mensaje para el cliente, una tabla), que la voz
 * salga gratis del cupo, y que el dictado «oiga» nombres que esa persona no ve.
 * Y que dejar la conexión de voz abierta (para que responda antes) no mezcle
 * lo que se dice ni la deje abierta para siempre.
 *
 *   npm run test:copilotvoice --workspace=apps/api
 */
import "reflect-metadata";
import { EventEmitter } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import { COPILOT_SPEECH_MAX_CHARS, DEFAULT_AGENT_PERMISSIONS, FULL_PERMISSIONS, estimateAiCost, voiceCostTokens } from "@crm/shared";
import { AdminCopilotService } from "../src/modules/ai/admin-copilot.service";
import { AdminCopilotTools } from "../src/modules/ai/admin-copilot.tools";
import { CopilotActionsService } from "../src/modules/ai/copilot-actions.service";
import { VOICE_RATE, VoiceLines, realtimeSpeech, type SpeechRequest, type SpokenAudio, type VoiceDial } from "../src/modules/ai/copilot-realtime";
import { CopilotSalesTools } from "../src/modules/ai/copilot-sales.tools";
import { sameSpeech, speechOf, wavOf } from "../src/modules/ai/copilot-speech";
import type { CopilotViewer } from "../src/modules/ai/copilot-viewer";
import { CopilotVoiceService } from "../src/modules/ai/copilot-voice.service";
import { sameSaying } from "../src/modules/ai/dictation-check";
import { MediaUnderstandingService } from "../src/modules/ai/media-understanding.service";
import { PermissionsService } from "../src/modules/permissions/permissions.service";

type Handler = (args: any) => unknown;
function db(over: Record<string, Record<string, Handler>> = {}) {
  const calls: { model: string; op: string; args: any }[] = [];
  const prisma = new Proxy(
    {},
    {
      get: (_, model: string) =>
        new Proxy(
          {},
          {
            get: (_, op: string) => async (args: any) => {
              calls.push({ model, op, args });
              const fn = over[model]?.[op];
              if (fn) return fn(args);
              if (op === "count") return 0;
              if (op === "findUnique" || op === "findFirst") return null;
              return [];
            },
          },
        ),
    },
  ) as any;
  return { prisma, calls };
}
const ADMIN: CopilotViewer = { userId: "u1", isAdmin: true, perms: FULL_PERMISSIONS, conversationWhere: null, contactWhere: null, timeZone: "America/Lima" };
const SELLER: CopilotViewer = {
  userId: "u2",
  isAdmin: false,
  perms: DEFAULT_AGENT_PERMISSIONS,
  conversationWhere: { contact: { sourceId: { in: ["s1"] } } },
  contactWhere: { sourceId: { in: ["s1"] } },
  timeZone: "America/Lima",
};
const openai = (over: Record<string, unknown> = {}) => ({ resolveFor: async () => ({ apiKey: "sk-prueba", baseUrl: null, billingMode: "MANAGED", ...over }) }) as any;
function usageSpy() {
  const events: any[] = [];
  return { usage: { record: (e: any) => events.push(e) } as any, events };
}

// ── Lo que dice en voz alta ────────────────────────────────────

test("lo que dice es la respuesta sin formato: ni asteriscos, ni enlaces, ni el mensaje para el cliente", () => {
  const reply =
    "Dejé preparados **tres cambios** para [Carlos Prueba](/?c=abc123): mover su oportunidad a **Propuesta enviada** y asignar el chat a Ana Soto. Confírmalos en la tarjeta.\n\n```mensaje\nHola Carlos, te escribo por la talla 42.\n```";
  const said = speechOf(reply);
  assert.equal(said, "Dejé preparados tres cambios para Carlos Prueba: mover su oportunidad a Propuesta enviada y asignar el chat a Ana Soto. Confírmalos en la tarjeta.");
  assert.ok(!/abc123|\*|\[|```|talla 42/.test(said));
});

test("una respuesta larga se dice en una o dos frases y avisa de que el resto está en pantalla", () => {
  const reply =
    "Tienes 14 chats esperando respuesta; el que más, hace 3 días.\n\n1. [Carlos Prueba](/?c=c1): espera hace 3 días, preguntó por la talla 42.\n2. [Ana Prueba](/?c=c2): espera hace 5 horas, pregunta por envíos a Arequipa.\n3. [Luis Prueba](/?c=c3): espera hace 40 minutos, quiere saber el precio.\n4. [María López](/?c=c4): espera hace 20 minutos.\n\nQuedan 10 fuera de la lista.";
  const said = speechOf(reply);
  assert.ok(said.startsWith("Tienes 14 chats esperando respuesta; el que más, hace 3 días."), said);
  assert.ok(said.endsWith("El resto está en pantalla."), said);
  assert.ok(said.length <= COPILOT_SPEECH_MAX_CHARS + 30, String(said.length));
  assert.ok(!/María López|Quedan 10/.test(said), "no llega a leer toda la lista");

  // Corto: se dice entero, sin la coletilla.
  assert.equal(speechOf("No tienes oportunidades paradas."), "No tienes oportunidades paradas.");
  // Una tabla no se dice.
  assert.equal(speechOf("Así va el mes:\n\n| Vendedor | Ganadas |\n| --- | --- |\n| Ana | 3 |\n\nAna va primera."), "Así va el mes: Ana va primera.");
  // En inglés, la coletilla también.
  const en = speechOf(`You have 14 chats waiting for a reply and the oldest has waited 3 days. ${"The next one is waiting for you too and it is important. ".repeat(8)}`);
  assert.ok(en.endsWith("The rest is on your screen."), en);
  assert.equal(speechOf("```mensaje\nHola\n```"), "", "si solo hay un mensaje para el cliente, no dice nada");
});

test("¿dijo lo que tenía que decir?: casi todas las palabras y todas las cifras", () => {
  const text = "Tienes 3 chats esperando. La oportunidad parada de más valor es de 1,890 soles.";
  assert.ok(sameSpeech(text, "Tienes 3 chats esperando. La oportunidad parada de más valor es de 1,890 soles."));
  assert.ok(sameSpeech(text, "tienes 3 chats esperando, la oportunidad parada de mas valor es de 1.890 soles"), "tildes, comas y el separador de miles no cuentan");
  assert.ok(!sameSpeech(text, "Tienes 3 chats esperando. La oportunidad parada de más valor es de 1,980 soles."), "una cifra cambiada no pasa");
  assert.ok(!sameSpeech(text, "Tienes tres chats esperando. La oportunidad parada de más valor es de mil ochocientos noventa soles."), "si no se puede comprobar la cifra, tampoco");
  assert.ok(!sameSpeech(text, `${text} ¿Quieres que te ayude con algo más? Estoy aquí para lo que necesites.`), "una frase de más no pasa");
  assert.ok(!sameSpeech(text, "Claro, con gusto te lo leo."), "ni una respuesta en vez de la lectura");
  assert.ok(!sameSpeech(text, ""));
});

test("la voz se descuenta del cupo por lo que costó de verdad, no token por token", () => {
  // Una frase de 10 segundos, medida con la voz real: 78 de texto, 76 de texto de salida y 209 de audio.
  const tokens = voiceCostTokens({ textIn: 78, textOut: 76, audioOut: 209 });
  assert.ok(tokens > 15_000 && tokens < 20_000, String(tokens));
  // Y el coste estimado de esos tokens coincide con la factura (medio centavo).
  const usd = estimateAiCost("gpt-realtime-2.1-mini", tokens, 0)!;
  assert.ok(Math.abs(usd - (78 * 0.6 + 76 * 2.4 + 209 * 20) / 1e6) < 1e-6, String(usd));
  // El dictado por minuto: 20 tokens por segundo a su precio dan 0,0045 USD el minuto.
  assert.ok(Math.abs(estimateAiCost("gpt-transcribe", 60 * 20, 0)! - 0.0045) < 1e-9);
});

// ── Que responda con voz ───────────────────────────────────────

const pcm = Buffer.alloc(VOICE_RATE * 2, 1); // un segundo
const spoken = (transcript: string): SpokenAudio => ({ pcm, transcript, usage: { textIn: 78, textOut: 76, audioOut: 209 } });

test("decir una respuesta: devuelve el audio, comprueba lo dicho y lo descuenta del cupo como Copiloto", async () => {
  const { usage, events } = usageSpy();
  const voice = new CopilotVoiceService(db().prisma, openai(), usage, {} as any);
  const seen: SpeechRequest[] = [];
  voice.synth = async (req) => (seen.push(req), spoken("Dejé preparado el cambio. Confírmalo en la tarjeta."));

  const out = await voice.speak("Dejé preparado el cambio. Confírmalo en la tarjeta.", "u1");

  assert.equal(out.mime, "audio/wav");
  const wav = Buffer.from(out.audio, "base64");
  assert.equal(wav.subarray(0, 4).toString(), "RIFF");
  assert.equal(wav.length, 44 + pcm.length);
  assert.equal(wav.readUInt32LE(24), VOICE_RATE);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.model, "gpt-realtime-2.1-mini");
  assert.equal(seen[0]!.keep, "u1", "por la línea de esa persona, que se queda abierta");
  assert.ok(seen[0]!.safetyId && !seen[0]!.safetyId.includes("u1"), "a OpenAI va un identificador que no es el id de la persona");
  assert.equal(events.length, 1);
  assert.equal(events[0].feature, "admin_copilot");
  assert.equal(events[0].inputTokens, voiceCostTokens({ textIn: 78, textOut: 76, audioOut: 209 }));
});

test("si la voz dice otra cosa, se repite una vez; si insiste, se rinde y los dos intentos se pagaron", async () => {
  const { usage, events } = usageSpy();
  const voice = new CopilotVoiceService(db().prisma, openai(), usage, {} as any);
  let n = 0;
  voice.synth = async () => (++n === 1 ? spoken("Claro, con gusto. Dejé preparado el cambio y también moví la oportunidad.") : spoken("Dejé preparado el cambio. Confírmalo en la tarjeta."));
  const ok = await voice.speak("Dejé preparado el cambio. Confírmalo en la tarjeta.", "u1");
  assert.ok(ok.audio);
  assert.equal(n, 2);
  assert.equal(events.length, 2);

  voice.synth = async () => spoken("Listo, ya quedó todo hecho.");
  await assert.rejects(voice.speak("Dejé preparado el cambio. Confírmalo en la tarjeta.", "u1"), /La voz no está disponible/);
  assert.equal(events.length, 4);
});

test("sin clave de OpenAI, con una API compatible o si la voz falla, responde que no hay voz y no cobra", async () => {
  for (const creds of [{ apiKey: null }, { baseUrl: "https://api.groq.com/openai/v1" }]) {
    const { usage, events } = usageSpy();
    const voice = new CopilotVoiceService(db().prisma, openai(creds), usage, {} as any);
    let called = false;
    voice.synth = async () => ((called = true), spoken("x"));
    await assert.rejects(voice.speak("Hola.", "u1"), /La voz no está disponible/);
    assert.equal(called, false);
    assert.equal(events.length, 0);
  }
  const { usage, events } = usageSpy();
  const voice = new CopilotVoiceService(db().prisma, openai(), usage, {} as any);
  voice.synth = async () => {
    throw new Error("La voz tardó demasiado");
  };
  await assert.rejects(voice.speak("Hola.", "u1"), /La voz no está disponible/);
  assert.equal(events.length, 0);
});

// ── Hablarle ───────────────────────────────────────────────────

test("el dictado lleva de pista los nombres de la cuenta, y de clientes solo los que esa persona ve", async () => {
  const { prisma, calls } = db({
    user: { findMany: () => [{ name: "Ana Soto" }, { name: null }] },
    pipelineStage: { findMany: () => [{ name: "Propuesta enviada" }, { name: "Ganado" }] },
    tag: { findMany: () => [{ name: "VIP" }, { name: "vip" }] },
    contact: { findMany: () => [{ name: "Carlos Prueba" }, { name: "+51 900 111 001" }, { name: "A" }, { name: "Línea\nrota" }] },
  });
  let got: string[] = [];
  const media = { transcribeForCopilot: async (_f: any, k: string[]) => ((got = k), { text: "Mueve a Carlos Prueba a Propuesta enviada" }) } as any;
  const voice = new CopilotVoiceService(prisma, openai(), usageSpy().usage, media);

  const out = await voice.transcribe({ buffer: Buffer.from("x"), mimeType: "audio/webm", size: 1, fileName: "a.webm" }, SELLER);

  assert.equal(out.text, "Mueve a Carlos Prueba a Propuesta enviada");
  assert.deepEqual(got, ["Ana Soto", "Propuesta enviada", "Ganado", "VIP", "Carlos Prueba", "Línea rota"], "sin repetidos, sin teléfonos, sin nombres de una letra y en una sola línea");
  const contacts = calls.find((c) => c.model === "contact" && c.op === "findMany")!;
  assert.match(JSON.stringify(contacts.args.where), /"sourceId":\{"in":\["s1"\]\}/, "los clientes, con el alcance de quien habla");

  const admin = db({ contact: { findMany: () => [] } });
  await new CopilotVoiceService(admin.prisma, openai(), usageSpy().usage, media).transcribe({ buffer: Buffer.from("x"), mimeType: "audio/webm", size: 1, fileName: "a.webm" }, ADMIN);
  assert.ok(!/sourceId/.test(JSON.stringify(admin.calls.find((c) => c.model === "contact")!.args.where)));
});

test("un audio en silencio, uno ilegible o la IA sin configurar se dicen con palabras", async () => {
  const say = (result: any) => new CopilotVoiceService(db().prisma, openai(), usageSpy().usage, { transcribeForCopilot: async () => result } as any);
  const file = { buffer: Buffer.from("x"), mimeType: "audio/webm", size: 1, fileName: "a.webm" };
  await assert.rejects(say({ error: "silent" }).transcribe(file, ADMIN), /No se oyó nada/);
  await assert.rejects(say({ error: "rejected" }).transcribe(file, ADMIN), /No pudimos leer ese audio/);
  await assert.rejects(say({ error: "no_ai" }).transcribe(file, ADMIN), /hace falta la IA de Driony o una clave de OpenAI/);
  const broken = new CopilotVoiceService(db().prisma, openai(), usageSpy().usage, { transcribeForCopilot: async () => { throw new Error("red"); } } as any);
  await assert.rejects(broken.transcribe(file, ADMIN), /Inténtalo de nuevo o escríbelo/);
});

const HEARD = { buffer: Buffer.from("audio"), mimeType: "audio/webm;codecs=opus", size: 5, fileName: "a.webm" };
/** OpenAI de mentira para el dictado: contesta una cosa al audio tal cual y otra al que lleva los nombres de la cuenta. */
function dictation(plain: string | number, named: string | number | Error = plain) {
  const real = globalThis.fetch;
  const sent: { url: string; form: FormData }[] = [];
  globalThis.fetch = (async (u: any, init: any) => {
    const form = init.body as FormData;
    sent.push({ url: String(u), form });
    const answer = form.getAll("keywords[]").length ? named : plain;
    if (answer instanceof Error) throw answer;
    if (typeof answer === "number") return new Response("fallo", { status: answer });
    return new Response(JSON.stringify({ text: answer, languages: answer.trim() ? [{ code: "es" }] : [], usage: { type: "duration", seconds: 5 } }), { status: 200 });
  }) as any;
  return { sent, restore: () => void (globalThis.fetch = real) };
}

test("pasar a texto usa el modelo que no se retira, sin pista, y cuenta como Copiloto las dos pasadas", async () => {
  const { usage, events } = usageSpy();
  const media = new MediaUnderstandingService(db().prisma, openai(), usage, {} as any, { emit: () => true } as any);
  const ai = dictation(" Mueve a Carlos prueba ", " Mueve a Carlos Prueba ");
  try {
    const out = await media.transcribeForCopilot(HEARD, ["Carlos Prueba", "Propuesta\nenviada"]);
    assert.deepEqual(out, { text: "Mueve a Carlos Prueba" }, "los nombres de la cuenta corrigen cómo se escribe lo que se dijo");
  } finally {
    ai.restore();
  }
  assert.equal(ai.sent.length, 2, "una vez tal cual y otra con los nombres, a la vez");
  const named = ai.sent.filter((r) => r.form.getAll("keywords[]").length);
  assert.equal(named.length, 1);
  assert.deepEqual(named[0].form.getAll("keywords[]"), ["Carlos Prueba", "Propuesta enviada"]);
  for (const r of ai.sent) {
    assert.match(r.url, /\/audio\/transcriptions$/);
    assert.equal(r.form.get("model"), "gpt-transcribe");
    assert.equal(r.form.get("prompt"), null, "sin pista: con una, el modelo arma pedidos que nadie dijo");
  }
  assert.equal(events.length, 2, "las dos pasadas se pagan, las dos se cuentan");
  for (const e of events) {
    assert.equal(e.feature, "admin_copilot");
    assert.equal(e.model, "gpt-transcribe");
    assert.equal(e.inputTokens, 100, "5 segundos a 20 tokens por segundo");
  }
});

test("los nombres de la cuenta no ponen palabras en boca de nadie", async () => {
  const KEYS = ["Paula Dueña", "Carlos Prueba", "Carlos Medina", "Propuesta enviada", "Ganado"];
  const hear = async (plain: string | number, named: string | number | Error, keys = KEYS) => {
    const media = new MediaUnderstandingService(db().prisma, openai(), usageSpy().usage, {} as any, { emit: () => true } as any);
    const ai = dictation(plain, named);
    try {
      return { out: await media.transcribeForCopilot(HEARD, keys), calls: ai.sent.length };
    } finally {
      ai.restore();
    }
  };
  // Lo que pasó con un audio de fondo de verdad (23-12-2026): sin nombres no se oía nada;
  // con nombres volvía «Paula Dueña.» o un pedido entero armado con ellos.
  assert.deepEqual((await hear("", "Paula Dueña.")).out, { error: "silent" });
  assert.deepEqual((await hear("", "Paula, mueve la oportunidad de Carlos Prueba a la etapa Propuesta enviada.")).out, { error: "silent" });
  // Se oyó otra cosa: vale lo que se oyó.
  assert.deepEqual((await hear("Leño que está muy bien.", "Paula Dueña.")).out, { text: "Leño que está muy bien." });
  assert.deepEqual((await hear("Leño que está muy bien.", "Paula, mueve esta oportunidad a Propuesta enviada.")).out, { text: "Leño que está muy bien." });
  // Dijo «Carlos» y hay dos: el apellido no lo pone el dictado, lo pregunta el Copiloto.
  assert.deepEqual((await hear("Mueve a Carlos a ganado.", "Mueve a Carlos Prueba a Ganado.")).out, { text: "Mueve a Carlos a ganado." });
  // Lo que sí hacen los nombres: escribir bien lo que se dijo.
  assert.deepEqual((await hear("Mueve a Carlos ha ganado.", "Mueve a Carlos a Ganado.")).out, { text: "Mueve a Carlos a Ganado." });
  assert.deepEqual((await hear("Pásale el chat a Yon Mamani.", "Pásale el chat a Jhon Mamani.")).out, { text: "Pásale el chat a Jhon Mamani." });
  // Si la pasada con nombres falla o vuelve vacía, queda la otra.
  assert.deepEqual((await hear("¿Qué tengo parado?", 500)).out, { text: "¿Qué tengo parado?" });
  assert.deepEqual((await hear("¿Qué tengo parado?", new Error("red"))).out, { text: "¿Qué tengo parado?" });
  assert.deepEqual((await hear("¿Qué tengo parado?", "")).out, { text: "¿Qué tengo parado?" });
  // Sin nombres que pasar, una sola pasada.
  assert.deepEqual(await hear("Hola.", "no se pide", []), { out: { text: "Hola." }, calls: 1 });
  // Un audio que el proveedor rechaza sigue saliendo como rechazado, diga lo que diga la otra pasada.
  assert.deepEqual((await hear(400, "Paula Dueña.")).out, { error: "rejected" });
});

test("con una API compatible, que no acepta nombres, el dictado se pide una sola vez y sin pista", async () => {
  const media = new MediaUnderstandingService(db().prisma, openai({ baseUrl: "https://api.groq.com/openai/v1" }), usageSpy().usage, {} as any, { emit: () => true } as any);
  const ai = dictation("Mueve a Carlos Prueba.");
  try {
    assert.deepEqual(await media.transcribeForCopilot(HEARD, ["Carlos Prueba"]), { text: "Mueve a Carlos Prueba." });
  } finally {
    ai.restore();
  }
  assert.equal(ai.sent.length, 1);
  assert.equal(ai.sent[0].form.get("model"), "whisper-1");
  assert.equal(ai.sent[0].form.get("prompt"), null);
  assert.deepEqual(ai.sent[0].form.getAll("keywords[]"), []);
});

test("dos dictados dicen lo mismo si uno solo escribe mejor las palabras del otro", () => {
  const same: [string, string][] = [
    ["Mueve a Carlos ha ganado.", "Mueve a Carlos a Ganado."],
    ["mueve a jessenia quispe a propuesta enviada", "Mueve a Yessenia Quispe a Propuesta enviada."],
    ["Pásale el chat a Yon Mamani", "Pásale el chat a Jhon Mamani."],
    ["ponle la etiqueta bip", "Ponle la etiqueta VIP."],
    ["propuesta en viada", "Propuesta enviada"],
    ["Carlos.", "Carlos"],
    ["Sí", "sí."],
  ];
  for (const [plain, named] of same) assert.ok(sameSaying(plain, named), `${plain} = ${named}`);
  const different: [string, string][] = [
    ["", "Paula Dueña."],
    ["Mueve a Carlos a ganado.", ""],
    ["Leño que está muy bien.", "Paula Dueña."],
    ["Leño que está muy bien.", "Paula, mueve la oportunidad de Carlos Prueba a la etapa Propuesta enviada y ponle la etiqueta Nuevo."],
    ["Carlos.", "Carlos Prueba."],
    ["Mueve a Carlos a ganado.", "Mueve a Carlos Prueba a Ganado."],
    ["Mueve la oportunidad de Carlos a la etapa Ganado y ponle la etiqueta VIP.", "Mueve la oportunidad de Carlos Medina a la etapa Ganado y ponle la etiqueta VIP."],
    ["Ponle la etiqueta.", "Ponle la etiqueta VIP."],
    ["Mueve a Carlos Prueba a Propuesta enviada y asígnaselo a Ana Soto.", "Carlos Prueba."],
  ];
  for (const [plain, named] of different) assert.ok(!sameSaying(plain, named), `${plain} ≠ ${named}`);
});

// ── En la conversación ─────────────────────────────────────────

test("si preguntó hablando, la respuesta trae lo que hay que decir; si escribió, no", async () => {
  const prisma = db({ user: { findUnique: () => ({ name: "Pierre", email: "p@acme.test", role: "ADMIN", permissions: null, sources: [] }) } }).prisma;
  const settings = { status: async () => ({ ready: true, provider: "openai", model: "gpt-test", source: "own", saas: true, included: null }) } as any;
  const tenant = { orgId: () => "org-1" } as any;
  const llm = {
    name: "fake",
    generate: async () => ({ content: [{ type: "text", text: "No tienes **oportunidades paradas**. En el equipo hay [una](/pipeline)." }], model: "gpt-test", usage: { inputTokens: 0, outputTokens: 0 } }),
  } as any;
  const tools = new AdminCopilotTools(prisma, settings, tenant, new CopilotSalesTools(prisma, { search: async () => [] } as any));
  const actions = new CopilotActionsService(prisma, tenant, {} as any, {} as any, {} as any, { emit: () => true } as any);
  const svc = new AdminCopilotService(prisma, settings, tenant, tools, actions, {} as any, new PermissionsService(prisma), llm);

  const typed = await svc.ask({ messages: [{ role: "user", content: "¿Qué tengo parado?" }] }, "u1");
  assert.equal(typed.speech, undefined);
  const said = await svc.ask({ messages: [{ role: "user", content: "¿Qué tengo parado?" }], spoken: true }, "u1");
  assert.equal(said.speech, "No tienes oportunidades paradas. En el equipo hay una.");
  assert.equal(said.reply, typed.reply, "lo escrito no cambia");
});

test("el WAV que sale es el que un navegador sabe reproducir", () => {
  const w = wavOf(Buffer.alloc(480), 24_000);
  assert.equal(w.length, 524);
  assert.equal(w.subarray(8, 12).toString(), "WAVE");
  assert.equal(w.readUInt16LE(22), 1, "mono");
  assert.equal(w.readUInt16LE(34), 16, "16 bits");
  assert.equal(w.readUInt32LE(40), 480);
});

// ── La línea de voz que se queda abierta ───────────────────────

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type FakeSocket = { key: string; created: any[]; closed: boolean; overlap: boolean; silent: boolean };

/**
 * Un OpenAI de mentira: cada conexión tarda `openMs` en abrir y `sayMs` en leer
 * lo que se le pide; el «audio» que devuelve son las letras del texto.
 */
function fakeOpenAI(opts: { openMs?: number; sayMs?: number; hangUpOn?: (socket: number) => boolean; mute?: boolean } = {}) {
  const sockets: FakeSocket[] = [];
  const dial: VoiceDial = (req) => {
    const ee = new EventEmitter();
    const sock: FakeSocket = { key: req.apiKey, created: [], closed: false, overlap: false, silent: false };
    const n = sockets.push(sock);
    let busy = false;
    const emit = (ev: object) => !sock.closed && ee.emit("message", JSON.stringify(ev));
    const close = () => {
      if (sock.closed) return;
      sock.closed = true;
      setTimeout(() => ee.emit("close"), 0);
    };
    setTimeout(() => emit({ type: "session.created" }), opts.openMs ?? 10);
    return {
      on: (ev: string, cb: (...a: any[]) => void) => ee.on(ev, cb),
      send: (data: string) => {
        const msg = JSON.parse(data);
        if (msg.type !== "response.create") return;
        sock.created.push(msg.response);
        if (busy) sock.overlap = true;
        busy = true;
        if (opts.hangUpOn?.(n)) return close();
        if (opts.mute) return;
        const text = String(msg.response.instructions).split("\n\n").slice(1).join("\n\n");
        setTimeout(() => {
          emit({ type: "response.output_audio.delta", delta: Buffer.from(text).toString("base64") });
          emit({ type: "response.output_audio_transcript.done", transcript: text });
          busy = false;
          emit({ type: "response.done", response: { status: "completed", usage: { input_tokens: 70, output_tokens: 120, output_token_details: { audio_tokens: 80 } } } });
        }, opts.sayMs ?? 5);
      },
      close,
    };
  };
  return { dial, sockets };
}
const ask = (text: string, over: Partial<SpeechRequest> = {}): SpeechRequest => ({ apiKey: "sk-prueba", model: "gpt-realtime-2.1-mini", voice: "marin", text, timeoutMs: 2000, keep: "u1", ...over });

test("la línea de voz se queda abierta: dos respuestas de la misma persona conectan una sola vez y no arrastran contexto", async () => {
  const { dial, sockets } = fakeOpenAI();
  const lines = new VoiceLines(dial);
  const a = await lines.say(ask("Tienes 3 chats esperando."));
  const b = await lines.say(ask("La más alta es de 1,890 soles."));
  assert.equal(sockets.length, 1, "una sola conexión");
  assert.equal(a.pcm.toString(), "Tienes 3 chats esperando.");
  assert.equal(b.pcm.toString(), "La más alta es de 1,890 soles.", "el audio de la segunda es solo el suyo");
  assert.equal(b.transcript, "La más alta es de 1,890 soles.");
  assert.deepEqual(b.usage, { textIn: 70, textOut: 40, audioOut: 80 });
  for (const r of sockets[0]!.created) {
    assert.equal(r.conversation, "none", "cada lectura va suelta");
    assert.deepEqual(r.input, []);
  }
  assert.equal(lines.size, 1);
  lines.closeAll();
  assert.equal(lines.size, 0);
  assert.equal(sockets[0]!.closed, true);
});

test("dos partes pedidas a la vez se dicen de una en una, en orden, y cada una vuelve con su audio", async () => {
  const { dial, sockets } = fakeOpenAI({ sayMs: 20 });
  const lines = new VoiceLines(dial);
  const [first, rest] = await Promise.all([lines.say(ask("Primera frase.")), lines.say(ask("Y el resto de la respuesta."))]);
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0]!.overlap, false, "nunca dos lecturas a la vez en la misma sesión");
  assert.deepEqual(sockets[0]!.created.map((r) => String(r.instructions).split("\n\n").pop()), ["Primera frase.", "Y el resto de la respuesta."]);
  assert.equal(first.pcm.toString(), "Primera frase.");
  assert.equal(rest.pcm.toString(), "Y el resto de la respuesta.");
  lines.closeAll();
});

test("abierta por adelantado, cuando llega qué decir ya no espera a conectar", async () => {
  const { dial, sockets } = fakeOpenAI({ openMs: 150, sayMs: 5 });
  const lines = new VoiceLines(dial);
  lines.warm(ask(""));
  assert.equal(sockets.length, 1, "conecta sin tener aún qué decir");
  assert.equal(sockets[0]!.created.length, 0, "y sin pedirle que diga nada");
  await wait(200);
  const t = performance.now();
  await lines.say(ask("Hola."));
  assert.ok(performance.now() - t < 100, `tardó ${Math.round(performance.now() - t)} ms`);
  assert.equal(sockets.length, 1);

  // Si se le pide antes de que termine de abrir, espera a esa misma conexión: no abre otra.
  const slow = fakeOpenAI({ openMs: 80 });
  const other = new VoiceLines(slow.dial);
  other.warm(ask(""));
  assert.equal((await other.say(ask("Hola."))).pcm.toString(), "Hola.");
  assert.equal(slow.sockets.length, 1);
  lines.closeAll();
  other.closeAll();
});

test("si la línea se cae a media respuesta, se conecta de nuevo y se dice igual", async () => {
  const { dial, sockets } = fakeOpenAI({ hangUpOn: (n) => n === 1 });
  const lines = new VoiceLines(dial);
  const out = await lines.say(ask("Tienes 3 chats esperando."));
  assert.equal(out.pcm.toString(), "Tienes 3 chats esperando.");
  assert.equal(sockets.length, 2, "la caída y la conexión nueva");
  assert.equal(sockets[1]!.closed, true, "la de repuesto conecta y cierra");
  assert.equal(lines.size, 0, "la caída ya no se guarda");
  // La siguiente abre una línea nueva y esa sí se queda.
  await lines.say(ask("Otra."));
  assert.equal(sockets.length, 3);
  assert.equal(lines.size, 1);
  lines.closeAll();
});

test("si la voz no contesta, se rinde al plazo y no vuelve a intentarlo otro tanto", async () => {
  const { dial, sockets } = fakeOpenAI({ mute: true });
  const lines = new VoiceLines(dial);
  const t = performance.now();
  await assert.rejects(lines.say(ask("Hola.", { timeoutMs: 60 })), /La voz tardó demasiado/);
  assert.ok(performance.now() - t < 500);
  assert.equal(sockets.length, 1, "sin segunda conexión");
  assert.equal(sockets[0]!.closed, true);
  assert.equal(lines.size, 0);
});

test("la línea se cierra sola si no se usa, es de cada persona y no sirve para otra clave", async () => {
  const idle = fakeOpenAI();
  const brief = new VoiceLines(idle.dial, 40);
  await brief.say(ask("Hola."));
  assert.equal(brief.size, 1);
  await wait(120);
  assert.equal(brief.size, 0, "sin usarse, fuera");
  assert.equal(idle.sockets[0]!.closed, true);

  const { dial, sockets } = fakeOpenAI();
  const lines = new VoiceLines(dial);
  await lines.say(ask("Hola.", { keep: "u1" }));
  await lines.say(ask("Hola.", { keep: "u2" }));
  assert.equal(sockets.length, 2, "una por persona");
  await lines.say(ask("Hola.", { keep: "u1", apiKey: "sk-otra" }));
  assert.equal(sockets.length, 3, "con otra clave, otra conexión");
  assert.equal(sockets[0]!.closed, true, "y la de la clave anterior se cierra");
  assert.equal(sockets[2]!.key, "sk-otra");
  assert.equal(lines.size, 2);

  // Sin `keep`: conecta, dice y cierra, como antes.
  const once = fakeOpenAI();
  const out = await realtimeSpeech(ask("Suelta.", { keep: undefined }), once.dial);
  assert.equal(out.pcm.toString(), "Suelta.");
  await wait(5);
  assert.equal(once.sockets[0]!.closed, true);
  assert.equal((await lines.say(ask("Sin línea.", { keep: undefined }))).pcm.toString(), "Sin línea.");
  assert.equal(lines.size, 2, "no se guarda");
  lines.closeAll();
});

test("al pasar a texto algo que se va a responder hablando, la voz se va conectando; si no, no", async () => {
  const media = { transcribeForCopilot: async () => ({ text: "¿Qué tengo parado?" }) } as any;
  const file = { buffer: Buffer.from("x"), mimeType: "audio/webm", size: 1, fileName: "a.webm" };
  const make = (creds: Record<string, unknown> = {}) => {
    const voice = new CopilotVoiceService(db().prisma, openai(creds), usageSpy().usage, media);
    const opened: SpeechRequest[] = [];
    voice.prepare = (req) => void opened.push(req);
    return { voice, opened };
  };
  const loud = make();
  await loud.voice.transcribe(file, ADMIN, { aloud: true });
  await wait(5);
  assert.equal(loud.opened.length, 1);
  assert.equal(loud.opened[0]!.keep, "u1", "la línea de quien habla");
  assert.equal(loud.opened[0]!.text, "", "aún sin nada que decir");

  const quiet = make();
  await quiet.voice.transcribe(file, ADMIN);
  await wait(5);
  assert.equal(quiet.opened.length, 0, "con la voz apagada no se conecta nada");

  for (const creds of [{ apiKey: null }, { baseUrl: "https://api.groq.com/openai/v1" }]) {
    const none = make(creds);
    assert.equal((await none.voice.transcribe(file, ADMIN, { aloud: true })).text, "¿Qué tengo parado?");
    await wait(5);
    assert.equal(none.opened.length, 0, "sin la voz de OpenAI no hay línea que abrir");
  }
});
