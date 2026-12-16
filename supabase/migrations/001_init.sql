create table if not exists reports (
  chat_id bigint not null,
  message_id bigint not null,
  user_id bigint,
  author text not null,
  text text not null,
  sent_at timestamptz not null,
  day date not null,
  primary key (chat_id, message_id)
);

create index if not exists reports_day_idx on reports (chat_id, day);

create table if not exists summaries (
  chat_id bigint not null,
  day date not null,
  message_id bigint,
  dirty boolean not null default false,
  last_report_at timestamptz,
  updates int not null default 0,
  primary key (chat_id, day)
);

alter table reports enable row level security;
alter table summaries enable row level security;
