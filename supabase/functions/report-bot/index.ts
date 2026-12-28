import { createClient } from "jsr:@supabase/supabase-js@2";

const BOT_TOKEN = Deno.env.get("BOT_TOKEN")!;
const WEBHOOK_SECRET = Deno.env.get("WEBHOOK_SECRET")!;
const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY")!;
const GEMINI_MODEL = Deno.env.get("GEMINI_MODEL") ?? "gemini-3.5-flash-lite";
const FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-flash-lite-latest", "gemini-3.5-flash", "gemini-flash-latest"];
const CHAT_ID = Number(Deno.env.get("CHAT_ID") ?? 0);
const THREAD_ID = Number(Deno.env.get("THREAD_ID") ?? 0) || undefined;
const STATS_PIN = Deno.env.get("STATS_PIN") ?? "5791";
const DVK_THREAD_ID = Number(Deno.env.get("DVK_THREAD_ID") ?? 23);
const SUMMARY_TIME = Deno.env.get("SUMMARY_TIME") ?? "16:30";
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

type Parsed = {
  authors?: { report: number; who: string }[];
  zayavky?: { report?: number; address: string; work: string; who: string; noTO?: boolean }[];
  to?: { report?: number; who: string; count: number; places?: string }[];
  dogovory?: { who: string; count: number; details?: string }[];
  du?: { who: string; done?: number; signed?: number; note?: string }[];
  other?: { type: string; address?: string; who: string; count?: number }[];
  counts?: { who: string; type: string; count: number }[];
};

const ORDER = ["ТО", "Акти ДВК", "ДУ опрацьовано", "ДУ підписано", "Показники", "Недопуски", "Не було вдома", "Відновлення", "Пуск ПГ", "Пуск ОК", "Припинення", "Пуск стояка", "Опломбування", "Укладання договорів"];

const esc = (t: unknown) =>
  String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").trim();

function render(day: string, p: Parsed, dvk = 0): string {
  const [y, m, d] = day.split("-");
  const out: string[] = [`📋 <b>Загальний звіт за ${d}.${m}.${y}</b>`];

  const norm = (a: string) => a.toLowerCase().replace(/[^a-zа-яіїєґ0-9]/g, "");
  const otherAddr = new Set((p.other ?? []).filter((o) => /стояк/i.test(o.type)).map((o) => norm(o.address ?? "")));
  const abbr = (t: string) => t.replace(/(^|[^а-яіїєґa-z])(пг|ок|то|гк|цок)(?=[^а-яіїєґa-z]|$)/gi, (_m, a, b) => a + b.toUpperCase());
  const z = (p.zayavky ?? [])
    .filter((a) => !(otherAddr.has(norm(a.address)) && /^\s*пуск стояка\s*$/i.test(a.work)))
    .map((a) => ({ ...a, work: abbr(a.work) }));
  if (z.length) {
    out.push("", `🛠 <b>Заявки: ${z.length}</b>`);
    const byWho = new Map<string, typeof z>();
    for (const a of z) byWho.set(a.who, [...(byWho.get(a.who) ?? []), a]);
    for (const [who, items] of byWho) {
      out.push(`👷 <i>${esc(who)}</i>`);
      for (const a of items) out.push(`   • ${esc(a.address)}: ${esc(a.work)}`);
    }
  }

  // ТО по людях: планове плюс ТО в заявках, щоб у кожного була повна цифра
  const to = (p.to ?? []).filter((t) => Number(t.count) > 0);
  const toKey = (w: string) => people(w).sort().join(",") || String(w ?? "").trim();
  const toRows = new Map<string, { who: string; plan: number; inZ: number; places?: string }>();
  for (const t of to) {
    const k = toKey(t.who), r = toRows.get(k) ?? { who: t.who, plan: 0, inZ: 0 };
    r.plan += Number(t.count); if (t.places) r.places = t.places; toRows.set(k, r);
  }
  for (const z of p.zayavky ?? []) {
    if (!doneTO(z)) continue;
    const k = toKey(z.who), r = toRows.get(k) ?? { who: z.who, plan: 0, inZ: 0 };
    r.inZ += 1; toRows.set(k, r);
  }
  if (toRows.size) {
    const rows = [...toRows.values()];
    const plan = rows.reduce((s, r) => s + r.plan, 0), inZ = rows.reduce((s, r) => s + r.inZ, 0);
    out.push("", `🔥 <b>ТО: ${plan + inZ}</b> <i>(фіз. осіб ${plan}, у заявках ${inZ})</i>`);
    for (const r of rows) {
      const note = r.plan && r.inZ ? ` <i>(${r.plan} + ${r.inZ} у заявках)</i>` : r.inZ ? " <i>(у заявках)</i>" : "";
      out.push(`   • ${esc(r.who)}: <b>${r.plan + r.inZ}</b>${note}${r.places ? ` <i>(${esc(r.places)})</i>` : ""}`);
    }
  }

  const dg = (p.dogovory ?? []).filter((t) => Number(t.count) > 0);
  if (dg.length) {
    const sum = dg.reduce((s, t) => s + Number(t.count), 0);
    out.push("", `📝 <b>Укладання договорів: ${sum}</b>`);
    for (const t of dg) out.push(`   • ${esc(t.who)}: <b>${Number(t.count)}</b>${t.details ? ` <i>(${esc(t.details)})</i>` : ""}`);
  }

  const du = (p.du ?? []).filter((t) => Number(t.done) > 0 || Number(t.signed) > 0);
  if (du.length) {
    const done = du.reduce((s, t) => s + (Number(t.done) || 0), 0);
    const signed = du.reduce((s, t) => s + (Number(t.signed) || 0), 0);
    const head = [done ? `опрацьовано ${done}` : "", signed ? `підписано ${signed}` : ""].filter(Boolean).join(", ");
    out.push("", `📑 <b>Додаткові угоди: ${head}</b>`);
    for (const t of du) {
      const parts = [Number(t.done) ? `опрацьовано <b>${Number(t.done)}</b>` : "", Number(t.signed) ? `підписано <b>${Number(t.signed)}</b>` : ""].filter(Boolean).join(", ");
      out.push(`   • ${esc(t.who)}: ${parts}${t.note ? ` <i>(${esc(t.note)})</i>` : ""}`);
    }
  }

  const other = p.other ?? [];
  if (other.length) {
    out.push("", `🔩 <b>Інші роботи</b>`);
    for (const o of other) {
      const n = Number(o.count) > 1 ? `: <b>${Number(o.count)}</b>` : "";
      out.push(`   • ${esc(o.type)}${o.address ? `, ${esc(o.address)}` : ""}${n} <i>(${esc(o.who)})</i>`);
    }
  }

  const totals = new Map<string, number>();
  for (const c of p.counts ?? []) {
    const n = Number(c.count);
    if (!c.type || !Number.isFinite(n) || n <= 0) continue;
    totals.set(c.type, (totals.get(c.type) ?? 0) + n);
  }
  totals.delete("Акти ДВК");
  // ТО рахуємо самі: планове ТО з розділу плюс кожна заявка, де зроблено ТО
  {
    const planned = (p.to ?? []).reduce((s, t) => s + (Number(t.count) || 0), 0);
    const inZ = (p.zayavky ?? []).filter(doneTO).length;
    if (planned + inZ > 0) totals.set("ТО", planned + inZ); else totals.delete("ТО");
  }
  // розділи і "Разом" мають сходитись: ці підсумки рахуємо з розділів
  totals.delete("Укладання договорів");
  if (dg.length) totals.set("Укладання договорів", dg.reduce((s, t) => s + Number(t.count), 0));
  for (const k of [...totals.keys()]) if (/(^|\s)ду(\s|$)|додатк/i.test(k)) totals.delete(k);
  const duDone = du.reduce((s, t) => s + (Number(t.done) || 0), 0), duSigned = du.reduce((s, t) => s + (Number(t.signed) || 0), 0);
  if (duDone) totals.set("ДУ опрацьовано", duDone);
  if (duSigned) totals.set("ДУ підписано", duSigned);
  if (dvk > 0) totals.set("Акти ДВК", dvk);
  if (totals.size) {
    const keys = [...totals.keys()].sort((a, b) => {
      const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    out.push("", "━━━━━━━━━━━━━━", `📊 <b>Разом за день</b>`);
    for (const k of keys) out.push(`${esc(k)}: <b>${totals.get(k)}</b>`);
  }

  out.push("", `<i>Оновлено о ${kyiv().time}</i>`);
  return out.join("\n");
}

// планове ТО, яке слюсар підписав явно: "ТО фіз осіб - 11", "ТО приладів - 2", "Технічне обслуговування 4".
// null, якщо таких рядків немає або числа в них різні
function plannedTO(text: string): number | null {
  const found = new Set<number>();
  for (const raw of String(text ?? "").split("\n")) {
    const l = raw.toLowerCase().replace(/i/g, "і").replace(/o/g, "о").replace(/t/g, "т").trim();
    const m = l.match(/^[^а-яіїєґ\d]*(?:(?:виконано|п[іi]дсумок)[\s:]+)?(?:т\.?\s?о\.?[\s(]*(?:фіз[а-яіїєґ.\s]*|прилад[а-яіїєґ]*)|(?:технічн|техн?\.)[а-яіїєґ]*\s*обсл[а-яіїєґ.]*(?:\s*(?:фіз[а-яіїєґ.\s]*|прилад[а-яіїєґ]*))?)[\s):.\-–—=]*(\d{1,3})\s*(?:шт[а-яіїєґ]*)?[\s.]*$/);
    if (m) found.add(Number(m[1]));
  }
  return found.size === 1 ? [...found][0] : null;
}

// власний підсумок слюсаря: рядок "ТО - 4" без уточнення
function declaredTO(text: string): number | null {
  const found = new Set<number>();
  for (const raw of String(text ?? "").split("\n")) {
    const l = raw.toLowerCase().replace(/o/g, "о").replace(/t/g, "т").trim();
    const m = l.match(/^[^а-яіїєґ\d]*(?:підсумок[\s:]+)?то[\s:.\-–—=]*(\d{1,3})\s*(?:шт[а-яіїєґ]*)?[\s.]*$/);
    if (m) found.add(Number(m[1]));
  }
  return found.size === 1 ? [...found][0] : null;
}

// числа ТО не довіряємо моделі: де в тексті є явний рядок, беремо число з нього
function fixTO(p: Parsed, reports: Report[]) {
  p.to = (p.to ?? []).filter((t) => Number(t.count) > 0);
  reports.forEach((r, i) => {
    const n = i + 1;
    const mine = p.to!.filter((t) => Number(t.report) === n);
    const z = (p.zayavky ?? []).filter((x) => Number(x.report) === n);
    const plan = plannedTO(r.text);
    // заявок з ТО не може бути більше, ніж слюсар сам написав у підсумку
    const total = declaredTO(r.text), withTO = z.filter((x) => hasTO(x.work));
    let missing = 0;
    if (total !== null && withTO.length && withTO.length !== total) {
      const limit = plan === null || total < plan ? total : total - plan;
      const extra = withTO.length - limit;
      if (extra > 0) {
        withTO.sort((a, b) => Number(/перенос/i.test(b.work)) - Number(/перенос/i.test(a.work)));
        withTO.slice(0, extra).forEach((x) => { x.noTO = true; });
      } else if (extra < 0 && !/догов[оі]р/i.test(r.text)) {
        missing = -extra; // у підсумку більше, ніж видно із заявок: віримо підсумку
      }
    }
    if (plan === null) {
      // "ТО - 2" без уточнення і рівно 2 заявки з ТО: це підсумок по заявках, а не ще 2 планових
      const inZ = z.filter(doneTO).length;
      if (inZ && mine.length === 1 && Number(mine[0].count) === inZ) p.to = p.to!.filter((t) => t !== mine[0]);
      else if (missing && mine.length <= 1) {
        const who = mine[0]?.who || z[0].who;
        p.to = p.to!.filter((t) => t !== mine[0]);
        p.to.push({ report: n, who, count: missing });
      }
      return;
    }
    // кілька бригад в одному повідомленні лишаємо як є
    if (new Set(mine.map((t) => people(t.who).sort().join(","))).size > 1) return;
    const who = mine[0]?.who || p.authors?.find((a) => Number(a.report) === n)?.who || z[0]?.who || surname(r.author);
    const places = mine.map((t) => t.places).filter((x) => x && !/^\s*ТО|прилад|фіз/i.test(x)).join(", ");
    p.to = p.to!.filter((t) => !mine.includes(t));
    if (plan + missing > 0 && who) p.to.push({ report: n, who, count: plan + missing, ...(places ? { places } : {}) });
  });
  p.to.sort((a, b) => (Number(a.report) || 0) - (Number(b.report) || 0));

  // статистика в застосунку рахує ТО з counts, тому тримаємо ті самі числа
  p.counts = (p.counts ?? []).filter((c) => c.type !== "ТО");
  for (const t of p.to) p.counts.push({ who: t.who, type: "ТО", count: Number(t.count) });
  for (const x of p.zayavky ?? []) if (doneTO(x)) p.counts.push({ who: x.who, type: "ТО", count: 1 });
}

async function summarize(day: string, reports: Report[]): Promise<string | null> {
  const [y, m, d] = day.split("-");
  const list = reports
    .map((r, i) => `ЗВІТ №${i + 1} [${kyiv(new Date(r.sent_at)).time}] акаунт: ${r.author}\n${r.text}`)
    .join("\n\n---\n\n");

  const prompt = `Ти розбираєш звіти слюсарів служби ВБГО газових мереж за ${d}.${m}.${y}. Кожен пише по-своєму.

Скорочення: ТО (То, то) технічне обслуговування, пишуть і повністю "технічне обслуговування" або "тех. обслуговування", ДВК димовентиляційні канали (акти ДВК), ПГ газова плита, ОК опалювальний котел, ГК газовий котел, ЦОК центр обслуговування клієнтів. "ПГ" або "пуск ПГ" у заявці означає пуск ПГ, "ОК" або "пуск ОК" означає пуск ОК, "пуск газу" окремо не рахуй.

Хто виконав (who): коротко, тільки прізвище або прізвища з тексту звіту, через кому. Ім'я акаунта бери тільки якщо в тексті прізвища немає, і тоді теж тільки прізвище.

Поверни JSON (report це номер звіту, з якого взято запис):
{
  "authors": [{"report": номер, "who": "прізвище або прізвища з цього звіту"}],
  "zayavky": [{"report": номер, "address": "адреса", "work": "що зроблено коротко", "who": "прізвище"}],
  "to": [{"report": номер, "who": "прізвище або бригада", "count": число, "places": "села або адреси, якщо вказані"}],
  "dogovory": [{"who": "прізвище", "count": число, "details": "якщо є"}],
  "du": [{"who": "прізвище", "done": число, "signed": число, "note": "якщо є"}],
  "other": [{"type": "вид роботи", "address": "адреса", "who": "прізвище", "count": число}],
  "counts": [{"who": "прізвище", "type": "вид", "count": число}]
}

Правила:
- zayavky: кожна заявка (зазвичай пронумерована адреса з роботами) окремо. Пуск стояка це не заявка, він іде в other
- to: лише планове ТО фіз. осіб, яке слюсар вказав окремим рядком, як би він його не назвав: "ТО фіз осіб 7", "ТО фіз. осіб", "То фіз осію", "ТО приладів - 2", "ТО 3 шт", "То 3", "Технічне обслуговування 4" (і з помилками теж). ТО всередині заявок сюди НЕ додавай
- якщо в кінці звіту слюсар пише загальний підсумок (наприклад "ТО - 4"), це все ТО разом із заявками. Тоді в to йде тільки окремий рядок планового ТО, а не підсумок. Приклад: дві заявки "ПГ+ТО" і "пуск ПГ+ТО", окремо "ТО приладів - 2", у кінці "ТО - 4". Тоді to: count 2, а counts ТО: 4 (2 у заявках + 2 планових), а не 6
- du: робота по ДУ, тобто додаткові угоди. Це окремий вид, не укладання договорів. "Опрацьовано N" біля договорів або ДУ теж іде сюди як done, а не в dogovory. "Опрацьовано N" у звіті про ДУ це done, "підписано N" або "підписана ДУ N" це signed. Якщо написано "на всіх" або за кількох людей, став того, хто написав, а в note "на всіх". Відповідь на повідомлення Петровича теж звіт, якщо в ній є числа
- dogovory: тільки коли прямо написано укладання договорів або укладено договорів. Робота по ДУ сюди НЕ йде
- other: пуск стояків, припинення, опломбування, переноси, відключення та інше, що не заявка і не планове ТО
- counts: для кожного слюсаря або бригади кількість кожного виду роботи за день. Види пиши саме так: ТО, Акти ДВК, Показники, Недопуски, Не було вдома, Відновлення, Пуск ПГ, Пуск ОК, Припинення, Пуск стояка, Опломбування, Укладання договорів, а інші своїми словами. ДУ в counts не пиши, вона рахується окремо. ТО тут це все ТО людини разом: і планове, і в заявках. Якщо слюсар сам написав підсумок (Разом, Підсумок, В підсумку), бери числа з його підсумку
- рядок "ТО фіз осіб - N" завжди йде в to, навіть якщо він стоїть у підсумку після слова "Підсумок"
- work: перепиши роботи з цієї заявки так, як у тексті. Не додавай ТО, якщо в самій заявці його немає. "ТО перенос" так і пиши разом
- повідомлення, що не є звітом, пропусти
- нічого не вигадуй

Звіти:

${list}`;

  // модель інколи віддає зламаний JSON: пробуємо ще раз, спершу прибравши зайві коми
  let parsed: Parsed | null = null;
  const stop = Date.now() + 90_000;
  for (let attempt = 0; attempt < 4 && !parsed && Date.now() < stop; attempt++) {
    const raw = await callGemini(prompt, attempt ? 0.2 * attempt : 0);
    if (!raw) return null;
    try {
      const clean = raw.trim().replace(/^```(json)?|```$/g, "").trim();
      const obj = JSON.parse(clean.replace(/,(\s*[}\]])/g, "$1"));
      if (obj && typeof obj === "object" && !Array.isArray(obj)) parsed = obj as Parsed;
      else lastError = "Gemini повернув не той формат";
    } catch (e) {
      lastError = "не вдалося розібрати відповідь Gemini: " + String(e).slice(0, 150);
    }
  }
  if (!parsed) return null;
  try {
    for (const list of [parsed.authors, parsed.zayavky, parsed.to, parsed.dogovory, parsed.du, parsed.other, parsed.counts]) {
      for (const x of (list ?? []) as { who?: string }[]) if (x.who) x.who = realName(x.who);
    }
    fixTO(parsed, reports);
    const { error } = await db.from("day_stats").upsert({
      chat_id: CHAT_ID,
      day,
      parsed,
      reports: reports.length,
      updated_at: new Date().toISOString(),
    });
    if (error) console.error("day_stats", error.message);
    const { count } = await db.from("dvk").select("message_id", { count: "exact", head: true })
      .eq("chat_id", CHAT_ID).eq("day", day);
    return render(day, parsed, count ?? 0);
  } catch (e) {
    lastError = "не вдалося розібрати відповідь Gemini: " + String(e).slice(0, 150);
    return null;
  }
}

async function callGemini(prompt: string, temperature = 0): Promise<string | null> {
  const until = Date.now() + 100_000; // функція живе обмежений час
  const models = [GEMINI_MODEL, ...FALLBACK_MODELS.filter((x) => x !== GEMINI_MODEL)];
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (Date.now() > until) return null;
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          signal: AbortSignal.timeout(30_000),
          headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { temperature, responseMimeType: "application/json" },
          }),
        },
      ).catch((e: unknown) => { lastError = `${model}: ${String(e).slice(0, 80)}`; return null; });
      if (!res) break; // зависла: наступна модель
      if (res.ok) {
        const json = await res.json();
        const text = (json.candidates?.[0]?.content?.parts ?? [])
          .filter((p: { thought?: boolean }) => !p.thought)
          .map((p: { text?: string }) => p.text ?? "")
          .join("")
          .trim();
        if (text) return text;
        lastError = `${model}: порожня відповідь`;
        break;
      }
      const body = await res.text();
      console.error("gemini", model, res.status, body);
      lastError = res.status === 503 || res.status === 429
        ? "Сервер Google зараз перевантажений, спробуй ще раз за кілька хвилин."
        : `Gemini ${res.status}: ${body.slice(0, 300)}`;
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

async function refresh(day: string, edit = false): Promise<boolean> {
  lastError = "";
  const started = new Date();
  const row = await getRow(day);
  if (!edit && row && row.updates >= MAX_UPDATES) { lastError = "ліміт оновлень за день"; return false; }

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

  if (edit && row?.message_id) {
    const ed = await tg("editMessageText", {
      chat_id: CHAT_ID,
      message_id: row.message_id,
      text: summary.slice(0, 4000),
      parse_mode: "HTML",
    });
    if (ed.ok || String(ed.description).includes("not modified")) {
      await db.from("summaries").update({ dirty: false, updates: row.updates + 1 })
        .eq("chat_id", CHAT_ID).eq("day", day);
      return true;
    }
  }

  const sent = await tg("sendMessage", {
    chat_id: CHAT_ID,
    text: summary.slice(0, 4000),
    parse_mode: "HTML",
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

const REMIND_TIME = Deno.env.get("REMIND_TIME") ?? "16:10";

function weekday(d = new Date()) {
  return new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" }).format(d);
}

// нагадування о 16:20 по будніх: хто вже здав, а кого ще чекаємо
// для кого звіт на планерку: до 04.01.2027 замість Маргошки Ромчик
const reportFor = (day: string) => day < "2027-01-04" ? "Ромчика" : "Маргошки";

async function remind(day: string) {
  const since = new Date(Date.now() - 14 * 86400_000).toISOString().slice(0, 10);
  const { data: stats } = await db.from("day_stats").select("parsed").eq("chat_id", CHAT_ID).gte("day", since).lt("day", day);
  const expected = new Set<string>();
  for (const r of (stats ?? []) as { parsed: Parsed }[]) {
    for (const c of r.parsed.counts ?? []) people(c.who).forEach((n) => expected.add(n));
    for (const z of r.parsed.zayavky ?? []) people(z.who).forEach((n) => expected.add(n));
    for (const t of r.parsed.to ?? []) people(t.who).forEach((n) => expected.add(n));
  }
  const { data: today } = await db.from("reports").select("author,text").eq("chat_id", CHAT_ID).eq("day", day);
  const { data: withIds } = await db.from("reports").select("user_id,author,text").eq("chat_id", CHAT_ID)
    .not("user_id", "is", null).gte("day", since).order("sent_at", { ascending: false }).limit(500);
  const low = (x: string) => x.toLowerCase();
  const done: string[] = [], wait: string[] = [];
  for (const n of [...expected].sort((a, b) => a.localeCompare(b, "uk"))) {
    const hit = (today ?? []).some((r) => low(r.text + " " + r.author).includes(low(n)));
    (hit ? done : wait).push(n);
  }
  const tag = (n: string) => {
    const r = (withIds ?? []).find((x) => low(x.text.split("\n").slice(0, 3).join(" ") + " " + x.author).includes(low(n)));
    return r ? `<a href="tg://user?id=${r.user_id}">${esc(n)}</a>` : esc(n);
  };
  const lines = [`⏰ <b>О ${times().summary} Петрович формує звіт для ${reportFor(day)} на планерку.</b>`];
  if (done.length) lines.push(`✅ Вже здали: ${done.map(esc).join(", ")}`);
  if (wait.length) lines.push(`❌ Ще чекаю: ${wait.map(tag).join(", ")}`);
  if (!done.length && !wait.length) lines.push("Скидайте, що зробили за день");
  lines.push(wait.length ? "Не тягніть, хлопці 📋" : "Всі на місці, красунчики 💪");
  const sent = await tg("sendMessage", {
    chat_id: CHAT_ID, message_thread_id: THREAD_ID, text: lines.join("\n"), parse_mode: "HTML",
  });
  return sent.ok;
}

// у п'ятницю працюємо до 16:00, тому все на годину раніше
function shiftHour(t: string, h: number) {
  const [hh, mm] = t.split(":").map(Number);
  return `${String(hh + h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}
function times() {
  const fri = weekday() === "Fri";
  return { remind: fri ? shiftHour(REMIND_TIME, -1) : REMIND_TIME, summary: fri ? shiftHour(SUMMARY_TIME, -1) : SUMMARY_TIME };
}

// у вихідні та ці дні Петрович сам нічого не пише, працює тільки команда /pidsumok
const DAYS_OFF = ["2027-01-01"];
const isDayOff = (day: string) => DAYS_OFF.includes(day) || [0, 6].includes(new Date(day + "T12:00:00Z").getUTCDay());

const NEW_YEAR = `🎄 <b>АКТ № 1 від 01.01.2027, 00:00</b>
🎆 <b>про пуск Нового року в експлуатацію</b>

👷 <b>Комісія:</b> Петрович (нюхач 👃), Дід Мороз (підрядник 🎅), Снігуронька (контролер ❄️), Дуденко (був присутній, але спав 😴)
📍 <b>Об'єкт:</b> Чернігів та область, кожна тепла хата

<b>1. Старий рік</b>
🔧 відключено, заглушку встановлено
🔒 опломбовано разом з усіма бідами
📦 погані дні демонтовано і здано на металобрухт

<b>2. Новий рік</b>
🔥 пуск виконано з першого сірника
🧼 обмилено: витоку щастя не виявлено
🌬 тяга до життя: є!
📈 тиск у премії: росте
☕ кава: підведена до кожного робочого місця

<b>3. Виявлені порушення</b>
⚠️ олів'є понад проєктну потужність
⚠️ оселедець під шубою, а ізоляція не за нормами
⚠️ у Дуденка подушка без акта перевірки

<b>4. Припис на 2027 рік</b>
🕊 Мир: відновити терміново, заявка № 1
❤️ Здоров'я: подача без перебоїв
👨‍👩‍👧 Рідні: всі вдома, живі й здорові
🚪 Абоненти: відчиняють з першого дзвінка
🐕 Собаки у дворах: прив'язані і в гарному настрої
🪫 Біди: припинення без права відновлення

Хлопці, дякую вам за роботу! У кожній теплій хаті Чернігова та області є і ваша праця 🙏💙💛

✅ <b>Рік прийнято. Гарантія 365 днів, наступне ТО 31.12.2027</b> 🥂

✍️ <i>Петрович
P.S. Звіт сьогодні не здавати. Хто здасть, тому догана 📕😄</i>`;

// один раз на рік, перша година 1 січня
async function newYear(day: string) {
  const { error } = await db.from("summaries").insert({ chat_id: CHAT_ID, day, message_id: null, dirty: false, updates: 0 });
  if (error) return; // вже привітав
  const r = await tg("sendMessage", { chat_id: CHAT_ID, text: NEW_YEAR, parse_mode: "HTML" });
  if (!r.ok) await db.from("summaries").delete().eq("chat_id", CHAT_ID).eq("day", day); // спробуємо за 5 хвилин
}

async function tick() {
  const { day, time } = kyiv();
  if (day === "2027-01-01" && time < "01:00") { await newYear(day); return; }
  if (isDayOff(day)) return;
  const row = await getRow(day);
  const workday = !["Sat", "Sun"].includes(weekday());
  const T = times();

  if (!row && workday && time >= T.remind && time < T.summary) {
    // рядок без message_id означає: нагадування вже було, підсумку ще нема
    const { error } = await db.from("summaries").insert({ chat_id: CHAT_ID, day, message_id: null, dirty: false, updates: 0 });
    if (!error) await remind(day);
    return;
  }

  if (!row || !row.message_id) {
    if (time >= T.summary) await refresh(day);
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
    const ok = await refresh(kyiv().day, true);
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

// кнопка «Я переглянув» під оголошеннями: імена дописуються в саме повідомлення
// deno-lint-ignore no-explicit-any
async function onCallback(cq: any) {
  if (cq.data !== "seen" || !cq.message) {
    await tg("answerCallbackQuery", { callback_query_id: cq.id });
    return;
  }
  const name = [cq.from.first_name, cq.from.last_name].filter(Boolean).join(" ") || cq.from.username || "Без імені";
  const text: string = cq.message.text ?? "";
  const [body, seenPart] = text.split("\n\n👀 Переглянули");
  const names = seenPart ? seenPart.replace(/^[^:]*:/, "").split(",").map((x) => x.trim()).filter(Boolean) : [];
  if (names.includes(name)) {
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "Ти вже відмітився 👍" });
    return;
  }
  names.push(name);
  await tg("editMessageText", {
    chat_id: cq.message.chat.id,
    message_id: cq.message.message_id,
    text: `${body}\n\n👀 Переглянули (${names.length}): ${names.join(", ")}`,
    entities: (cq.message.entities ?? []).filter((e: { offset: number; length: number }) => e.offset + e.length <= body.length),
    reply_markup: cq.message.reply_markup,
  });
  await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "Записав 👍" });
}

// deno-lint-ignore no-explicit-any
async function onUpdate(update: any) {
  if (update.callback_query) return onCallback(update.callback_query);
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

  // /hide у відповідь на повідомлення людини: ховає від неї ігри, /show повертає
  if (text?.startsWith("/hide") || text?.startsWith("/show")) {
    await tg("deleteMessage", { chat_id: CHAT_ID, message_id: msg.message_id });
    if (!msg.from || !(await isGroupAdmin(msg.from.id))) return;
    const target = msg.reply_to_message?.from;
    if (!target || target.is_bot) {
      await tg("sendMessage", { chat_id: msg.from.id, text: "Відповідай командою /hide або /show на повідомлення тієї людини в групі." });
      return;
    }
    const name = [target.first_name, target.last_name].filter(Boolean).join(" ");
    if (text.startsWith("/hide")) {
      await db.from("game_scores").upsert({ game: "__hidden", user_id: target.id, name, best: 0, plays: 0, updated_at: new Date().toISOString() });
      await tg("sendMessage", { chat_id: msg.from.id, text: `🙈 Готово. ${name} у застосунку Петровича більше не бачить ігор.` });
    } else {
      await db.from("game_scores").delete().eq("game", "__hidden").eq("user_id", target.id);
      await tg("sendMessage", { chat_id: msg.from.id, text: `👀 ${name} знову бачить ігри.` });
    }
    return;
  }

  if (text?.startsWith("/pidsumok")) {
    await tg("deleteMessage", { chat_id: CHAT_ID, message_id: msg.message_id });
    if (!msg.from || !(await isGroupAdmin(msg.from.id))) return;
    const ok = await refresh(kyiv().day, true);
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

  if (msg.message_thread_id === DVK_THREAD_ID && (msg.photo || msg.document)) {
    const sentAt = new Date(msg.date * 1000);
    const author = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ") || msg.from?.username || "Без імені";
    await db.from("dvk").upsert({
      chat_id: CHAT_ID, message_id: msg.message_id, user_id: msg.from?.id ?? null,
      author, sent_at: sentAt.toISOString(), day: kyiv(sentAt).day,
    }, { ignoreDuplicates: true });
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


// ---------- історія і статистика ----------

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-init-data, x-pin",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function hmac(key: ArrayBuffer | Uint8Array, data: string) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data)));
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

// перевірка, що запит іде з Telegram від учасника групи
async function telegramUser(initData: string | null) {
  if (!initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = await hmac(new TextEncoder().encode("WebAppData"), BOT_TOKEN);
  if (hex(await hmac(secret, check)) !== hash) return null;
  const authDate = Number(params.get("auth_date") ?? 0);
  if (Date.now() / 1000 - authDate > 7 * 86400) return null;
  const user = JSON.parse(params.get("user") ?? "null");
  if (!user?.id) return null;
  const m = await tg("getChatMember", { chat_id: CHAT_ID, user_id: user.id });
  if (!m.ok || ["left", "kicked"].includes(m.result.status)) return null;
  return user;
}

function hasTO(work: string) {
  const w = String(work ?? "");
  return (/(^|[^А-Яа-яІіЇїЄєҐґA-Za-z])ТО($|[^А-Яа-яІіЇїЄєҐґA-Za-z])/i.test(w) || /техн\S*\s*обслуг|тех\.\s*обсл/i.test(w)) && !/ТО\s*(перенос|не\s)|перенос\S*\s*ТО/i.test(w);
}

const doneTO = (z: { work: string; noTO?: boolean }) => !z.noTO && hasTO(z.work);

// хто як підписується замість прізвища
const NICK: Record<string, string> = { "рома": "Ігнатенко", "роман": "Ігнатенко" };
function realName(who: string) {
  return String(who ?? "").split(/([,;]|\sі\s|\sта\s)/).map((part) => {
    const words = part.trim().split(/\s+/);
    const nick = NICK[words[0].toLowerCase()];
    if (!nick) return part;
    // "Рома Мороз" це Мороз, а просто "Рома" це Ігнатенко
    return part.match(/^\s*/)![0] + (words.length > 1 ? words.slice(1).join(" ") : nick);
  }).join("");
}

function surname(who: string) {
  const w = String(who ?? "").replace(/[()]/g, " ").trim().split(/\s+/)[0] ?? "";
  const clean = w.replace(/[^А-Яа-яІіЇїЄєҐґ'ʼ-]/g, "");
  if (clean.length < 2) return "";
  return clean[0].toUpperCase() + clean.slice(1).toLowerCase();
}

function people(who: string) {
  return realName(who).split(/[,;]|\sі\s|\sта\s/).map(surname).filter(Boolean);
}

async function buildStats() {
  const rows: { day: string; parsed: Parsed }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("day_stats").select("day,parsed")
      .eq("chat_id", CHAT_ID).order("day").range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data as { day: string; parsed: Parsed }[]));
    if (!data || data.length < 1000) break;
  }

  const total: Record<string, number> = {};
  const months: Record<string, Record<string, number>> = {};
  const persons: Record<string, { days: Set<string>; work: Record<string, number>; months: Record<string, Record<string, number>> }> = {};
  const daily: { day: string; to: number; zayavky: number }[] = [];
  let zayavkyTotal = 0;

  for (const { day, parsed } of rows) {
    const month = day.slice(0, 7);
    months[month] ??= {};
    const z = (parsed.zayavky ?? []).filter((a) => !/^\s*пуск стояка\s*$/i.test(a.work)).length;
    zayavkyTotal += z;
    months[month]["Заявки"] = (months[month]["Заявки"] ?? 0) + z;
    let dayTo = 0;
    for (const c of parsed.counts ?? []) {
      const n = Number(c.count);
      if (!c.type || !Number.isFinite(n) || n <= 0) continue;
      total[c.type] = (total[c.type] ?? 0) + n;
      months[month][c.type] = (months[month][c.type] ?? 0) + n;
      if (c.type === "ТО") dayTo += n;
      for (const name of people(c.who)) {
        persons[name] ??= { days: new Set(), work: {}, months: {} };
        persons[name].days.add(day);
        persons[name].work[c.type] = (persons[name].work[c.type] ?? 0) + n;
        persons[name].months[month] ??= {};
        persons[name].months[month][c.type] = (persons[name].months[month][c.type] ?? 0) + n;
      }
    }
    for (const a of parsed.zayavky ?? []) {
      for (const name of people(a.who)) {
        persons[name] ??= { days: new Set(), work: {}, months: {} };
        persons[name].days.add(day);
        persons[name].work["Заявки"] = (persons[name].work["Заявки"] ?? 0) + 1;
        persons[name].months[month] ??= {};
        persons[name].months[month]["Заявки"] = (persons[name].months[month]["Заявки"] ?? 0) + 1;
      }
    }
    daily.push({ day, to: dayTo, zayavky: z });
  }

  // акти ДВК з окремої теми: 1 фото = 1 акт
  for (const k of Object.keys(total)) if (k === "Акти ДВК") delete total[k];
  for (const m of Object.values(months)) delete m["Акти ДВК"];
  for (const p of Object.values(persons)) { delete p.work["Акти ДВК"]; for (const mm of Object.values(p.months)) delete mm["Акти ДВК"]; }
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("dvk").select("day,author")
      .eq("chat_id", CHAT_ID).order("day").range(from, from + 999);
    if (error) break;
    for (const r of data as { day: string; author: string }[]) {
      const month = r.day.slice(0, 7);
      total["Акти ДВК"] = (total["Акти ДВК"] ?? 0) + 1;
      months[month] ??= {};
      months[month]["Акти ДВК"] = (months[month]["Акти ДВК"] ?? 0) + 1;
      const name = surname(r.author);
      if (!name) continue;
      persons[name] ??= { days: new Set(), work: {}, months: {} };
      persons[name].work["Акти ДВК"] = (persons[name].work["Акти ДВК"] ?? 0) + 1;
      persons[name].months[month] ??= {};
      persons[name].months[month]["Акти ДВК"] = (persons[name].months[month]["Акти ДВК"] ?? 0) + 1;
    }
    if (!data || data.length < 1000) break;
  }

  const team = Object.entries(persons)
    .map(([name, p]) => ({ name, days: p.days.size, work: p.work, months: p.months }))
    .filter((p) => p.days >= 3 || (p.work["Акти ДВК"] ?? 0) >= 5)
    .sort((a, b) => (b.work["ТО"] ?? 0) - (a.work["ТО"] ?? 0));

  return {
    since: rows[0]?.day ?? null,
    until: rows.at(-1)?.day ?? null,
    days: rows.length,
    total: { "Заявки": zayavkyTotal, ...total },
    months,
    team,
    daily,
  };
}

const inviteAt = new Map<number, number>();

async function isHidden(id: number) {
  const { data } = await db.from("game_scores").select("user_id").eq("game", "__hidden").eq("user_id", id).maybeSingle();
  return !!data;
}

async function handleData(req: Request, url: URL): Promise<Response | null> {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

  if (url.searchParams.has("stats")) {
    const user = await telegramUser(req.headers.get("x-init-data"));
    if (!user) return json({ error: "Відкрий застосунок через Петровича в Telegram" }, 401);
    if (req.headers.get("x-pin") !== STATS_PIN) {
      await new Promise((r) => setTimeout(r, 1500));
      return json({ error: "pin" }, 403);
    }
    try {
      return json(await buildStats());
    } catch (e) {
      return json({ error: String(e) }, 500);
    }
  }

  if (url.searchParams.has("me")) {
    const user = await telegramUser(req.headers.get("x-init-data"));
    if (!user) return json({ hidden: false });
    return json({ hidden: await isHidden(user.id) });
  }

  // покликати колег у групу пограти онлайн
  if (url.searchParams.has("invite")) {
    return json({ error: "off" }, 410);
    const user = await telegramUser(req.headers.get("x-init-data"));
    if (!user) return json({ error: "Відкрий застосунок через Петровича в Telegram" }, 401);
    const game = String(url.searchParams.get("game") ?? "");
    const GAMES: Record<string, string> = {
      artillery: "💥 {n} кличе на дуель у «Кишенькову артилерію»! Хто сміливий? Кут, сила, вітер і 8 пострілів 👇",
      tanks: "🪖 {n} заїхав у «Танчики ВБГО» і шукає, кого підбити. Заходьте всі разом 👇",
      snake: "🔧 {n} прокладає «Газову трубу» і чекає суперників. Хто обгорне його кільцем? 👇",
    };
    if (!GAMES[game]) return json({ error: "game" }, 400);
    const last = inviteAt.get(user.id) ?? 0;
    if (Date.now() - last < 120_000) return json({ error: "wait", left: Math.ceil((120_000 - (Date.now() - last)) / 1000) }, 429);
    inviteAt.set(user.id, Date.now());
    const name = [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || "Хтось";
    const r = await tg("sendMessage", {
      chat_id: CHAT_ID,
      text: GAMES[game].replace("{n}", name),
      reply_markup: { inline_keyboard: [[{ text: "🎮 Приєднатись", url: `https://t.me/gazmerezhiche_bot?startapp=${game}` }]] },
    });
    return json({ ok: !!(r && r.ok) });
  }

  // рейтинги в іграх
  if (url.searchParams.has("score") || url.searchParams.has("top")) {
    const user = await telegramUser(req.headers.get("x-init-data"));
    if (!user) return json({ error: "Відкрий застосунок через Петровича в Telegram" }, 401);
    if (await isHidden(user.id)) return json({ top: [] });
    const game = String(url.searchParams.get("game") ?? "").slice(0, 20);
    if (!["dudenko", "jump", "fly", "obhid", "birds", "margo", "hole", "snake", "tanks", "artillery", "artillery2"].includes(game)) return json({ error: "game" }, 400);
    const name = [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || "Без імені";
    if (url.searchParams.has("score")) {
      // у дуелях рахуємо суму очок за перемоги, а не найкращий бій
      const sum = game === "artillery2";
      const score = Math.max(0, Math.min(sum ? 3 : 1_000_000, Math.floor(Number((await req.json()).score) || 0)));
      const { data: prev } = await db.from("game_scores").select("best,plays").eq("game", game).eq("user_id", user.id).maybeSingle();
      await db.from("game_scores").upsert({
        game, user_id: user.id, name,
        best: sum ? (prev?.best ?? 0) + score : Math.max(score, prev?.best ?? 0),
        plays: (prev?.plays ?? 0) + 1,
        updated_at: new Date().toISOString(),
      });
    }
    const { data: top } = await db.from("game_scores").select("user_id,name,best,plays")
      .eq("game", game).order("best", { ascending: false }).limit(10);
    return json({ top: (top ?? []).map((r) => ({ name: r.name, best: r.best, plays: r.plays, me: r.user_id === user.id })) });
  }

  const admin = req.headers.get("x-tick-secret") === WEBHOOK_SECRET;

  if (url.searchParams.has("import")) {
    if (!admin) return new Response("forbidden", { status: 401 });
    const items = (await req.json()) as { message_id: number; author: string; text: string; sent_at: string }[];
    const rows = items.map((r) => ({
      chat_id: CHAT_ID,
      message_id: r.message_id,
      user_id: null,
      author: r.author,
      text: r.text,
      sent_at: r.sent_at,
      day: kyiv(new Date(r.sent_at)).day,
    }));
    const { error } = await db.from("reports").upsert(rows, { ignoreDuplicates: true });
    return json({ ok: !error, error: error?.message, count: rows.length });
  }

  if (url.searchParams.has("remind_test")) {
    if (!admin) return new Response("forbidden", { status: 401 });
    return json({ ok: await remind(kyiv().day) });
  }

  if (url.searchParams.has("import_dvk")) {
    if (!admin) return new Response("forbidden", { status: 401 });
    const items = (await req.json()) as { message_id: number; author: string; sent_at: string }[];
    const rows = items.map((r) => ({
      chat_id: CHAT_ID, message_id: r.message_id, user_id: null, author: r.author,
      sent_at: r.sent_at, day: kyiv(new Date(r.sent_at)).day,
    }));
    const { error } = await db.from("dvk").upsert(rows, { ignoreDuplicates: true });
    return json({ ok: !error, error: error?.message, count: rows.length });
  }

  if (url.searchParams.has("backfill")) {
    if (!admin) return new Response("forbidden", { status: 401 });
    const day = url.searchParams.get("day") ?? "";
    if (!url.searchParams.has("force")) {
      const { data } = await db.from("day_stats").select("day").eq("chat_id", CHAT_ID).eq("day", day).maybeSingle();
      if (data) return json({ ok: true, skipped: true });
    }
    const { data: reports } = await db.from("reports").select("author,text,sent_at")
      .eq("chat_id", CHAT_ID).eq("day", day).order("sent_at");
    if (!reports?.length) return json({ ok: false, error: "no reports" });
    lastError = "";
    const text = await summarize(day, reports as Report[]);
    return json({ ok: !!text, error: text ? undefined : lastError, text: url.searchParams.has("show") ? text : undefined });
  }

  return null;
}

const seenUpdates = new Set<number>();

Deno.serve(async (req) => {
  const url = new URL(req.url);

  const data = await handleData(req, url);
  if (data) return data;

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
  // Telegram чекає недовго і потім шле те саме ще раз, тому відповідаємо одразу, а працюємо у фоні
  const update = await req.json();
  if (seenUpdates.has(update.update_id)) return new Response("ok");
  seenUpdates.add(update.update_id);
  if (seenUpdates.size > 500) seenUpdates.delete(seenUpdates.values().next().value!);
  const work = onUpdate(update).catch((e: unknown) => console.error(e));
  const text = String(update.message?.text ?? "");
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (text.startsWith("/pidsumok") && rt?.waitUntil) rt.waitUntil(work);
  else await work;
  return new Response("ok");
});
