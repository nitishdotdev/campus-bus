CREATE TABLE analytics_exclusions (
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('test','demo','synthetic','smoke','internal')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE analytics_exclusion_audit (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subject_account_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_account_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  previous_reason TEXT CHECK (previous_reason IN ('test','demo','synthetic','smoke','internal')),
  new_reason TEXT CHECK (new_reason IN ('test','demo','synthetic','smoke','internal')),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (previous_reason IS DISTINCT FROM new_reason)
);
CREATE INDEX analytics_exclusion_audit_subject_time_idx
  ON analytics_exclusion_audit (subject_account_id, changed_at DESC);
