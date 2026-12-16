-- Запускати в SQL Editor. pg_cron працює за UTC, тому час подвоєно під зимовий і літній час.
-- Функція сама дивиться на київський час: підсумок о 16:40, оновлення о 19:00, якщо хтось дописав.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname like 'report-bot%';

select cron.schedule('report-bot-1640', '40 13,14 * * *', $$
  select net.http_post(
    url := 'https://PROJECT_REF.supabase.co/functions/v1/report-bot?tick=1',
    headers := '{"Content-Type":"application/json","x-tick-secret":"WEBHOOK_SECRET"}'::jsonb,
    body := '{}'::jsonb
  );
$$);

select cron.schedule('report-bot-1900', '0 16,17 * * *', $$
  select net.http_post(
    url := 'https://PROJECT_REF.supabase.co/functions/v1/report-bot?tick=1',
    headers := '{"Content-Type":"application/json","x-tick-secret":"WEBHOOK_SECRET"}'::jsonb,
    body := '{}'::jsonb
  );
$$);
