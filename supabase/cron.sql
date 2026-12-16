-- Запускати в SQL Editor після деплою функції.
-- Замінити PROJECT_REF і WEBHOOK_SECRET на свої значення.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'report-bot-tick',
  '* 13-23 * * *',
  $$
  select net.http_post(
    url := 'https://PROJECT_REF.supabase.co/functions/v1/report-bot?tick=1',
    headers := '{"Content-Type": "application/json", "x-tick-secret": "WEBHOOK_SECRET"}'::jsonb,
    body := '{}'::jsonb
  );
  $$
);

-- прибрати старі звіти раз на тиждень
select cron.schedule(
  'report-bot-cleanup',
  '0 3 * * 0',
  $$
  delete from reports where day < current_date - 60;
  delete from summaries where day < current_date - 60;
  $$
);
