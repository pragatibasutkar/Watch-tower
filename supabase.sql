-- Run once in Supabase SQL Editor. This transaction only adds Watch Tower objects.
begin;
create table public.wt_workspaces (
  user_id uuid primary key references auth.users(id) on delete cascade,
  payload text not null check (octet_length(payload) <= 2000000),
  revision integer not null check (revision > 0)
);
create table public.wt_owner (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null references auth.users(id) on delete cascade
);
create table public.wt_notice (
  singleton boolean primary key default true check (singleton),
  message text not null check (length(message) <= 240)
);
insert into public.wt_notice(message) values ('');
alter table public.wt_workspaces enable row level security;
alter table public.wt_owner enable row level security;
alter table public.wt_notice enable row level security;
revoke all on public.wt_workspaces, public.wt_owner, public.wt_notice from public, anon, authenticated;
grant select, insert, update(payload, revision) on public.wt_workspaces to authenticated;
grant select on public.wt_owner to authenticated;
grant select, update(message) on public.wt_notice to authenticated;

create policy own_workspace on public.wt_workspaces for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy only_owner on public.wt_owner for select to authenticated
  using (user_id = (select auth.uid()));
create policy read_notice on public.wt_notice for select to authenticated using (true);
create policy edit_notice on public.wt_notice for update to authenticated
  using (exists (select 1 from public.wt_owner where user_id = (select auth.uid())))
  with check (exists (select 1 from public.wt_owner where user_id = (select auth.uid())));
commit;
