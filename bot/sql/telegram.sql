-- NOTE: StudyBridge is free for now. Sections 2-4 (usage counters, Stars payments, limit helpers) are no longer
-- used by the bot; they are kept so existing databases match. Only telegram_links and study_inbox are needed.
-- StudyBridge · Telegram bot tables.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run.
-- Run user_state.sql and plans.sql FIRST. This file re-uses your existing
-- `entitlements` (plan + pro_until) and `lecture_usage` (weekly lectures) tables.

-- 1) One row per Telegram user. user_id is the StudyBridge account the bot uses.
--    For a Telegram-only user the bot creates a hidden account automatically.
--    When the person links their real web account, user_id is switched to it.
create table if not exists public.telegram_links (
  telegram_id        bigint primary key,
  user_id            uuid unique references auth.users(id) on delete set null,
  first_name         text,
  username           text,
  native_lang        text not null default 'en' check (native_lang in ('en','ru','zh','fr','es','ar','pt')),
  target_lang        text not null default 'ru' check (target_lang in ('en','ru','zh','fr','es','ar','pt')),
  pending            text,            -- what the next message should do, e.g. 'math' or 'write:paraphrase'
  last_material      text,            -- recent study text, used by /oral and /quiz
  last_material_at   timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
alter table public.telegram_links enable row level security;
drop policy if exists "own telegram link: select" on public.telegram_links;
create policy "own telegram link: select" on public.telegram_links
  for select to authenticated using ((select auth.uid()) = user_id);
grant select on public.telegram_links to authenticated;
revoke insert, update, delete on public.telegram_links from authenticated;
revoke all on public.telegram_links from anon;

-- 2) Daily tool runs (writing tools, worked maths, quizzes) for the Free plan.
create table if not exists public.tool_usage_daily (
  user_id uuid not null references auth.users(id) on delete cascade,
  day     date not null,
  runs    int  not null default 0,
  primary key (user_id, day)
);
alter table public.tool_usage_daily enable row level security;
revoke all on public.tool_usage_daily from anon, authenticated;

-- 3) Telegram Stars payments. The charge id is unique, so a repeated webhook can never grant twice.
create table if not exists public.telegram_payments (
  charge_id    text primary key,       -- telegram_payment_charge_id
  telegram_id  bigint not null,
  user_id      uuid references auth.users(id) on delete set null,
  tier         text not null check (tier in ('pro','cram')),
  stars        int  not null,
  status       text not null default 'received' check (status in ('received','granted','refunded')),
  created_at   timestamptz not null default now()
);
alter table public.telegram_payments enable row level security;
revoke all on public.telegram_payments from anon, authenticated;

-- 4) Atomic helpers (so two fast messages cannot slip past a limit).
create or replace function public.claim_lecture(p_user uuid, p_week text, p_lecture text, p_limit int)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  -- returns 0 = limit reached, 1 = newly counted, 2 = this lecture was already counted this week (free to repeat)
  perform pg_advisory_xact_lock(hashtext(p_user::text || p_week));
  if exists (select 1 from lecture_usage where user_id = p_user and week = p_week and lecture_id = p_lecture) then
    return 2;
  end if;
  select count(*) into n from lecture_usage where user_id = p_user and week = p_week;
  if n >= p_limit then return 0; end if;
  insert into lecture_usage (user_id, week, lecture_id) values (p_user, p_week, p_lecture);
  return 1;
end $$;

create or replace function public.bump_tool_usage(p_user uuid, p_limit int)
returns int language plpgsql security definer set search_path = public as $$
declare r int;
begin
  insert into tool_usage_daily (user_id, day, runs)
  values (p_user, (now() at time zone 'utc')::date, 1)
  on conflict (user_id, day) do update set runs = tool_usage_daily.runs + 1
    where tool_usage_daily.runs < p_limit
  returning runs into r;
  return coalesce(r, -1);                         -- -1 = daily limit reached
end $$;

create or replace function public.refund_tool_usage(p_user uuid)
returns void language sql security definer set search_path = public as $$
  update tool_usage_daily set runs = greatest(runs - 1, 0)
  where user_id = p_user and day = (now() at time zone 'utc')::date;
$$;

revoke all on function public.claim_lecture(uuid, text, text, int) from public, anon, authenticated;
revoke all on function public.bump_tool_usage(uuid, int)           from public, anon, authenticated;
revoke all on function public.refund_tool_usage(uuid)              from public, anon, authenticated;
grant execute on function public.claim_lecture(uuid, text, text, int) to service_role;
grant execute on function public.bump_tool_usage(uuid, int)           to service_role;
grant execute on function public.refund_tool_usage(uuid)              to service_role;

-- 5) Handy read-only view with the column names you asked for (you can query it in the Table Editor).
create or replace view public.telegram_accounts with (security_invoker = on) as
select l.telegram_id, l.user_id, l.native_lang, l.target_lang,
       case when e.plan = 'cram' then 'cram_pass' else coalesce(e.plan, 'free') end as plan_type,
       e.pro_until as plan_expires_at,
       coalesce(t.runs, 0) as tool_runs_today,
       (select count(*) from public.lecture_usage u where u.user_id = l.user_id
         and u.week = to_char(now() at time zone 'utc', 'IYYY') || '-W' || to_char(now() at time zone 'utc', 'IW')) as lectures_this_week
from public.telegram_links l
left join public.entitlements e on e.user_id = l.user_id
left join public.tool_usage_daily t on t.user_id = l.user_id and t.day = (now() at time zone 'utc')::date;
revoke all on public.telegram_accounts from anon, authenticated;

-- ============================================================================
-- v1.1 additions (safe to run again). Run this whole file after updating the bot.
-- ============================================================================

-- 6) New per-user bot fields: deadline alerts and the last answer (for /save).
alter table public.telegram_links add column if not exists alerts            boolean not null default false;
alter table public.telegram_links add column if not exists last_alert_on     date;
alter table public.telegram_links add column if not exists last_output       text;
alter table public.telegram_links add column if not exists last_output_title text;
alter table public.telegram_links add column if not exists last_output_kind  text;
alter table public.telegram_links add column if not exists last_output_url   text;
create index if not exists telegram_links_alerts_idx on public.telegram_links (alerts) where alerts;

-- 7) Telegram -> website inbox. The bot (service role) inserts; the signed-in website reads its own rows,
--    copies them into the user's notes, then deletes them. Nobody can read another user's rows.
create table if not exists public.study_inbox (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users(id) on delete cascade,
  kind        text not null default 'note' check (kind in ('note','paper','book','wiki')),
  title       text not null check (char_length(title) <= 200),
  body        text not null default '' check (char_length(body) <= 20000),
  url         text check (url is null or char_length(url) <= 1000),
  source      text not null default 'telegram',
  created_at  timestamptz not null default now()
);
create index if not exists study_inbox_user_idx on public.study_inbox (user_id, created_at);
alter table public.study_inbox enable row level security;
drop policy if exists "own inbox: select" on public.study_inbox;
create policy "own inbox: select" on public.study_inbox for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "own inbox: delete" on public.study_inbox;
create policy "own inbox: delete" on public.study_inbox for delete to authenticated using ((select auth.uid()) = user_id);
grant select, delete on public.study_inbox to authenticated;
revoke insert, update on public.study_inbox from authenticated;
revoke all on public.study_inbox from anon;

-- ============================================================================
-- v1.2 (safe to run again): give the bot's service_role access to its tables.
-- Newer Supabase projects no longer grant table privileges to service_role automatically, and without
-- them the bot gets "permission denied for table ..." (the /health?deep=1 check reports it).
-- ============================================================================
grant select, insert, update, delete on public.telegram_links to service_role;
grant select, insert, update, delete on public.study_inbox    to service_role;
grant usage, select on sequence public.study_inbox_id_seq     to service_role;
grant select, insert, update, delete on public.user_state     to service_role;

