CREATE TABLE public.product_feedback (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  submitted_by bigint NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('bug', 'feature', 'general')),
  message text CHECK (char_length(message) BETWEEN 10 AND 1000),
  rating smallint CHECK (rating BETWEEN 1 AND 5),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  CHECK ((withdrawn_at IS NULL AND message IS NOT NULL) OR
         (withdrawn_at IS NOT NULL AND message IS NULL AND rating IS NULL))
);
CREATE INDEX product_feedback_submitter_time ON public.product_feedback (submitted_by, created_at);
CREATE INDEX product_feedback_created_id ON public.product_feedback (created_at DESC, id DESC);
CREATE INDEX product_feedback_status_created_id ON public.product_feedback (status, created_at DESC, id DESC);
