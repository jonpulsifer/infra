CREATE TABLE github_pull_states (
  repository_id uuid NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  number integer NOT NULL,
  state text NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (repository_id, number)
);
