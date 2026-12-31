create table public.permits (
	id uuid primary key default gen_random_uuid(),
	user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
	title text not null,
	schedule_date date not null,
	time_slot text not null,
	status text not null default 'PENDING'
		check (status in ('PENDING', 'ACTIVE', 'USED', 'CANCELED')),
	qr_token text not null unique default ('NUSUK-' || gen_random_uuid()::text),
	created_at timestamptz not null default now()
);

create index permits_user_id_created_at_idx
	on public.permits (user_id, created_at desc);

alter table public.permits enable row level security;

revoke all on table public.permits from anon, authenticated;
grant select, insert, update (status) on public.permits to authenticated;
grant select, insert, update on public.permits to service_role;

create policy "jamaah dapat melihat izin sendiri"
	on public.permits for select to authenticated
	using ((select auth.uid()) = user_id);

create policy "jamaah dapat membuat izin sendiri"
	on public.permits for insert to authenticated
	with check (
		(select auth.uid()) = user_id
		and status = 'PENDING'
	);

create policy "jamaah dapat membatalkan izin sendiri"
	on public.permits for update to authenticated
	using (
		(select auth.uid()) = user_id
		and status in ('PENDING', 'ACTIVE')
	)
	with check (
		(select auth.uid()) = user_id
		and status = 'CANCELED'
	);
