CREATE TABLE analytics_eligibility (
 user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 attested_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 expires_at TIMESTAMPTZ NOT NULL,
 CHECK (isfinite(attested_at) AND isfinite(expires_at) AND expires_at > attested_at)
);
CREATE TABLE analytics_consents (
 user_id BIGINT PRIMARY KEY REFERENCES analytics_eligibility(user_id) ON DELETE CASCADE,
 grant_id BIGINT GENERATED ALWAYS AS IDENTITY,
 purpose_version SMALLINT NOT NULL CHECK (purpose_version > 0),
 granted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 UNIQUE (user_id, grant_id)
);
ALTER TABLE meaningful_activity_days ADD COLUMN grant_id BIGINT;
ALTER TABLE meaningful_activity_days ADD CONSTRAINT meaningful_activity_consent_fk
 FOREIGN KEY (user_id, grant_id) REFERENCES analytics_consents(user_id, grant_id) ON DELETE CASCADE;
