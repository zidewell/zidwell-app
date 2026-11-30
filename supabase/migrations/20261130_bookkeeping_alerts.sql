-- Simple admin bookkeeping alerts:
--  1. selected admin emails that should receive critical alerts
--  2. critical issues detected from Nomba webhooks
--  3. a small outbox so each issue is emailed once per recipient

create table if not exists public.admin_bookkeeping_recipients (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  label text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.admin_bookkeeping_exceptions (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'nomba',
  provider_tx_id text,
  app_transaction_id uuid,
  user_id uuid,
  user_email text,
  amount numeric,
  reason text not null,
  severity text not null default 'critical',
  details jsonb not null default '{}'::jsonb,
  status text not null default 'open',
  resolution_note text,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

-- NULL provider tx ids still dedupe by using an empty string.
create unique index if not exists admin_bookkeeping_exceptions_dedupe_idx
  on public.admin_bookkeeping_exceptions (provider, coalesce(provider_tx_id, ''), reason);

create index if not exists admin_bookkeeping_exceptions_status_created_idx
  on public.admin_bookkeeping_exceptions (status, created_at desc);

create table if not exists public.admin_bookkeeping_alert_queue (
  id uuid primary key default gen_random_uuid(),
  exception_id uuid not null references public.admin_bookkeeping_exceptions(id) on delete cascade,
  recipient_email text not null,
  dedupe_key text not null unique,
  status text not null default 'pending',
  attempts integer not null default 0,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists admin_bookkeeping_alert_queue_status_created_idx
  on public.admin_bookkeeping_alert_queue (status, created_at);

alter table public.admin_bookkeeping_recipients enable row level security;
alter table public.admin_bookkeeping_exceptions enable row level security;
alter table public.admin_bookkeeping_alert_queue enable row level security;
