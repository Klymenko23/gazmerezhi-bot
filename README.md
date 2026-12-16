# gazmerezhi-bot

Бот для робочої групи: збирає звіти слюсарів і о 16:40 кидає підсумок дня. Якщо хтось дописав пізніше, бот чекає 10 хвилин тиші, видаляє старий підсумок і кидає новий унизу, без звуку.

## Що потрібно

- бот у BotFather (токен)
- ключ Gemini з aistudio.google.com
- проєкт Supabase
- Supabase CLI: `npm i -g supabase` або `npx supabase`

## Налаштування

1. BotFather: `/newbot`, взяти токен. Потім `/setprivacy` → вибрати бота → Disable. Додати бота в групу і зробити адміном (потрібно право видаляти повідомлення).

2. Supabase: SQL Editor → вставити і виконати `supabase/migrations/001_init.sql`.

3. Деплой функції:

```
npx supabase login
npx supabase link --project-ref PROJECT_REF
npx supabase functions deploy report-bot --no-verify-jwt
```

4. Секрети (WEBHOOK_SECRET це будь-який довгий випадковий рядок з літер і цифр, CHAT_ID поки 0):

```
npx supabase secrets set BOT_TOKEN=... GEMINI_API_KEY=... WEBHOOK_SECRET=... CHAT_ID=0
```

5. Вебхук Telegram (відкрити в браузері, підставивши значення):

```
https://api.telegram.org/botBOT_TOKEN/setWebhook?url=https://PROJECT_REF.supabase.co/functions/v1/report-bot&secret_token=WEBHOOK_SECRET&allowed_updates=["message","edited_message"]
```

6. Написати в групі `/chatid`, бот відповість числом (з мінусом). Поставити його:

```
npx supabase secrets set CHAT_ID=-100...
```

7. SQL Editor → `supabase/cron.sql`, підставивши PROJECT_REF і WEBHOOK_SECRET.

## Команди

- `/chatid` показати id чату
- `/pidsumok` оновити підсумок зараз

## Налаштування через секрети

- `SUMMARY_TIME` час першого підсумку, за замовчуванням `16:40`
- `QUIET_MINUTES` скільки чекати тиші після нового звіту, за замовчуванням `10`
- `MAX_UPDATES` максимум оновлень за день, за замовчуванням `15`
- `GEMINI_MODEL` за замовчуванням `gemini-3.5-flash-lite`
