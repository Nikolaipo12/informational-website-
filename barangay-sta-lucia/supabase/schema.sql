/* ============================================================
   Barangay Sta. Lucia — Supabase schema, security, and realtime
   ------------------------------------------------------------
   Run this entire file once in the Supabase SQL Editor
   (Dashboard → SQL Editor → New query → paste → Run).

   It creates:
     profiles             resident/admin accounts
     service_requests     barangay service requests
     concerns             complaints and suggestions
     announcements        public announcements
     notifications        admin/resident alerts
     notification_reads   per-user read/unread state
     activity_logs        registration and submission history

   It also installs Row Level Security, triggers that create
   notifications/activity records, and realtime publication.

   Safe to run more than once: objects are created only when
   missing and policies are replaced.
   ============================================================ */

begin;

create extension if not exists pgcrypto;

/* ---------- Reference numbers ---------- */

create sequence if not exists public.bsl_reference_seq start with 10001;

create or replace function public.next_reference(prefix text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  seq_value bigint;
  year_part text;
begin
  seq_value := nextval('public.bsl_reference_seq');
  year_part := to_char(now(), 'YY');
  return upper(prefix) || '-' || year_part || '-' || seq_value::text;
end;
$$;

grant execute on function public.next_reference(text) to authenticated;

/* ---------- Tables ---------- */

create table if not exists public.profiles (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid unique references auth.users(id) on delete cascade,
  first_name text not null default '',
  last_name text not null default '',
  email text not null,
  phone text not null default '',
  address text not null default '',
  role text not null default 'resident' check (role in ('resident', 'admin')),
  is_legacy boolean not null default false,
  legacy_id text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_email_key unique (email),
  constraint profiles_email_lowercase check (email = lower(email))
);

create table if not exists public.service_requests (
  id uuid primary key default gen_random_uuid(),
  reference_no text not null unique default public.next_reference('REQ'),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null,
  purpose text not null,
  contact_number text not null default '',
  address text not null default '',
  status text not null default 'Pending'
    check (status in ('Pending', 'Under Review', 'Approved', 'In Progress', 'Processing', 'Ready for Pickup', 'Completed', 'Resolved', 'Rejected')),
  admin_response text not null default '',
  legacy_id text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.concerns (
  id uuid primary key default gen_random_uuid(),
  reference_no text not null unique default public.next_reference('CON'),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null,
  contact text not null default '',
  category text not null,
  subject text not null,
  message text not null,
  status text not null default 'Open'
    check (status in ('Open', 'Under Review', 'In Review', 'Approved', 'In Progress', 'Resolved', 'Closed', 'Rejected')),
  response text not null default '',
  legacy_id text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  category text not null check (category in ('General', 'Events', 'Services', 'Emergency', 'Community')),
  body text not null,
  published_at date not null,
  author_id uuid references public.profiles(id) on delete set null,
  author_name text not null default 'Barangay Office',
  legacy_id text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  audience text not null check (audience in ('admin', 'resident')),
  recipient_id uuid references public.profiles(id) on delete cascade,
  type text not null,
  title text not null,
  body text not null default '',
  record_type text,
  record_id uuid,
  created_at timestamptz not null default now(),
  constraint notifications_recipient_check check (
    (audience = 'admin' and recipient_id is null)
    or (audience = 'resident' and recipient_id is not null)
  )
);

-- A row normally marks a notification as read. The app also writes a sentinel
-- read_at value of 1970-01-01T00:00:00Z to dismiss a notification from that
-- admin's panel without deleting the notification for other administrators.
create table if not exists public.notification_reads (
  notification_id uuid not null references public.notifications(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (notification_id, user_id)
);

create table if not exists public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id) on delete set null,
  actor_name text not null default 'System',
  action text not null,
  entity_type text not null,
  entity_id uuid,
  description text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists service_requests_user_id_idx on public.service_requests (user_id, created_at desc);
create index if not exists concerns_user_id_idx on public.concerns (user_id, created_at desc);
create index if not exists notifications_audience_idx on public.notifications (audience, created_at desc);
create index if not exists notifications_recipient_idx on public.notifications (recipient_id, created_at desc);
create index if not exists activity_logs_created_idx on public.activity_logs (created_at desc);

/* ---------- Helpers ---------- */

create or replace function public.set_updated_at()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.current_profile_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select id from public.profiles where auth_user_id = auth.uid() limit 1;
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where auth_user_id = auth.uid() and role = 'admin'
  );
$$;

grant execute on function public.current_profile_id() to authenticated;
grant execute on function public.is_admin() to authenticated;

/* ---------- Profile creation / linking ---------- */

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  new_profile_id uuid;
  display_first text;
  display_last text;
  display_name text;
begin
  display_first := coalesce(
    nullif(trim(new.raw_user_meta_data->>'first_name'), ''),
    split_part(coalesce(new.email, 'resident'), '@', 1)
  );
  display_last := coalesce(nullif(trim(new.raw_user_meta_data->>'last_name'), ''), '');
  display_name := trim(display_first || ' ' || display_last);

  insert into public.profiles (
    auth_user_id, first_name, last_name, email, phone, address, role, is_legacy, created_at
  )
  values (
    new.id,
    display_first,
    display_last,
    lower(coalesce(new.email, '')),
    coalesce(new.raw_user_meta_data->>'phone', ''),
    coalesce(new.raw_user_meta_data->>'address', ''),
    'resident',
    false,
    coalesce(new.created_at, now())
  )
  on conflict (email) do update
    set auth_user_id = excluded.auth_user_id,
        first_name = excluded.first_name,
        last_name = excluded.last_name,
        phone = excluded.phone,
        address = excluded.address,
        is_legacy = false,
        updated_at = now()
  returning id into new_profile_id;

  insert into public.notifications (audience, type, title, body, record_type, record_id)
  values (
    'admin',
    'registration',
    'New resident registered',
    display_name || ' created a resident account.',
    'profile',
    new_profile_id
  );

  insert into public.activity_logs (actor_id, actor_name, action, entity_type, entity_id, description)
  values (
    new_profile_id,
    display_name,
    'registered',
    'profile',
    new_profile_id,
    'New resident account created.'
  );

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

/* Repairs a missing profile for an already-authenticated user. */
create or replace function public.ensure_my_profile()
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  profile_row public.profiles;
  display_first text;
  display_last text;
begin
  select * into profile_row
  from public.profiles
  where auth_user_id = auth.uid()
  limit 1;

  if found then
    return profile_row;
  end if;

  select
    coalesce(nullif(trim(au.raw_user_meta_data->>'first_name'), ''), split_part(coalesce(au.email, 'resident'), '@', 1)),
    coalesce(nullif(trim(au.raw_user_meta_data->>'last_name'), ''), '')
  into display_first, display_last
  from auth.users au
  where au.id = auth.uid();

  insert into public.profiles (auth_user_id, first_name, last_name, email, phone, address, role, is_legacy)
  select
    au.id,
    display_first,
    display_last,
    lower(coalesce(au.email, '')),
    coalesce(au.raw_user_meta_data->>'phone', ''),
    coalesce(au.raw_user_meta_data->>'address', ''),
    'resident',
    false
  from auth.users au
  where au.id = auth.uid()
  on conflict (email) do update
    set auth_user_id = excluded.auth_user_id,
        is_legacy = false,
        updated_at = now()
  returning * into profile_row;

  return profile_row;
end;
$$;

grant execute on function public.ensure_my_profile() to authenticated;

/* ---------- Guard: never remove the last administrator ---------- */

create or replace function public.protect_last_admin()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.role = 'admin' and new.role <> 'admin' then
    if (select count(*) from public.profiles where role = 'admin') <= 1 then
      raise exception 'At least one administrator is required.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists protect_last_admin_trigger on public.profiles;
create trigger protect_last_admin_trigger
  before update of role on public.profiles
  for each row execute function public.protect_last_admin();

/* ---------- Updated-at triggers ---------- */

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists service_requests_set_updated_at on public.service_requests;
create trigger service_requests_set_updated_at
  before update on public.service_requests
  for each row execute function public.set_updated_at();

drop trigger if exists concerns_set_updated_at on public.concerns;
create trigger concerns_set_updated_at
  before update on public.concerns
  for each row execute function public.set_updated_at();

drop trigger if exists announcements_set_updated_at on public.announcements;
create trigger announcements_set_updated_at
  before update on public.announcements
  for each row execute function public.set_updated_at();

/* ---------- Request / concern notification + activity triggers ---------- */

create or replace function public.after_request_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  resident_name text;
begin
  select trim(first_name || ' ' || last_name) into resident_name
  from public.profiles where id = new.user_id;

  insert into public.notifications (audience, type, title, body, record_type, record_id)
  values (
    'admin',
    'request',
    'New service request',
    coalesce(resident_name, 'A resident') || ' requested ' || new.type || '.',
    'service_request',
    new.id
  );

  insert into public.activity_logs (actor_id, actor_name, action, entity_type, entity_id, description)
  values (
    new.user_id,
    coalesce(resident_name, 'Resident'),
    'request_submitted',
    'service_request',
    new.id,
    coalesce(resident_name, 'A resident') || ' submitted ' || new.type || ' (' || new.reference_no || ').'
  );

  return new;
end;
$$;

drop trigger if exists after_request_insert_trigger on public.service_requests;
create trigger after_request_insert_trigger
  after insert on public.service_requests
  for each row execute function public.after_request_insert();

create or replace function public.after_request_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  resident_name text;
  actor_name text;
begin
  select trim(first_name || ' ' || last_name) into resident_name
  from public.profiles where id = new.user_id;

  if new.status is distinct from old.status then
    select trim(first_name || ' ' || last_name) into actor_name
    from public.profiles where auth_user_id = auth.uid();

    insert into public.notifications (audience, recipient_id, type, title, body, record_type, record_id)
    values (
      'resident',
      new.user_id,
      'status_update',
      'Service request status updated',
      'Your request ' || new.reference_no || ' is now ' || new.status || '.',
      'service_request',
      new.id
    );

    insert into public.activity_logs (actor_id, actor_name, action, entity_type, entity_id, description)
    values (
      public.current_profile_id(),
      coalesce(actor_name, 'Barangay Office'),
      'request_status_changed',
      'service_request',
      new.id,
      'Service request ' || new.reference_no || ' changed from ' || old.status || ' to ' || new.status || '.'
    );
  end if;

  return new;
end;
$$;

drop trigger if exists after_request_update_trigger on public.service_requests;
create trigger after_request_update_trigger
  after update on public.service_requests
  for each row execute function public.after_request_update();

create or replace function public.after_request_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  resident_name text;
  actor_name text;
begin
  select trim(first_name || ' ' || last_name) into resident_name
  from public.profiles where id = old.user_id;

  select trim(first_name || ' ' || last_name) into actor_name
  from public.profiles where auth_user_id = auth.uid();

  insert into public.activity_logs (actor_id, actor_name, action, entity_type, entity_id, description)
  values (
    public.current_profile_id(),
    coalesce(actor_name, resident_name, 'System'),
    'request_deleted',
    'service_request',
    old.id,
    'Service request ' || old.reference_no || ' was deleted.'
  );

  return old;
end;
$$;

drop trigger if exists after_request_delete_trigger on public.service_requests;
create trigger after_request_delete_trigger
  after delete on public.service_requests
  for each row execute function public.after_request_delete();

create or replace function public.after_concern_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  resident_name text;
begin
  select trim(first_name || ' ' || last_name) into resident_name
  from public.profiles where id = new.user_id;

  insert into public.notifications (audience, type, title, body, record_type, record_id)
  values (
    'admin',
    'concern',
    'New concern submitted',
    coalesce(resident_name, new.name, 'A resident') || ' submitted: ' || new.subject || '.',
    'concern',
    new.id
  );

  insert into public.activity_logs (actor_id, actor_name, action, entity_type, entity_id, description)
  values (
    new.user_id,
    coalesce(resident_name, new.name, 'Resident'),
    'concern_submitted',
    'concern',
    new.id,
    coalesce(resident_name, new.name, 'A resident') || ' submitted a ' || new.category || ': ' || new.subject || ' (' || new.reference_no || ').'
  );

  return new;
end;
$$;

drop trigger if exists after_concern_insert_trigger on public.concerns;
create trigger after_concern_insert_trigger
  after insert on public.concerns
  for each row execute function public.after_concern_insert();

create or replace function public.after_concern_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_name text;
begin
  if new.status is distinct from old.status or new.response is distinct from old.response then
    select trim(first_name || ' ' || last_name) into actor_name
    from public.profiles where auth_user_id = auth.uid();

    insert into public.notifications (audience, recipient_id, type, title, body, record_type, record_id)
    values (
      'resident',
      new.user_id,
      'status_update',
      'Concern updated',
      'Your concern ' || new.reference_no || ' is now ' || new.status || '.',
      'concern',
      new.id
    );

    insert into public.activity_logs (actor_id, actor_name, action, entity_type, entity_id, description)
    values (
      public.current_profile_id(),
      coalesce(actor_name, 'Barangay Office'),
      'concern_updated',
      'concern',
      new.id,
      'Concern ' || new.reference_no || ' was updated to ' || new.status || '.'
    );
  end if;

  return new;
end;
$$;

drop trigger if exists after_concern_update_trigger on public.concerns;
create trigger after_concern_update_trigger
  after update on public.concerns
  for each row execute function public.after_concern_update();

create or replace function public.after_concern_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  resident_name text;
  actor_name text;
begin
  select trim(first_name || ' ' || last_name) into resident_name
  from public.profiles where id = old.user_id;

  select trim(first_name || ' ' || last_name) into actor_name
  from public.profiles where auth_user_id = auth.uid();

  insert into public.activity_logs (actor_id, actor_name, action, entity_type, entity_id, description)
  values (
    public.current_profile_id(),
    coalesce(actor_name, resident_name, 'System'),
    'concern_deleted',
    'concern',
    old.id,
    'Concern ' || old.reference_no || ' was deleted.'
  );

  return old;
end;
$$;

drop trigger if exists after_concern_delete_trigger on public.concerns;
create trigger after_concern_delete_trigger
  after delete on public.concerns
  for each row execute function public.after_concern_delete();

/* ---------- Announcement activity triggers ---------- */

create or replace function public.after_announcement_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_name text;
begin
  select trim(first_name || ' ' || last_name) into actor_name
  from public.profiles where auth_user_id = auth.uid();

  insert into public.activity_logs (actor_id, actor_name, action, entity_type, entity_id, description)
  values (
    public.current_profile_id(),
    coalesce(actor_name, 'Barangay Office'),
    lower(tg_op),
    'announcement',
    case when tg_op = 'DELETE' then old.id else new.id end,
    case
      when tg_op = 'INSERT' then 'Announcement published: ' || new.title || '.'
      when tg_op = 'UPDATE' then 'Announcement updated: ' || new.title || '.'
      else 'Announcement deleted: ' || old.title || '.'
    end
  );

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists after_announcement_insert on public.announcements;
create trigger after_announcement_insert
  after insert on public.announcements
  for each row execute function public.after_announcement_write();

drop trigger if exists after_announcement_update on public.announcements;
create trigger after_announcement_update
  after update on public.announcements
  for each row execute function public.after_announcement_write();

drop trigger if exists after_announcement_delete on public.announcements;
create trigger after_announcement_delete
  after delete on public.announcements
  for each row execute function public.after_announcement_write();

/* ---------- Row Level Security ---------- */

alter table public.profiles enable row level security;
alter table public.service_requests enable row level security;
alter table public.concerns enable row level security;
alter table public.announcements enable row level security;
alter table public.notifications enable row level security;
alter table public.notification_reads enable row level security;
alter table public.activity_logs enable row level security;

drop policy if exists "profiles read own or admin" on public.profiles;
create policy "profiles read own or admin"
  on public.profiles for select
  to authenticated
  using (auth_user_id = auth.uid() or public.is_admin());

drop policy if exists "profiles admin insert" on public.profiles;
create policy "profiles admin insert"
  on public.profiles for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists "profiles admin update" on public.profiles;
create policy "profiles admin update"
  on public.profiles for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "requests read own or admin" on public.service_requests;
create policy "requests read own or admin"
  on public.service_requests for select
  to authenticated
  using (user_id = public.current_profile_id() or public.is_admin());

drop policy if exists "requests resident insert" on public.service_requests;
create policy "requests resident insert"
  on public.service_requests for insert
  to authenticated
  with check (user_id = public.current_profile_id() and status = 'Pending');

drop policy if exists "requests admin insert" on public.service_requests;
create policy "requests admin insert"
  on public.service_requests for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists "requests admin update" on public.service_requests;
create policy "requests admin update"
  on public.service_requests for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "requests cancel own pending" on public.service_requests;
create policy "requests cancel own pending"
  on public.service_requests for delete
  to authenticated
  using (user_id = public.current_profile_id() and status = 'Pending');

drop policy if exists "requests admin delete" on public.service_requests;
create policy "requests admin delete"
  on public.service_requests for delete
  to authenticated
  using (public.is_admin());

drop policy if exists "concerns read own or admin" on public.concerns;
create policy "concerns read own or admin"
  on public.concerns for select
  to authenticated
  using (user_id = public.current_profile_id() or public.is_admin());

drop policy if exists "concerns resident insert" on public.concerns;
create policy "concerns resident insert"
  on public.concerns for insert
  to authenticated
  with check (user_id = public.current_profile_id() and status = 'Open');

drop policy if exists "concerns admin insert" on public.concerns;
create policy "concerns admin insert"
  on public.concerns for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists "concerns admin update" on public.concerns;
create policy "concerns admin update"
  on public.concerns for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "concerns cancel own open" on public.concerns;
create policy "concerns cancel own open"
  on public.concerns for delete
  to authenticated
  using (user_id = public.current_profile_id() and status = 'Open');

drop policy if exists "concerns admin delete" on public.concerns;
create policy "concerns admin delete"
  on public.concerns for delete
  to authenticated
  using (public.is_admin());

drop policy if exists "announcements public read" on public.announcements;
create policy "announcements public read"
  on public.announcements for select
  to anon, authenticated
  using (true);

drop policy if exists "announcements admin insert" on public.announcements;
create policy "announcements admin insert"
  on public.announcements for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists "announcements admin update" on public.announcements;
create policy "announcements admin update"
  on public.announcements for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "announcements admin delete" on public.announcements;
create policy "announcements admin delete"
  on public.announcements for delete
  to authenticated
  using (public.is_admin());

drop policy if exists "notifications admin or own" on public.notifications;
create policy "notifications admin or own"
  on public.notifications for select
  to authenticated
  using (
    (audience = 'admin' and public.is_admin())
    or (audience = 'resident' and recipient_id = public.current_profile_id())
  );

drop policy if exists "notifications admin insert" on public.notifications;
create policy "notifications admin insert"
  on public.notifications for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists "notification reads own" on public.notification_reads;
create policy "notification reads own"
  on public.notification_reads for select
  to authenticated
  using (user_id = public.current_profile_id());

drop policy if exists "notification reads insert own" on public.notification_reads;
create policy "notification reads insert own"
  on public.notification_reads for insert
  to authenticated
  with check (user_id = public.current_profile_id());

drop policy if exists "notification reads update own" on public.notification_reads;
create policy "notification reads update own"
  on public.notification_reads for update
  to authenticated
  using (user_id = public.current_profile_id())
  with check (user_id = public.current_profile_id());

drop policy if exists "notification reads delete own" on public.notification_reads;
create policy "notification reads delete own"
  on public.notification_reads for delete
  to authenticated
  using (user_id = public.current_profile_id());

drop policy if exists "activity logs admin read" on public.activity_logs;
create policy "activity logs admin read"
  on public.activity_logs for select
  to authenticated
  using (public.is_admin());

/* ---------- Grants ---------- */

grant usage on schema public to anon, authenticated;

grant select on public.announcements to anon;
grant select, insert, update, delete on public.announcements to authenticated;

grant select, insert, update, delete on public.profiles to authenticated;
grant select, insert, update, delete on public.service_requests to authenticated;
grant select, insert, update, delete on public.concerns to authenticated;
grant select, insert, update, delete on public.notifications to authenticated;
grant select, insert, update, delete on public.notification_reads to authenticated;
grant select on public.activity_logs to authenticated;
grant usage, select on sequence public.bsl_reference_seq to authenticated;

/* ---------- Realtime ---------- */

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end;
$$;

alter table public.profiles replica identity full;
alter table public.service_requests replica identity full;
alter table public.concerns replica identity full;
alter table public.announcements replica identity full;
alter table public.notifications replica identity full;
alter table public.notification_reads replica identity full;
alter table public.activity_logs replica identity full;

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'profiles', 'service_requests', 'concerns', 'announcements',
    'notifications', 'notification_reads', 'activity_logs'
  ]
  loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = table_name
    ) then
      execute format('alter publication supabase_realtime add table public.%I', table_name);
    end if;
  end loop;
end;
$$;

/* ---------- Seed data ---------- */

insert into public.profiles (
  first_name, last_name, email, phone, address, role, is_legacy, legacy_id
)
values (
  'Nikkolai',
  'Pabalate',
  'nikkolai@gmail.com',
  '09935503423',
  'Barangay Sta. Lucia, Santa Ana, Pampanga',
  'admin',
  true,
  'local_default_admin'
)
on conflict (email) do nothing;

insert into public.announcements (
  id, title, category, published_at, body, author_name, legacy_id, created_at, updated_at
)
values
  (
    '00000000-0000-4000-8000-000000000001',
    'Heavy Rain Advisory',
    'Emergency',
    '2026-08-10',
    'Residents are advised to secure important documents and stay updated on emergency announcements due to expected heavy rains.',
    'Barangay Office',
    'seed_1',
    '2026-08-10T08:00:00.000Z',
    '2026-08-10T08:00:00.000Z'
  ),
  (
    '00000000-0000-4000-8000-000000000002',
    'Community Clean-Up Day',
    'Events',
    '2026-08-05',
    'Join barangay volunteers on Saturday for a community clean-up and tree planting activity starting at 8:00 AM.',
    'Barangay Office',
    'seed_2',
    '2026-08-05T08:00:00.000Z',
    '2026-08-05T08:00:00.000Z'
  ),
  (
    '00000000-0000-4000-8000-000000000003',
    'Certificate Request Schedule',
    'Services',
    '2026-08-02',
    'Available services include certificate of residency, indigency, and barangay clearance. Requests are processed within 1–2 working days.',
    'Barangay Office',
    'seed_3',
    '2026-08-02T08:00:00.000Z',
    '2026-08-02T08:00:00.000Z'
  ),
  (
    '00000000-0000-4000-8000-000000000004',
    'Barangay Office Hours Update',
    'General',
    '2026-07-28',
    'The office is open Monday to Friday from 8:00 AM to 5:00 PM. Please visit for valid IDs and barangay certifications.',
    'Barangay Office',
    'seed_4',
    '2026-07-28T08:00:00.000Z',
    '2026-07-28T08:00:00.000Z'
  ),
  (
    '00000000-0000-4000-8000-000000000005',
    'Barangay Health Fair',
    'Community',
    '2026-07-18',
    'Health services, immunizations, and consultations will be available for residents at the barangay hall on August 22.',
    'Barangay Office',
    'seed_5',
    '2026-07-18T08:00:00.000Z',
    '2026-07-18T08:00:00.000Z'
  )
on conflict (id) do nothing;

commit;
