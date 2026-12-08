import { createClient } from "npm:@supabase/supabase-js@2.101.1";
import { generate } from "./llm.ts";

// Spoken alert for messages clients send on WhatsApp Business, read aloud by Tasker in the car.
// Called by the database trigger whatsapp_mensagens_aviso_voz (pg_net, with the cron token) when a received
// message is ready: text at once; audio, photo or PDF once read, or once it finally failed. The webhook and
// the transcription function are not touched. It waits a few seconds so that a burst of messages
// from one client becomes a single alert, asks Claude (Haiku) for one short sentence and stores it in
// whatsapp_avisos_voz. While the phone is connected to the car, Tasker calls the database function
// aviso_voz_buscar every few seconds and reads the new alerts aloud. Alerts are only written while the
// phone is polling (whatsapp_aviso_voz_config.ultimo_poll_em is recent), i.e. while Maicon is driving,
// so the AI costs nothing the rest of the time. Only contacts linked to a CRM client are announced;
// messages Maicon sends are never announced.

const url = Deno.env.get("SUPABASE_URL") || "";
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const db = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

/** Time a burst of messages has to come together before the alert is written. */
const GROUP_WAIT_MS = 20_000;
/** Older messages are no longer news while driving (e.g. an audio that took retries to transcribe). */
const WINDOW_MS = 15 * 60_000;
/** The phone counts as in the car while its last poll is this recent (Tasker polls every 30 s). */
const DRIVING_MS = 3 * 60_000;
/** Delivered or expired alerts are kept a few days for checking, then deleted. */
const KEEP_DAYS = 7;
/** Earlier messages of the same conversation that help read the new ones ("pode mandar", "quanto?"). */
const CONTEXT_MESSAGES = 6;
const CONTEXT_HOURS = 12;
const TYPES = ["pedido", "preco", "urgente", "duvida", "outro"] as const;
type Kind = typeof TYPES[number];
const COLS = "id,contato_map_id,cliente_id,direcao,tipo_mensagem,mensagem,transcricao_audio,audio_status,midia_legenda,recebida_em,voz_aviso_em";

type Row = {
  id: string; contato_map_id: string | null; cliente_id: string | null; direcao: string; tipo_mensagem: string;
  mensagem: string | null; transcricao_audio: string | null; audio_status: string | null; midia_legenda: string | null;
  recebida_em: string; voz_aviso_em: string | null;
};
type Outcome = { id: string; result: string; detail?: string; fala?: string };

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const time = (r: Row) => Date.parse(r.recebida_em);
/** Text is ready at once; audio, photo and PDF once read, or once they finally failed. */
const isReady = (r: Row) => r.tipo_mensagem === "texto" || Boolean(r.transcricao_audio) || r.audio_status === "erro";
/** Total order of messages: time, then id, so two messages with the same timestamp never wait for each other. */
const isNewer = (a: Row, b: Row) => time(a) > time(b) || (time(a) === time(b) && a.id > b.id);

const SYSTEM = `Você escreve avisos falados para Maicon, representante comercial de rações Adimax (marcas Magnus, Fórmula Natural e Origens), que está dirigindo. O aviso é lido em voz alta pelo celular, então precisa ser curto e soar natural.

Você recebe o nome do cliente, as mensagens novas que ele mandou pelo WhatsApp (texto, áudio já transcrito, foto ou PDF já descritos) e, como contexto, as últimas mensagens da conversa.

Responda só com um objeto JSON: {"tipo": "...", "fala": "..."}

tipo:
- "pedido": o cliente pede mercadoria ou altera um pedido.
- "preco": pede preço, tabela, condição, prazo ou desconto.
- "urgente": reclamação, problema na entrega, produto faltando ou avariado, cobrança, cliente irritado.
- "duvida": outra pergunta que espera resposta.
- "outro": cumprimento, confirmação, agradecimento ou conversa.

fala: português do Brasil, no máximo 30 palavras, sem emojis, sem markdown, sempre começando pelo nome do cliente dito de forma natural (sem LTDA, ME, EIRELI; pode encurtar um nome longo):
- pedido: "<cliente> mandou um pedido: <produtos e quantidades>." Se a lista for longa, diga os 3 primeiros itens e quantos itens são no total.
- preco: "<cliente> pediu preço de <produto>."
- urgente: "Atenção, <cliente>: <resumo>."
- duvida: "<cliente> pergunta <resumo>."
- outro: "<cliente>: <resumo bem curto>." Exemplo: "Agro Silva respondeu ok."
Escreva como se fala: 15kg vira 15 quilos, cx vira caixas, un vira unidades, R$ 90 vira 90 reais. Se uma foto ou PDF não tiver relação com venda, diga só que o cliente mandou uma foto ou um PDF. Não invente produto, quantidade ou preço que não estejam nas mensagens.`;

function describe(r: Row): string {
  const legenda = String(r.midia_legenda || "").trim();
  const lida = String(r.transcricao_audio || "").trim();
  if (r.tipo_mensagem === "audio") return lida ? `Áudio: ${lida}` : "Áudio (não foi possível transcrever).";
  if (r.tipo_mensagem === "imagem" || r.tipo_mensagem === "documento") {
    const nome = r.tipo_mensagem === "imagem" ? "Foto" : "PDF";
    return [`${nome}${legenda ? ` com a legenda "${legenda}"` : ""}${lida ? "" : " (não foi possível ler)"}.`, lida].filter(Boolean).join(" ");
  }
  return String(r.mensagem || "").trim();
}

/** Name as it should be heard: without company suffixes and without shouting. */
function spokenName(raw: string): string {
  const name = String(raw || "").replace(/\b(?:ltda|me|epp|eireli|s\/?a|mei)\b\.?/gi, "").replace(/\s+/g, " ").trim();
  if (!name) return "Cliente";
  return name === name.toUpperCase()
    ? name.toLowerCase().replace(/(^|\s)(\p{L})/gu, (_, space, letter) => space + letter.toUpperCase())
    : name;
}

/** Last resort when the AI does not answer: read short messages as they are. */
function fallbackSpeech(name: string, rows: Row[]): string {
  const text = rows.map(describe).join(". ").replace(/\s+/g, " ").trim();
  if (text && text.length <= 160) return `${name}: ${text}`;
  return rows.length === 1 ? `${name} mandou uma mensagem.` : `${name} mandou ${rows.length} mensagens.`;
}

function cleanSpeech(text: string): string {
  return String(text || "").replace(/[*_#`>]/g, "").replace(/\p{Extended_Pictographic}/gu, "").replace(/\s+/g, " ").trim().slice(0, 400);
}

async function writeAlert(name: string, rows: Row[], context: Row[]): Promise<{ tipo: Kind; fala: string; model: string }> {
  const prompt = [
    `Cliente: ${name}`,
    context.length ? `Contexto (mensagens anteriores, da mais antiga para a mais nova):\n${context.map(r => `${r.direcao === "enviada" ? "Maicon" : "Cliente"}: ${describe(r)}`).join("\n")}` : "",
    `Mensagens novas do cliente:\n${rows.map(r => `- ${describe(r)}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");
  try {
    const result = await generate({ system: SYSTEM, prompt, maxTokens: 400, temperature: 0.2, json: true, task: "voz" });
    const parsed = JSON.parse(result.text);
    const fala = cleanSpeech(parsed?.fala);
    const tipo = (TYPES as readonly string[]).includes(parsed?.tipo) ? parsed.tipo as Kind : "outro";
    if (fala) return { tipo, fala, model: result.model };
  } catch (error) {
    console.warn("voice alert AI failed", error instanceof Error ? error.message : String(error));
  }
  return { tipo: "outro", fala: fallbackSpeech(name, rows), model: "sem_ia" };
}

/** Alerts are on and the phone is polling right now (connected to the car). */
async function driving(): Promise<boolean> {
  const { data, error } = await db.from("whatsapp_aviso_voz_config").select("ativo,ultimo_poll_em").eq("id", true).maybeSingle();
  if (error) { console.warn("voice alert config lookup failed", error.message); return false; }
  const lastPoll = Date.parse(String(data?.ultimo_poll_em || ""));
  return Boolean(data?.ativo) && Number.isFinite(lastPoll) && Date.now() - lastPoll < DRIVING_MS;
}

/** Queues the alert for the phone; old rows are cleared on the way. */
async function store(cliente: string, fala: string, tipo: Kind) {
  const { error } = await db.from("whatsapp_avisos_voz").insert({ cliente, fala, tipo });
  if (error) throw error;
  const { error: cleanError } = await db.from("whatsapp_avisos_voz").delete()
    .lt("criado_em", new Date(Date.now() - KEEP_DAYS * 86400_000).toISOString());
  if (cleanError) console.warn("voice alert cleanup failed", cleanError.message);
}

/** The message is from a client linked in the CRM and is still news. */
async function eligible(message: Row | null): Promise<string | null> {
  if (!message) return "not_found";
  if (message.direcao !== "recebida") return "not_received";
  if (!message.cliente_id || !message.contato_map_id) return "not_client";
  if (message.voz_aviso_em) return "already_announced";
  if (Date.now() - time(message) > WINDOW_MS) return "stale";
  if (!isReady(message)) return "not_ready";
  return null;
}

async function announce(messageId: string): Promise<Outcome> {
  const load = async () => {
    const { data, error } = await db.from("whatsapp_mensagens").select(COLS).eq("id", messageId).maybeSingle();
    if (error) throw error;
    return data as Row | null;
  };
  const skip = await eligible(await load());
  if (skip) return { id: messageId, result: skip };
  if (!(await driving())) return { id: messageId, result: "not_driving" };
  await sleep(GROUP_WAIT_MS);
  const message = await load();
  const skipAfterWait = await eligible(message);
  if (skipAfterWait || !message) return { id: messageId, result: skipAfterWait || "not_found" };

  const { data: contact, error: contactError } = await db.from("whatsapp_contatos_map")
    .select("status,cliente_id,oculto,ignorado_em").eq("id", message.contato_map_id).maybeSingle();
  if (contactError) throw contactError;
  if (!contact || contact.status !== "vinculado" || !contact.cliente_id || contact.oculto || contact.ignorado_em)
    return { id: messageId, result: "not_client" };

  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const { data: pending, error: pendingError } = await db.from("whatsapp_mensagens").select(COLS)
    .eq("contato_map_id", message.contato_map_id).eq("direcao", "recebida").is("voz_aviso_em", null)
    .gte("recebida_em", since).order("recebida_em", { ascending: true }).limit(30);
  if (pendingError) throw pendingError;
  const ready = ((pending || []) as Row[]).filter(isReady);
  // A newer ready message has its own call, which announces the whole burst. A newer message that is
  // still being transcribed does not hold this alert back: it gets its own alert when it is ready.
  if (ready.some(r => isNewer(r, message))) return { id: messageId, result: "deferred" };

  const { data: claimed, error: claimError } = await db.from("whatsapp_mensagens")
    .update({ voz_aviso_em: new Date().toISOString() })
    .in("id", ready.map(r => r.id)).is("voz_aviso_em", null).select(COLS);
  if (claimError) throw claimError;
  const rows = ((claimed || []) as Row[]).sort((a, b) => time(a) - time(b) || a.id.localeCompare(b.id));
  if (!rows.length) return { id: messageId, result: "already_announced" };

  const { data: client } = await db.from("clientes").select("cliente").eq("id", contact.cliente_id).maybeSingle();
  const name = spokenName(String(client?.cliente || ""));
  const { data: previous } = await db.from("whatsapp_mensagens").select(COLS)
    .eq("contato_map_id", message.contato_map_id).lt("recebida_em", rows[0].recebida_em)
    .gte("recebida_em", new Date(Date.now() - CONTEXT_HOURS * 3600_000).toISOString())
    .order("recebida_em", { ascending: false }).limit(CONTEXT_MESSAGES);
  const context = ((previous || []) as Row[]).reverse();

  const { tipo, fala, model } = await writeAlert(name, rows, context);
  await store(name, fala, tipo);
  console.info("voice alert sent", messageId, rows.length, tipo, model);
  return { id: messageId, result: "sent", detail: `${rows.length} mensagem(ns), ${tipo}` };
}

async function cronAuthorized(token: string): Promise<boolean> {
  if (!token) return false;
  const { data } = await db.from("whatsapp_audio_cron").select("token").eq("id", true).maybeSingle();
  return Boolean(data?.token) && data!.token === token;
}

Deno.serve(async req => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const body = await req.json().catch(() => ({}));
  try {
    if (body?.selftest === true) {
      // Writes a sample alert with the AI, without touching real messages. With "store": false it is only
      // returned (to check the prompt); otherwise it is queued and the phone reads it on its next poll.
      if (!(bearer && (bearer === service || await cronAuthorized(bearer)))) return json({ error: "unauthorized" }, 401);
      const sample: Row = {
        id: "teste", contato_map_id: null, cliente_id: null, direcao: "recebida", tipo_mensagem: "texto",
        mensagem: "Bom dia Maicon! Me manda 10 Magnus Adulto 15kg e 5 Origens filhote 10,1kg. Quanto tá o Fórmula Natural Life mini 7kg?",
        transcricao_audio: null, audio_status: null, midia_legenda: null, recebida_em: new Date().toISOString(), voz_aviso_em: null,
      };
      const { tipo, fala, model } = await writeAlert("Pet Shop Teste", [sample], []);
      if (body?.store !== false) await store("Teste do CRM", fala, tipo);
      return json({ ok: true, tipo, fala, model });
    }
    if (!(bearer && (bearer === service || await cronAuthorized(bearer)))) return json({ error: "unauthorized" }, 401);
    const messageId = String(body?.message_id || "");
    if (!UUID.test(messageId)) return json({ error: "invalid_id" }, 400);
    // Answer at once; the wait for the rest of the burst runs in the background.
    const work = announce(messageId)
      .then(outcome => { if (outcome.result !== "sent") console.info("voice alert", outcome.result, messageId, outcome.detail || ""); })
      .catch(error => console.error("voice alert failed", messageId, error instanceof Error ? error.message : JSON.stringify(error)));
    const runtime = (globalThis as any).EdgeRuntime;
    if (runtime?.waitUntil) runtime.waitUntil(work); else await work;
    return json({ ok: true, accepted: messageId }, 202);
  } catch (error) {
    console.error("whatsapp-aviso-voz:", error instanceof Error ? error.message : JSON.stringify(error));
    return json({ error: "internal_error" }, 500);
  }
});
