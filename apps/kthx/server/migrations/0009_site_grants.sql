create table if not exists site_grants (
  site text not null,
  subject text not null,
  role text not null check (role in ('viewer', 'editor', 'admin')),
  granted_by text not null,
  created_at timestamptz(3) not null default now(),
  primary key (site, subject)
);

create index if not exists site_grants_subject_idx on site_grants (subject, site);

create table if not exists site_tokens (
  id text primary key,
  subject text not null,
  token_hash text not null unique,
  allowed_sites jsonb,
  max_role text not null check (max_role in ('viewer', 'editor', 'admin')),
  created_by text not null,
  expires_at timestamptz(3) not null,
  revoked_at timestamptz(3),
  created_at timestamptz(3) not null default now()
);

create index if not exists site_tokens_subject_idx on site_tokens (subject, created_at desc);
