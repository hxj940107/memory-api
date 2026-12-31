-- Synthetic substrate for isolated PostgreSQL acceptance only.
create role anon;
create role authenticated;
create role service_role;

create table public.conversations (
  conversation_id text primary key, user_id text, title text
);
create table public.messages (
  id uuid primary key default gen_random_uuid(), user_id text, conversation_id text, role text,
  content text, metadata jsonb, created_at timestamptz not null default now()
);
create table public.moment_entries (
  id uuid primary key default gen_random_uuid(), user_id text not null, author text not null,
  text text not null, image_key text, likes integer not null default 0,
  created_at timestamptz not null default now()
);
create table public.moment_comments (
  id uuid primary key default gen_random_uuid(), moment_id uuid not null references public.moment_entries on delete cascade,
  user_id text not null, author_type text not null, author_name text not null, content text not null,
  parent_id uuid, created_at timestamptz not null default now()
);
