CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- One row per notification. Postgres is the source of truth for status;
-- Kafka only carries "notification <id> is ready to send" events.
CREATE TABLE IF NOT EXISTS notifications (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE,
  recipient       text NOT NULL,
  subject         text NOT NULL,
  body            text NOT NULL,
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  attempts        int NOT NULL DEFAULT 0,
  last_error      text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz,  -- NULL = the relay still has to publish it to Kafka
  lease_until     timestamptz,  -- while 'sending': after this, the worker is presumed dead
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);

CREATE INDEX IF NOT EXISTS notifications_to_publish
  ON notifications (next_attempt_at)
  WHERE status = 'pending' AND published_at IS NULL;

CREATE INDEX IF NOT EXISTS notifications_leases
  ON notifications (lease_until)
  WHERE status = 'sending';
