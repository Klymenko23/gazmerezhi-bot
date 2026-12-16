import { createClient } from "jsr:@supabase/supabase-js@2";

const BOT_TOKEN = Deno.env.get("BOT_TOKEN")!;
const WEBHOOK_SECRET = Deno.env.get("WEBHOOK_SECRET")!;
const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY")!;
const GEMINI_MODEL = Deno.env.get("GEMINI_MODEL") ?? "gemini-3.5-flash-lite";
const FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3-flash", "gemini-flash-latest", "gemini-flash-lite-latest"];
const CHAT_ID = Number(Deno.env.get("CHAT_ID") ?? 0);
const THREAD_ID = Number(Deno.env.get("THREAD_ID") ?? 0) || undefined;
const SUMMARY_TIME = Deno.env.get("SUMMARY_TIME") ?? "16:40";
const QUIET_MINUTES = Number(Deno.env.get("QUIET_MINUTES") ?? 10);
const MAX_UPDATES = Number(Deno.env.get("MAX_UPDATES") ?? 15);
const TZ = "Europe/Kyiv";

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

type Report = { author: string; text: string; sent_at: string };
type SummaryRow = {
  chat_id: number;
  day: string;
  message_id: number | null;
  dirty: boolean;
  last_report_at: string | null;
  updates: number;
};

function kyiv(d = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  const hour = p.hour === "24" ? "00" : p.hour;
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${hour}:${p.minute}` };
}

async function tg(method: string, body: Record<string, unknown>) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!json.ok) console.error(method, json.description);
  return json;
}

async function getRow(day: string): Promise<SummaryRow | null> {
  const { data } = await db
    .from("summaries")
    .select("*")
    .eq("chat_id", CHAT_ID)
    .eq("day", day)
    .maybeSingle();
  return data as SummaryRow | null;
}

async function summarize(day: string, reports: Report[]): Promise<string | null> {
  const [y, m, d] = day.split("-");
  const list = reports
    .map((r) => `[${kyiv(new Date(r.sent_at)).time}] ${r.author}:\n${r.text}`)
    .join("\n\n");

  const prompt = `Ти ведеш облік робіт у робочій групі служби ВБГО газових мереж.
Нижче повідомлення слюсарів за ${d}.${m}.${y}. Кожен пише по-своєму, без шаблону.

Скорочення у звітах: ТО технічне обслуговування, ПГ газова плита, ОК опалювальний котел, ГК газовий котел, ЦОК заявки з центру обслуговування клієнтів, "пуск ПГ" і "пуск ОК" це пуск газу на прилад.
Хто виконав: бери прізвище з тексту звіту (часто воно в першому рядку). Ім'я акаунта бери тільки якщо в тексті прізвища немає. Якщо працювала бригада з кількох людей, пиши всі прізвища.

Склади загальний звіт за день:
- перший рядок: Загальний звіт за ${d}.${m}.${y}
- далі блок Заявки: кількість. Під ним кожна заявка окремим пунктом «• адреса: що зроблено (прізвище)»
- далі блок ТО фіз. осіб: кількість. Під ним по пункту на кожного слюсаря або бригаду «• прізвище: кількість», а якщо ТО було за конкретними адресами, вкажи адреси
- далі блок Укладання договорів, якщо такі є
- далі інші роботи, якщо є: пуск стояків, припинення, опломбування, переноси тощо, теж з адресами і прізвищами
- в кінці блок Разом за день: підсумуй по всіх слюсарях однакові види робіт (ТО, Відновлення, Пуск ПГ, Пуск ОК, Припинення, Пуск стояків тощо), кожен вид з нового рядка «• вид: число». Рахуй уважно, перевір суму двічі
- блоки, яких у звітах немає, не пиши
- між блоками порожній рядок
- повідомлення, що не є звітом (питання, привітання, жарти), пропусти
- нічого не вигадуй і не додавай від себе, тільки те що написано
- без markdown і без зірочок, звичайний текст

Повідомлення:

${list}`;

  const models = [GEMINI_MODEL, ...FALLBACK_MODELS.filter((x) => x !== GEMINI_MODEL)];
  for (const model of models) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.2 },
          }),
        },
      );
      if (res.ok) {
        const json = await res.json();
        const text = (json.candidates?.[0]?.content?.parts ?? [])
          .map((p: { text?: string }) => p.text ?? "")
          .join("")
          .trim();
        if (text) return text;
        lastError = `${model}: порожня відповідь`;
        break;
      }
      const body = await res.text();
      console.error("gemini", model, res.status, body);
      lastError = `Gemini ${res.status}: ${body.slice(0, 300)}`;
      // перевантаження: чекаємо і пробуємо ще; інша помилка: наступна модель
      if (res.status === 503 || res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
        continue;
      }
      break;
    }
  }
  return null;
}

let lastError = "";

async function refresh(day: string): Promise<boolean> {
  lastError = "";
  const started = new Date();
  const row = await getRow(day);
  if (row && row.updates >= MAX_UPDATES) { lastError = "ліміт оновлень за день"; return false; }

  const { data: reports, error: rErr } = await db
    .from("reports")
    .select("author,text,sent_at")
    .eq("chat_id", CHAT_ID)
    .eq("day", day)
    .order("sent_at");
  if (rErr) { lastError = "база: " + rErr.message; return false; }
  if (!reports?.length) { lastError = `за ${day} звітів у базі немає`; return false; }

  const summary = await summarize(day, reports as Report[]);
  if (!summary) { lastError ||= "Gemini повернув порожню відповідь"; return false; }

  const sent = await tg("sendMessage", {
    chat_id: CHAT_ID,
    text: summary.slice(0, 4000),
    message_thread_id: THREAD_ID,
    disable_notification: true,
  });
  if (!sent.ok) { lastError = "Telegram: " + sent.description; return false; }

  if (row?.message_id) {
    await tg("deleteMessage", { chat_id: CHAT_ID, message_id: row.message_id });
  }

  if (!row) {
    await db.from("summaries").insert({
      chat_id: CHAT_ID,
      day,
      message_id: sent.result.message_id,
      dirty: false,
      updates: 0,
    });
    return true;
  }

  await db
    .from("summaries")
    .update({ message_id: sent.result.message_id, updates: row.updates + 1 })
    .eq("chat_id", CHAT_ID)
    .eq("day", day);

  // звіти, що прийшли поки робився підсумок, лишають його брудним
  await db
    .from("summaries")
    .update({ dirty: false })
    .eq("chat_id", CHAT_ID)
    .eq("day", day)
    .or(`last_report_at.is.null,last_report_at.lt.${started.toISOString()}`);
  return true;
}

async function tick() {
  const { day, time } = kyiv();
  const row = await getRow(day);

  if (!row) {
    if (time >= SUMMARY_TIME) await refresh(day);
    return;
  }
  if (!row.dirty || !row.last_report_at) return;
  if (Date.now() - Date.parse(row.last_report_at) < QUIET_MINUTES * 60_000) return;
  await refresh(day);
}

async function isGroupAdmin(userId: number) {
  const res = await tg("getChatMember", { chat_id: CHAT_ID, user_id: userId });
  return res.ok && ["creator", "administrator"].includes(res.result.status);
}

// Пересилання старих звітів боту в особисті: адмін групи пересилає, бот записує
// deno-lint-ignore no-explicit-any
async function onPrivate(msg: any, text: string | undefined) {
  if (!msg.from || !CHAT_ID || !(await isGroupAdmin(msg.from.id))) return;

  if (text?.startsWith("/pidsumok")) {
    const ok = await refresh(kyiv().day);
    await tg("sendMessage", { chat_id: msg.chat.id, text: ok ? "Підсумок оновлено" : "Не вийшло: " + lastError });
    return;
  }

  const origin = msg.forward_origin;
  if (!origin || !text?.trim()) {
    if (text?.startsWith("/start")) {
      await tg("sendMessage", {
        chat_id: msg.chat.id,
        text: "Пересилай сюди звіти з групи, яких я не бачив. Я їх додам у звіт за той день. Потім /pidsumok",
      });
    }
    return;
  }

  const u = origin.sender_user ?? origin.sender_chat;
  const author =
    [u?.first_name, u?.last_name].filter(Boolean).join(" ") ||
    u?.title || origin.sender_user_name || "Без імені";
  const sentAt = new Date((origin.date ?? msg.date) * 1000);
  const day = kyiv(sentAt).day;

  await db.from("reports").upsert({
    chat_id: CHAT_ID,
    message_id: -((origin.date ?? msg.date) * 1000 + ((u?.id ?? 0) % 1000)),
    user_id: origin.sender_user?.id ?? null,
    author,
    text,
    sent_at: sentAt.toISOString(),
    day,
  });

  await db.from("summaries")
    .update({ dirty: true, last_report_at: new Date().toISOString() })
    .eq("chat_id", CHAT_ID).eq("day", day);

  await tg("setMessageReaction", {
    chat_id: msg.chat.id,
    message_id: msg.message_id,
    reaction: [{ type: "emoji", emoji: "👍" }],
  });
}

// deno-lint-ignore no-explicit-any
async function onUpdate(update: any) {
  const msg = update.message ?? update.edited_message;
  if (!msg) return;
  const text: string | undefined = msg.text ?? msg.caption;

  if (text?.startsWith("/chatid")) {
    const thread = msg.is_topic_message ? msg.message_thread_id : undefined;
    await tg("sendMessage", {
      chat_id: msg.chat.id,
      message_thread_id: thread,
      text: `CHAT_ID: ${msg.chat.id}` + (thread ? `\nTHREAD_ID: ${thread}` : ""),
    });
    return;
  }

  if (msg.chat.type === "private") {
    await onPrivate(msg, text);
    return;
  }

  if (msg.chat.id !== CHAT_ID || msg.from?.is_bot) return;

  if (text?.startsWith("/pidsumok")) {
    await tg("deleteMessage", { chat_id: CHAT_ID, message_id: msg.message_id });
    const ok = await refresh(kyiv().day);
    if (!ok) {
      await tg("sendMessage", {
        chat_id: CHAT_ID,
        message_thread_id: THREAD_ID,
        disable_notification: true,
        text: "Петрович: не вийшло зробити підсумок. " + lastError,
      });
    }
    return;
  }

  if (!text?.trim() || text.startsWith("/")) return;
  if (THREAD_ID && msg.message_thread_id !== THREAD_ID) return;

  const sentAt = new Date(msg.date * 1000);
  const day = kyiv(sentAt).day;
  const author =
    [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ") ||
    msg.from?.username ||
    "Без імені";

  await db.from("reports").upsert({
    chat_id: CHAT_ID,
    message_id: msg.message_id,
    user_id: msg.from?.id ?? null,
    author,
    text,
    sent_at: sentAt.toISOString(),
    day,
  });

  await db
    .from("summaries")
    .update({ dirty: true, last_report_at: new Date().toISOString() })
    .eq("chat_id", CHAT_ID)
    .eq("day", day);
}

Deno.serve(async (req) => {
  const url = new URL(req.url);

  if (url.searchParams.has("tick")) {
    if (req.headers.get("x-tick-secret") !== WEBHOOK_SECRET) {
      return new Response("forbidden", { status: 401 });
    }
    try {
      await tick();
    } catch (e) {
      console.error(e);
    }
    return new Response("ok");
  }

  if (req.headers.get("x-telegram-bot-api-secret-token") !== WEBHOOK_SECRET) {
    return new Response("forbidden", { status: 401 });
  }
  try {
    await onUpdate(await req.json());
  } catch (e) {
    console.error(e);
  }
  return new Response("ok");
});
