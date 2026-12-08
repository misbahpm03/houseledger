begin;
create extension if not exists pgcrypto;

-- ---------- schema hardening / completion ----------
alter table public.messes add column if not exists join_password_plain text; -- legacy/debug only; null in prod flows
alter table public.messes add column if not exists updated_at timestamptz not null default now();

-- mess_members maps a logged-in person to a mess roster member for the member-home view
create table if not exists public.mess_members (
  id uuid primary key default gen_random_uuid(),
  mess_id uuid not null references public.messes(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  user_id uuid, -- auth.users.id when known
  email text,
  display_name text,
  role text not null default 'member' check (role in ('member','manager','owner')),
  created_at timestamptz not null default now(),
  unique (mess_id, member_id),
  unique (mess_id, email)
);
create index if not exists mess_members_mess_id_idx on public.mess_members(mess_id);
create index if not exists mess_members_user_id_idx on public.mess_members(user_id);

-- invites for manager onboarding (token stored as hash)
create table if not exists public.mess_invites (
  id uuid primary key default gen_random_uuid(),
  mess_id uuid not null references public.messes(id) on delete cascade,
  email text not null,
  name text,
  role text not null default 'manager' check (role in ('manager','owner')),
  token_hash text not null unique,
  invited_by text,
  status text not null default 'pending' check (status in ('pending','accepted','revoked','expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  accepted_at timestamptz
);
create index if not exists mess_invites_mess_id_idx on public.mess_invites(mess_id);
create index if not exists mess_invites_email_idx on public.mess_invites(email);

-- ---------- helpers ----------
create or replace function public.norm_email(v text) returns text
language sql immutable as $$ select lower(trim(coalesce(v,''))) $$;

create or replace function public.norm_code(v text) returns text
language sql immutable as $$ select upper(regexp_replace(coalesce(v,''), '[^A-Za-z0-9]', '', 'g')) $$;

create or replace function public.hash_secret(secret text, salt text)
returns text language sql immutable as $$
  select encode(digest(salt || ':' || secret, 'sha256'), 'base64')
$$;

create or replace function public.gen_code(n int default 6)
returns text language plpgsql volatile as $$
declare
  alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  out text := '';
  i int;
begin
  for i in 1..n loop
    out := out || substr(alphabet, 1 + floor(random()*length(alphabet))::int, 1);
  end loop;
  return out;
end $$;

create or replace function public.is_manager()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from managers where email = lower(auth.jwt() ->> 'email') and status = 'active')
$$;

create or replace function public.is_mess_manager(mid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from managers
    where email = lower(auth.jwt() ->> 'email')
      and status = 'active'
      and mess_id = mid
  )
$$;

create or replace function public.is_mess_owner(mid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from managers
    where email = lower(auth.jwt() ->> 'email')
      and status = 'active'
      and mess_id = mid
      and role = 'owner'
  )
$$;

-- ---------- RLS ----------
alter table public.mess_members enable row level security;
alter table public.mess_invites enable row level security;

-- messes: readable by code lookup via RPC; keep read for members/managers of mess and legacy public read during transition
drop policy if exists mess_read on public.messes;
create policy mess_read on public.messes for select using (true);
drop policy if exists mess_owner_write on public.messes;
create policy mess_owner_write on public.messes for update to authenticated
  using (public.is_mess_owner(id)) with check (public.is_mess_owner(id));
drop policy if exists mess_owner_delete on public.messes;
create policy mess_owner_delete on public.messes for delete to authenticated
  using (public.is_mess_owner(id));

-- data tables: manager write only within their mess; public read remains for transition/legacy
DROP POLICY IF EXISTS manager_write ON public.members;
DROP POLICY IF EXISTS manager_write ON public.meals;
DROP POLICY IF EXISTS manager_write ON public.expenses;
DROP POLICY IF EXISTS manager_write ON public.deposits;
DROP POLICY IF EXISTS public_read ON public.members;
DROP POLICY IF EXISTS public_read ON public.meals;
DROP POLICY IF EXISTS public_read ON public.expenses;
DROP POLICY IF EXISTS public_read ON public.deposits;

create policy public_read on public.members for select using (true);
create policy public_read on public.meals for select using (true);
create policy public_read on public.expenses for select using (true);
create policy public_read on public.deposits for select using (true);

create policy manager_write on public.members for all to authenticated
  using (public.is_mess_manager(mess_id)) with check (public.is_mess_manager(mess_id));
create policy manager_write on public.meals for all to authenticated
  using (public.is_mess_manager(mess_id)) with check (public.is_mess_manager(mess_id));
create policy manager_write on public.expenses for all to authenticated
  using (public.is_mess_manager(mess_id)) with check (public.is_mess_manager(mess_id));
create policy manager_write on public.deposits for all to authenticated
  using (public.is_mess_manager(mess_id)) with check (public.is_mess_manager(mess_id));

-- managers table: keep existing self read; allow mess managers to read mess managers
DROP POLICY IF EXISTS self ON public.managers;
create policy self on public.managers for select to authenticated
  using (email = lower(auth.jwt() ->> 'email') or public.is_mess_manager(mess_id));
create policy manager_manage on public.managers for all to authenticated
  using (public.is_mess_manager(mess_id)) with check (public.is_mess_manager(mess_id));

-- invites: only mess managers
DROP POLICY IF EXISTS invite_read ON public.mess_invites;
create policy invite_read on public.mess_invites for select to authenticated
  using (public.is_mess_manager(mess_id));
DROP POLICY IF EXISTS invite_write ON public.mess_invites;
create policy invite_write on public.mess_invites for all to authenticated
  using (public.is_mess_manager(mess_id)) with check (public.is_mess_manager(mess_id));

-- mess_members: user can read own mapping; managers can read mess
DROP POLICY IF EXISTS mess_members_read ON public.mess_members;
create policy mess_members_read on public.mess_members for select to authenticated
  using (user_id = auth.uid() or public.is_mess_manager(mess_id));
DROP POLICY IF EXISTS mess_members_write ON public.mess_members;
create policy mess_members_write on public.mess_members for all to authenticated
  using (public.is_mess_manager(mess_id) or user_id = auth.uid())
  with check (public.is_mess_manager(mess_id) or user_id = auth.uid());

-- ---------- RPCs ----------

-- Begin create: creates a pending mess + owner invite token. Anonymous allowed (rate-limit at app/edge layer later).
create or replace function public.begin_create_mess(p_house_name text, p_owner_name text, p_email text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_email text := public.norm_email(p_email);
  v_name text := trim(coalesce(p_house_name,''));
  v_owner text := trim(coalesce(p_owner_name,''));
  v_mess_id uuid;
  v_member_id uuid;
  v_code text;
  v_join text;
  v_join_salt text := encode(gen_random_bytes(16),'base64');
  v_token text := encode(gen_random_bytes(24),'hex');
  v_token_hash text := encode(digest(v_token, 'sha256'), 'hex');
  v_existing uuid;
begin
  if length(v_name) < 2 then raise exception 'Give the house a name with at least 2 characters.'; end if;
  if v_owner = '' then raise exception 'Enter your name.'; end if;
  if v_email = '' or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid email address.'; end if;

  select mess_id into v_existing from public.managers where email = v_email and status = 'active' limit 1;
  if v_existing is not null then
    raise exception 'That email already manages a mess. Sign in instead, or use another email.';
  end if;

  -- cleanup stale pending messes for same email older than 24h
  delete from public.messes m
  where m.owner_email = v_email
    and not exists (select 1 from public.managers mg where mg.mess_id = m.id and mg.status='active');

  loop v_code := public.gen_code(6); exit when not exists (select 1 from public.messes where code=v_code); end loop;
  v_join := public.gen_code(6);

  insert into public.messes(name, code, owner_email, join_password_hash, join_password_salt)
  values (v_name, v_code, v_email, public.hash_secret(v_join, v_join_salt), v_join_salt)
  returning id into v_mess_id;

  insert into public.members(mess_id, name, rent_share, active, mobile)
  values (v_mess_id, v_owner, 0, true, '')
  returning id into v_member_id;

  insert into public.mess_invites(mess_id, email, name, role, token_hash, invited_by, status)
  values (v_mess_id, v_email, v_owner, 'owner', v_token_hash, v_owner, 'pending');

  return jsonb_build_object(
    'mess_id', v_mess_id,
    'house_name', v_name,
    'owner_name', v_owner,
    'email', v_email,
    'code', v_code,
    'join_password', v_join,
    'invite_token', v_token,
    'member_id', v_member_id,
    'expires_at', now() + interval '24 hours'
  );
end $$;

-- Complete create after the owner has signed up (authenticated as that email)
create or replace function public.complete_create_mess(p_token text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_hash text := encode(digest(coalesce(p_token,''), 'sha256'), 'hex');
  v_inv public.mess_invites%rowtype;
  v_mess public.messes%rowtype;
  v_member_id uuid;
  v_uid uuid := auth.uid();
  v_email text := public.norm_email(auth.jwt() ->> 'email');
begin
  if v_uid is null or v_email = '' then raise exception 'Sign in to finish creating your mess.'; end if;
  select * into v_inv from public.mess_invites where token_hash = v_hash and status='pending' limit 1;
  if v_inv.id is null then raise exception 'This invite link is invalid or has already been used.'; end if;
  if v_inv.expires_at < now() then raise exception 'This invite has expired. Ask for a new one.'; end if;
  if v_inv.email <> v_email then raise exception 'This invite was sent to a different email address.'; end if;
  if exists (select 1 from public.managers where email=v_email and status='active' and mess_id <> v_inv.mess_id) then
    raise exception 'That email already manages a mess.';
  end if;

  select * into v_mess from public.messes where id = v_inv.mess_id;
  if v_mess.id is null then raise exception 'This mess no longer exists.'; end if;

  select id into v_member_id from public.members where mess_id=v_mess.id order by id asc limit 1;
  if v_member_id is null then
    insert into public.members(mess_id,name,rent_share,active,mobile) values (v_mess.id, coalesce(v_inv.name, 'Manager'), 0, true, '') returning id into v_member_id;
  end if;

  insert into public.managers(email, mess_id, role, name, status, joined_at)
  values (v_email, v_mess.id, 'owner', coalesce(v_inv.name,'Manager'), 'active', now())
  on conflict (email) do update set mess_id=excluded.mess_id, role='owner', name=excluded.name, status='active', joined_at=now();

  insert into public.mess_members(mess_id, member_id, user_id, email, display_name, role)
  values (v_mess.id, v_member_id, v_uid, v_email, coalesce(v_inv.name,'Manager'), 'owner')
  on conflict (mess_id, member_id) do update set user_id=excluded.user_id, email=excluded.email, role='owner';

  update public.mess_invites set status='accepted', accepted_at=now() where id=v_inv.id;
  -- expire other pending owner invites for this mess
  update public.mess_invites set status='revoked' where mess_id=v_mess.id and status='pending' and id <> v_inv.id and role='owner';

  return jsonb_build_object('mess_id', v_mess.id, 'mess_name', v_mess.name, 'code', v_mess.code, 'role', 'owner', 'member_id', v_member_id, 'member_name', coalesce(v_inv.name,'Manager'));
end $$;

-- Join a mess: server-side code+password check, returns roster only.
create or replace function public.join_mess(p_code text, p_join_password text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_code text := public.norm_code(p_code);
  v_mess public.messes%rowtype;
  v_hash text;
begin
  select * into v_mess from public.messes where upper(code) = v_code limit 1;
  if v_mess.id is null then raise exception 'We couldn''t find a mess with that Mess ID.'; end if;
  if v_mess.join_password_hash is null then
    raise exception 'This mess is not set up for joining yet.';
  end if;
  v_hash := public.hash_secret(coalesce(p_join_password,''), coalesce(v_mess.join_password_salt,''));
  if v_hash <> v_mess.join_password_hash then
    raise exception 'That join password is not right. Ask your manager.';
  end if;

  return jsonb_build_object(
    'mess_id', v_mess.id,
    'name', v_mess.name,
    'code', v_mess.code,
    'members', (
      select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'active', m.active, 'mobile', m.mobile) order by m.name), '[]'::jsonb)
      from public.members m where m.mess_id = v_mess.id
    )
  );
end $$;

-- Regenerate join password (manager only)
create or replace function public.regenerate_join_password(p_mess_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_join text := public.gen_code(6);
  v_salt text := encode(gen_random_bytes(16),'base64');
begin
  if not public.is_mess_manager(p_mess_id) then raise exception 'Only a manager can do that.'; end if;
  update public.messes
  set join_password_hash = public.hash_secret(v_join, v_salt), join_password_salt = v_salt, updated_at=now()
  where id = p_mess_id;
  return jsonb_build_object('join_password', v_join);
end $$;

-- Rename mess (manager only)
create or replace function public.rename_mess(p_mess_id uuid, p_name text)
returns void language plpgsql security definer set search_path = public as $$
declare v_name text := trim(coalesce(p_name,''));
begin
  if not public.is_mess_manager(p_mess_id) then raise exception 'Only a manager can do that.'; end if;
  if length(v_name) < 2 then raise exception 'Give the house a name with at least 2 characters.'; end if;
  update public.messes set name = v_name, updated_at=now() where id=p_mess_id;
end $$;

-- Invite manager (manager only)
create or replace function public.invite_manager(p_mess_id uuid, p_email text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_email text := public.norm_email(p_email);
  v_token text := encode(gen_random_bytes(24),'hex');
  v_hash text := encode(digest(v_token,'sha256'),'hex');
  v_name text;
begin
  if not public.is_mess_manager(p_mess_id) then raise exception 'Only a manager can do that.'; end if;
  if v_email = '' or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid email address.'; end if;
  if exists (select 1 from public.managers where email=v_email and status='active') then
    raise exception 'That email already manages a mess.';
  end if;
  if exists (select 1 from public.mess_invites where mess_id=p_mess_id and email=v_email and status='pending' and expires_at > now()) then
    raise exception 'An invite is already pending for that email.';
  end if;
  v_name := coalesce((select name from public.managers where email = lower(auth.jwt()->>'email') limit 1), '');
  insert into public.mess_invites(mess_id,email,name,role,token_hash,invited_by,status)
  values (p_mess_id, v_email, '', 'manager', v_hash, v_name, 'pending');
  return jsonb_build_object('email', v_email, 'token', v_token, 'expires_at', now() + interval '24 hours');
end $$;

-- Accept manager invite (authenticated invited user)
create or replace function public.accept_manager_invite(p_token text, p_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_hash text := encode(digest(coalesce(p_token,''), 'sha256'), 'hex');
  v_inv public.mess_invites%rowtype;
  v_mess public.messes%rowtype;
  v_member_id uuid;
  v_uid uuid := auth.uid();
  v_email text := public.norm_email(auth.jwt() ->> 'email');
  v_name text := trim(coalesce(p_name,''));
begin
  if v_uid is null or v_email = '' then raise exception 'Sign in to accept this invite.'; end if;
  if v_name = '' then raise exception 'Enter your name.'; end if;
  select * into v_inv from public.mess_invites where token_hash=v_hash and status='pending' limit 1;
  if v_inv.id is null then raise exception 'This invite link is invalid or has already been used.'; end if;
  if v_inv.expires_at < now() then raise exception 'This invite has expired. Ask for a new one.'; end if;
  if v_inv.email <> v_email then raise exception 'This invite was sent to a different email address.'; end if;
  select * into v_mess from public.messes where id=v_inv.mess_id;
  if v_mess.id is null then raise exception 'This mess no longer exists.'; end if;
  if exists (select 1 from public.managers where email=v_email and status='active' and mess_id <> v_mess.id) then
    raise exception 'That email already manages a mess.';
  end if;

  select id into v_member_id from public.members where mess_id=v_mess.id and lower(name)=lower(v_name) limit 1;
  if v_member_id is null then
    insert into public.members(mess_id,name,rent_share,active,mobile) values (v_mess.id, v_name, 0, true, '') returning id into v_member_id;
  end if;

  insert into public.managers(email,mess_id,role,name,status,joined_at)
  values (v_email, v_mess.id, 'manager', v_name, 'active', now())
  on conflict (email) do update set mess_id=excluded.mess_id, role=case when public.managers.role='owner' then 'owner' else 'manager' end, name=excluded.name, status='active';

  insert into public.mess_members(mess_id,member_id,user_id,email,display_name,role)
  values (v_mess.id, v_member_id, v_uid, v_email, v_name, 'manager')
  on conflict (mess_id, member_id) do update set user_id=excluded.user_id, email=excluded.email, role='manager';

  update public.mess_invites set status='accepted', accepted_at=now(), name=v_name where id=v_inv.id;
  return jsonb_build_object('mess_id', v_mess.id, 'mess_name', v_mess.name, 'code', v_mess.code, 'role', 'manager', 'member_id', v_member_id, 'member_name', v_name);
end $$;

-- Resolve invite token (for app screen; no auth needed to show who it's for)
create or replace function public.get_invite(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_hash text := encode(digest(coalesce(p_token,''),'sha256'),'hex');
  v_inv public.mess_invites%rowtype;
  v_mess public.messes%rowtype;
begin
  select * into v_inv from public.mess_invites where token_hash=v_hash limit 1;
  if v_inv.id is null then raise exception 'This invite link is invalid or has already been used.'; end if;
  if v_inv.status <> 'pending' then raise exception 'This invite link is invalid or has already been used.'; end if;
  if v_inv.expires_at < now() then raise exception 'This invite has expired. Ask for a new one.'; end if;
  select * into v_mess from public.messes where id=v_inv.mess_id;
  return jsonb_build_object('kind', v_inv.role, 'mess_id', v_mess.id, 'mess_name', v_mess.name, 'email', v_inv.email, 'name', v_inv.name, 'invited_by', v_inv.invited_by, 'expires_at', v_inv.expires_at);
end $$;

grant execute on function public.begin_create_mess(text,text,text) to anon, authenticated;
grant execute on function public.complete_create_mess(text) to authenticated;
grant execute on function public.join_mess(text,text) to anon, authenticated;
grant execute on function public.regenerate_join_password(uuid) to authenticated;
grant execute on function public.rename_mess(uuid,text) to authenticated;
grant execute on function public.invite_manager(uuid,text) to authenticated;
grant execute on function public.accept_manager_invite(text,text) to authenticated;
grant execute on function public.get_invite(text) to anon, authenticated;

commit;
