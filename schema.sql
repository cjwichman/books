-- Books table. Run once in the Supabase SQL editor.
-- One row per book per user. Row-level security limits every query to the signed-in user's rows.

create table if not exists public.books (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title       text not null,
  author      text,
  cover_url   text,
  source      text,            -- openlibrary | googlebooks | manual
  source_id   text,
  shelf       text not null default 'tbr' check (shelf in ('tbr', 'reading', 'read', 'dnf')),
  started     date,
  finished    date,
  rating      numeric(2,1) check (rating is null or (rating >= 0.5 and rating <= 5 and rating * 2 = floor(rating * 2))),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted     boolean not null default false   -- soft delete, so a removal reaches every device
);

create index if not exists books_user_idx on public.books (user_id);

alter table public.books enable row level security;

drop policy if exists "own rows: select" on public.books;
drop policy if exists "own rows: insert" on public.books;
drop policy if exists "own rows: update" on public.books;
drop policy if exists "own rows: delete" on public.books;

create policy "own rows: select" on public.books for select to authenticated using (auth.uid() = user_id);
create policy "own rows: insert" on public.books for insert to authenticated with check (auth.uid() = user_id);
create policy "own rows: update" on public.books for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own rows: delete" on public.books for delete to authenticated using (auth.uid() = user_id);

-- Data API access for signed-in users only. Anonymous visitors get nothing.
revoke all on public.books from anon;
grant select, insert, update, delete on public.books to authenticated;
