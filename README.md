# Reliable Notification Platform

An email notification service. Clients `POST` a notification and get `202 Accepted` right away;
the email is sent in the background through Kafka, with retries, a dead-letter topic, and no
duplicate sends when requests or Kafka messages are repeated.

```
client ──► Nginx ──► API ×2 ──► PostgreSQL (notifications table = source of truth)
                                    │  ▲
                              relay │  │ claim / mark sent / schedule retry
                                    ▼  │
                         Kafka topic "notifications" (12 partitions, key = recipient)
                                    │
                       consumer group "email-workers": worker ×3 ──► SMTP (Mailpit)
                                    │
                         failed after 5 attempts ──► Kafka topic "notifications.dlq"
```

## How a notification moves

1. **API** (`src/api/app.ts`) validates the request and inserts one row with status `pending`.
   It does not talk to Kafka, so a Kafka outage never fails a request.
2. **Relay** (`src/relay/relay.ts`) picks up rows that are due and not yet published, sends them to
   Kafka, and marks them published, all inside one database transaction.
3. **Kafka** keeps the events. Messages are keyed by recipient, so one recipient's emails land on the
   same partition. The 12 partitions are split across the workers, and each worker processes up
   to 4 of its partitions at the same time.
4. **Worker** (`src/worker/worker.ts`) claims the row (`pending` → `sending`), sends the email, then
   marks it `sent`, schedules a retry, or marks it `failed` and publishes it to the DLQ topic.

Status lives only in Postgres. Kafka carries just `{ "id": ... }`.

## The interesting parts

**Idempotent API.** `Idempotency-Key` is a unique column. `INSERT ... ON CONFLICT DO NOTHING` decides
the race in the database: 50 identical requests at once create exactly one row (one `202`, 49 `200`
replays). The same key with a different body is a `409`.

**Why a relay instead of producing to Kafka from the API?** Writing to Postgres and Kafka in one
request is two systems with no shared transaction: the API could save the row and crash before
producing, and the email would never go out. Instead the row itself is the to-do item, and the relay
retries publishing until it succeeds. Several relays can run safely: `SELECT ... FOR UPDATE SKIP LOCKED`
gives each one different rows.

**Duplicate messages.** Kafka delivers at least once: a relay can crash after producing but before
committing, and a worker can crash before committing its offset. The worker therefore claims a row
with one conditional update:

```sql
UPDATE notifications SET status = 'sending', attempts = attempts + 1, lease_until = now() + 30 s
WHERE id = $1 AND status = 'pending' AND next_attempt_at <= now()
RETURNING *
```

Only one caller can win; every duplicate gets zero rows back and skips the message.

A bug the load test found: an earlier version also required `published_at IS NOT NULL`. A worker can
receive the Kafka event *before* the relay's transaction commits; it then saw the old row
(`published_at` still `NULL`), matched nothing, and dropped the event, leaving 265 of 3,000 rows
stuck. Without that condition the row matches, so Postgres makes the worker wait for the relay's row
lock and the claim succeeds right after the commit. A test now reproduces this exact timing.

**Parallel inside a partition, ordered per recipient.** Sending an email is slow I/O (~50 ms to the
SMTP server). Handling a partition one message at a time therefore capped a worker at about
20 emails/s. The consumer (`src/worker/consumer.ts`) takes a batch from a partition, groups it by key,
and runs different recipients in parallel while one recipient's emails still go one after another.
The batch's offset is committed only when all of it is done.

**Crashed workers.** A claimed row has a 30 s lease. If the worker dies, the relay sees the expired
lease, puts the row back to `pending`, and it is published again. `attempts` doubles as a fencing
token: every later update includes `AND attempts = <my attempt>`, so a slow worker that lost its lease
cannot overwrite the result of the newer attempt.

**Retries.** A failed send goes back to `pending` with `next_attempt_at = now() + backoff`
(1 s, 2 s, 4 s, ... up to 60 s, with jitter so failures do not retry in lockstep). The relay
republishes it when it is due. After 5 attempts the row is `failed` and an event goes to
`notifications.dlq`.

All times come from Postgres `now()`, so every process uses the same clock.

## Run it

```bash
docker compose up -d --build
```

- Dashboard and API: http://localhost:8090 (React app: send a notification, watch it move through the pipeline, retry failed ones)
- Inbox (Mailpit): http://localhost:58025

```bash
curl -X POST http://localhost:8090/notifications \
  -H "Content-Type: application/json" -H "Idempotency-Key: order-42-shipped" \
  -d '{"recipient":"user@example.com","subject":"Order shipped","body":"On its way."}'
```

### Dashboard (`web/`)

React + TypeScript (Vite). It polls the API every 2 seconds and shows:

- counts per status (also filter buttons), a recipient filter, and a table of the newest 50;
- a detail panel per notification: timeline (accepted, published to Kafka, attempts, next attempt, sent), last error;
- a send form that shows the `Idempotency-Key` behaviour: sending the same key again returns `200` with the original id, and the same key with different text returns `409`;
- a **Retry** button on `failed` rows.

The database stores four statuses (`pending`, `sending`, `sent`, `failed`). The UI also shows 
`queued` (published to Kafka, waiting for a worker) and `retrying` (`pending` after a failed attempt), derived from `publishedAt` and `attempts`.

To see a failure and a retry for real, stop the SMTP server, send, wait about a minute for the 5 attempts, then start it again and press Retry:

```bash
docker compose stop mailpit
# send a notification in the dashboard; it goes pending -> retrying -> failed
docker compose start mailpit   # then click Retry: the email is delivered
```

API additions for the dashboard: `GET /notifications?status=&recipient=&limit=`, `GET /stats`, and
`POST /notifications/:id/retry` (a single conditional `UPDATE ... WHERE status = 'failed'`, so clicking
Retry several times requeues the row once and the others get `409`).

Frontend development: `cd web && npm install && npm run dev` (proxies to the stack on port 8090).

## Tests

```bash
docker compose up -d postgres kafka mailpit   # integration tests use these (own test database)
npm install
npm test                                       # 5 unit + 23 integration tests
cd web && npm install && npm test              # 9 dashboard tests (React Testing Library)
```

The key tests:
- 50 identical `POST`s at once create one row.
- The same Kafka event handled 20 times at once sends one email.
- An event that reaches a worker before the relay has committed is still delivered.
- Events for the same recipient run in order; different recipients run in parallel.
- 3 relays running at once publish 300 rows to Kafka exactly once each.
- Retry with backoff, then success; 3 failures then `failed` + exactly one DLQ event.
- A worker whose lease expired cannot overwrite a newer attempt; an expired lease on the last
  attempt ends as `failed`.
- End to end: 100 notifications through the API, relay, real Kafka, 3 consumers and real SMTP,
  with every Kafka event published **twice**: Mailpit receives exactly 100 emails.

Removing the conditional `status = 'pending'` check or `SKIP LOCKED` makes 4 of these tests fail;
putting back the `published_at` condition makes the relay/worker timing test fail.

## Measured numbers

Load test with [k6](https://k6.io) (`load-tests/bench.mjs`), 19 Dec 2026, on one laptop (Intel
i5-12500H, 16 GB RAM, Windows 11, Docker Desktop). k6, Nginx, 2 APIs, relay, workers, Kafka, Postgres
and Mailpit all shared the same machine, so treat these as relative numbers. "End to end" is the time
from the API storing the row to the SMTP server accepting the email.

**Steady traffic** (3 workers, 50 different recipients, 30 s):

| Incoming | API p95 | Errors | Sent | End to end p50 / p95 / p99 | Emails in Mailpit |
|---|---|---|---|---|---|
| 100 req/s | 14 ms | 0 | 3,001 / 3,001 | 264 / 405 / 748 ms | 3,001 |
| 300 req/s | 52 ms | 0 | 9,000 / 9,000 | 520 / 2,551 / 2,866 ms | 9,000 |

**Draining a backlog of 5,000** (workers stopped while the API accepts the requests, then started):

| Workers | Drain rate | Attempts per email | Emails in Mailpit |
|---|---|---|---|
| 1 | 98 emails/s | 1 | 5,000 |
| 3 | 207 emails/s | 1 | 5,000 |

The drain rate is measured between the 10th and 90th percentile of send times, which leaves out
the seconds the workers spend joining the consumer group.

What the numbers show:
- **No duplicates and no losses.** Mailpit received exactly one email per notification in every run.
- **The API is not slowed down by email.** It only writes one row; its p95 stays in tens of ms
  while emails are queued behind it.
- **3 workers drain 2.1x faster than 1**, not 3x. All workers share one Mailpit (about 50 ms per email
  on its own) and one laptop's CPUs.
- **A backlog drains slower than steady traffic.** The backlog has 5,000 emails for only 50 recipients,
  and one recipient's emails must go out one after another. Live traffic arrives spread out, so it
  runs in parallel.

Problems the load test found, now fixed:
1. 265 of 3,000 notifications were never sent. A worker saw the Kafka event before the relay had
   committed (see "Duplicate messages" above).
2. Throughput was 20 emails/s per worker. Handling one message at a time per partition left the
   worker waiting on SMTP. Batches grouped by recipient raised it to about 98 emails/s.
3. Kafka used 2-3 CPU cores while idle. Its Docker health check started a JVM every 5 s, so it was
   replaced with a TCP check.
4. After the API containers were recreated, Nginx kept sending requests to their old IPs. The
   upstreams now use `resolve`.

Run it yourself: `docker compose up -d --build`, then `node load-tests/bench.mjs` (needs k6).

## Trade-offs (what I would change in production)

- **Exactly-once email is not possible.** If a worker sends the email and crashes before marking it
  `sent`, the lease expires and it is sent again. Each email carries a stable `Message-ID` based on the
  notification id so a provider can drop the repeat.
- The relay polls Postgres (every 200 ms when idle). Change data capture (Debezium reading the
  Postgres log) avoids polling, at the cost of running another system.
- Ordering per recipient holds for first attempts; a retried email can go out after newer ones.
- One Kafka broker and one Postgres instance; production needs replication (3 brokers,
  `min.insync.replicas=2`) and a Postgres replica.
- No authentication or per-client rate limits on the API.

## Stack

TypeScript, Node.js, Express, PostgreSQL, Kafka (KRaft, `@confluentinc/kafka-javascript`), Nginx,
Docker Compose, Mailpit (SMTP). Dashboard: React, Vite. Tests: Vitest, React Testing Library. Load tests: k6.
