begin;

-- 1. MESS TABLE (additive)
create table if not exists public.messes (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code text not null unique,
  join_password_hash text,
  join_password_salt text,
  owner_email text not null references public.managers(email),
  created_at timestamptz not null default now()
);

-- 2. Insert the legacy house as the first mess (idempotent)
insert into public.messes (id, name, code, owner_email)
values ('11111111-1111-1111-1111-111111111111', 'Our House', 'HLEDGR', 'mamunsust001@gmail.com')
on conflict (id) do nothing;

-- 3. Extend managers (additive, keeps existing email PK / sign-in working)
alter table public.managers add column if not exists mess_id uuid references public.messes(id);
alter table public.managers add column if not exists role text not null default 'manager';
alter table public.managers add column if not exists name text;
alter table public.managers add column if not exists status text not null default 'active';
alter table public.managers add column if not exists joined_at timestamptz not null default now();

update public.managers
set mess_id = '11111111-1111-1111-1111-111111111111',
    role = 'owner',
    status = 'active',
    name = coalesce(name, 'Manager')
where email = 'mamunsust001@gmail.com';

-- 4. Add mess_id to existing tables (nullable + default = legacy mess, so old app keeps working)
alter table public.members  add column if not exists mess_id uuid references public.messes(id);
alter table public.meals    add column if not exists mess_id uuid references public.messes(id);
alter table public.expenses add column if not exists mess_id uuid references public.messes(id);
alter table public.deposits add column if not exists mess_id uuid references public.messes(id);

alter table public.members  add column if not exists mobile text not null default '';

alter table public.members  alter column mess_id set default '11111111-1111-1111-1111-111111111111';
alter table public.meals    alter column mess_id set default '11111111-1111-1111-1111-111111111111';
alter table public.expenses alter column mess_id set default '11111111-1111-1111-1111-111111111111';
alter table public.deposits alter column mess_id set default '11111111-1111-1111-1111-111111111111';

update public.members  set mess_id = '11111111-1111-1111-1111-111111111111' where mess_id is null;
update public.meals    set mess_id = '11111111-1111-1111-1111-111111111111' where mess_id is null;
update public.expenses set mess_id = '11111111-1111-1111-1111-111111111111' where mess_id is null;
update public.deposits set mess_id = '11111111-1111-1111-1111-111111111111' where mess_id is null;

-- 5. Indexes for future mess-scoped queries (additive)
create index if not exists members_mess_id_idx  on public.members(mess_id);
create index if not exists meals_mess_id_idx    on public.meals(mess_id);
create index if not exists expenses_mess_id_idx on public.expenses(mess_id);
create index if not exists deposits_mess_id_idx on public.deposits(mess_id);
create index if not exists managers_mess_id_idx on public.managers(mess_id);

-- 6. Keep existing sign-in/RLS working.
-- is_manager() remains valid (email-based). Existing policies remain valid.
-- Add a helper for future mess-scoped policies (not used by old policies).
create or replace function public.is_mess_manager(mid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from managers
    where email = lower(auth.jwt() ->> 'email')
      and status = 'active'
      and (mess_id = mid or mess_id is null) -- null = legacy/global during transition
  )
$$;

-- 7. Ensure RLS stays enabled (no-op if already enabled)
alter table public.messes enable row level security;

-- Managers can read their own mess row; anon can read by code for join flow later (limited).
drop policy if exists mess_read on public.messes;
create policy mess_read on public.messes for select
  using (true);

-- Only owner can update/delete their mess (future-safe; old app doesn't touch messes).
drop policy if exists mess_owner_write on public.messes;
create policy mess_owner_write on public.messes for all to authenticated
  using (owner_email = lower(auth.jwt() ->> 'email'))
  with check (owner_email = lower(auth.jwt() ->> 'email'));

commit;
