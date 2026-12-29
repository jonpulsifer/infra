create table radio_folly_blobs (
  access_epoch text not null,
  digest text not null,
  audio bytea not null check (octet_length(audio) between 1 and 2097152),
  primary key (access_epoch, digest),
  check (digest = encode(sha256(audio), 'hex'))
);

create table radio_folly_revisions (
  access_epoch text not null,
  revision integer not null check (revision > 0),
  at timestamptz(3) not null default clock_timestamp(),
  program json not null check (octet_length(program::text) <= 65536),
  primary key (access_epoch, revision)
);

create function radio_folly_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'Radio Folly publications are append-only';
end;
$$;

create trigger immutable_radio_revisions before update or delete on radio_folly_revisions
  for each row execute function radio_folly_immutable();
create trigger immutable_radio_blobs before update or delete on radio_folly_blobs
  for each row execute function radio_folly_immutable();
