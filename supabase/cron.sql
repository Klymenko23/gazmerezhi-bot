-- Запускати в SQL Editor. Перевірка кожні 5 хвилин, pg_cron працює за UTC.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname like 'report-bot%';

select cron.schedule('report-bot-tick', '*/5 13-23 * * *', $$
  select net.http_post(
    url := 'https://PROJECT_REF.supabase.co/functions/v1/report-bot?tick=1',
    headers := '{"Content-Type":"application/json","x-tick-secret":"WEBHOOK_SECRET"}'::jsonb,
    body := '{}'::jsonb
  );
$$);
