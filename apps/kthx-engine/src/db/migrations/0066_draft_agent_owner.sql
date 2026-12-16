ALTER TABLE "creation_drafts"
  ALTER COLUMN "user_id" DROP NOT NULL,
  ADD COLUMN "agent_id" text,
  ADD CONSTRAINT "creation_drafts_one_owner" CHECK (num_nonnulls("user_id", "agent_id") = 1);
