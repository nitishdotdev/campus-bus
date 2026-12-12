-- Account and college detail pages filter by entity and show newest events first.
CREATE INDEX audit_events_entity_history_idx
  ON audit_events (entity, entity_id, created_at DESC, id DESC);
