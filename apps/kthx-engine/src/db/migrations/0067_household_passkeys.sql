ALTER TYPE webauthn_purpose ADD VALUE IF NOT EXISTS 'invite_enrol';
--> statement-breakpoint
ALTER TABLE users
  ADD COLUMN person_id text,
  ADD COLUMN login text,
  ADD COLUMN role text NOT NULL DEFAULT 'member',
  ADD COLUMN is_owner boolean NOT NULL DEFAULT false,
  ADD COLUMN disabled_at timestamptz;
--> statement-breakpoint
UPDATE users
SET is_owner = true,
    role = 'admin',
    login = lower(btrim(owner_login))
WHERE owner_login IS NOT NULL;
--> statement-breakpoint
ALTER TABLE users
  ADD CONSTRAINT users_person_id_unique UNIQUE (person_id),
  ADD CONSTRAINT users_login_unique UNIQUE (login),
  ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'member'));
--> statement-breakpoint
CREATE TABLE member_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  person_id text NOT NULL,
  login text NOT NULL,
  display_name text NOT NULL,
  role text NOT NULL DEFAULT 'member',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT member_invites_role_check CHECK (role IN ('admin', 'member'))
);
