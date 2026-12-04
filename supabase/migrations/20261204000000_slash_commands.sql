create table public.slash_commands (
  id uuid primary key default gen_random_uuid(),
  environment text not null check (environment in ('staging', 'production')),
  command text not null check (command ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(command) <= 64),
  description text not null check (length(btrim(description)) between 1 and 200),
  parameter_hint text not null check (length(btrim(parameter_hint)) between 1 and 200),
  skill_key text not null check (skill_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(skill_key) <= 64),
  enabled boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (environment, command)
);

alter table public.slash_commands enable row level security;
revoke all on public.slash_commands from public, anon, authenticated;
grant select on public.slash_commands to service_role;

create trigger slash_commands_touch_updated_at
  before update on public.slash_commands
  for each row execute function public.donna_touch_updated_at();

insert into public.slash_commands (environment, command, description, parameter_hint, skill_key)
select environment, 'add-worklog', 'Log work for a date using attendance and saved defaults.',
  '[Date | Log Description] or describe it in natural language', 'worklog-preparation'
from (values ('staging'), ('production')) as environments(environment);
