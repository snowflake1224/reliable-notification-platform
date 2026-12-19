CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED')),
  idempotency_key TEXT NOT NULL UNIQUE,
  attempts INT NOT NULL DEFAULT 0,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Used by the worker later to find due PENDING rows.
CREATE INDEX IF NOT EXISTS idx_notifications_pending
  ON notifications (next_retry_at)
  WHERE status = 'PENDING';

-- Short description:
-- One notifications table. Stores the email payload, status, idempotency key,
-- attempt count and retry time. Unique key prevents duplicate client keys.
-- Partial index helps the worker find PENDING jobs later.

