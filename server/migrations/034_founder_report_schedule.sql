-- Stores only the most recent reporting cutoff, never a personal or stale report snapshot.
CREATE TABLE public.founder_report_schedule (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  through_date DATE NOT NULL,
  scheduled_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp()
);
