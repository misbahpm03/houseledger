-- Applied with `npx supabase db push`. Setup steps are in README.md.
-- Make someone manager:   insert into managers (email) values ('you@example.com');
-- Hand over to a new one: insert their email, delete the old one.

create table managers (email text primary key check (email = lower(email)));

create table members (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  rent_share numeric not null default 0 check (rent_share >= 0),
  active boolean not null default true
);

create table meals (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references members on delete cascade,
  date date not null,
  count numeric not null check (count >= 0),
  unique (member_id, date)
);

create table expenses (
  id uuid primary key default gen_random_uuid(),
  paid_by uuid references members on delete set null, -- null = paid from house fund
  category text not null check (category in ('food', 'rent', 'utility', 'other')),
  amount numeric not null check (amount > 0),
  note text,
  date date not null default current_date
);

create table deposits (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references members on delete cascade,
  amount numeric not null check (amount > 0),
  date date not null default current_date
);

-- security definer so policies can read managers without exposing it
create function is_manager() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from managers where email = lower(auth.jwt() ->> 'email'))
$$;

-- Managers table: a signed-in user can only see whether they themselves are a manager.
alter table managers enable row level security;
create policy self on managers for select to authenticated using (email = lower(auth.jwt() ->> 'email'));

-- House data: anyone with the link can read, only managers can write.
do $$
declare t text;
begin
  foreach t in array array['members', 'meals', 'expenses', 'deposits'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy public_read on %I for select to anon, authenticated using (true)', t);
    execute format('create policy manager_write on %I for all to authenticated using (is_manager()) with check (is_manager())', t);
  end loop;
end $$;
