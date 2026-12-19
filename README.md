# Notification Platform (simple v1)

Small, interview-friendly notification system:

**Frontend → Express API → PostgreSQL → Worker → Mailpit**

## What it does

1. You submit a notification (API or web form).
2. API stores it as `PENDING` and returns **202**.
3. Worker claims it with `FOR UPDATE SKIP LOCKED`.
4. Worker sends email to Mailpit.
5. Status becomes `SENT`, or retries up to 3 times (5s apart), then `FAILED`.

## Requirements

- Node.js 20+
- Docker Desktop (for PostgreSQL + Mailpit)

## Setup

```powershell
docker compose up -d
npm install
```

If Postgres login fails after an older compose setup:

```powershell
docker compose down -v
docker compose up -d
```

## Run

Terminal 1 — API + frontend:

```powershell
npm run dev:api
```

Terminal 2 — worker:

```powershell
npm run dev:worker
```

Open:

- App: http://localhost:3000
- Mailpit inbox: http://localhost:8025

## API examples

```powershell
curl http://localhost:3000/notifications `
  -H "content-type: application/json" `
  -H "idempotency-key: demo-1" `
  -d "{\"recipient\":\"buyer@example.test\",\"subject\":\"Hi\",\"body\":\"Hello\"}"
```

Same key + same body → `replay: true`  
Same key + different body → `409`

## Tests

Needs Postgres running (`docker compose up -d`):

```powershell
npm test
```

## Project layout

```text
src/server.js
src/db.js
src/routes/notifications.js
src/services/notificationService.js
src/worker.js
src/email.js
database/schema.sql
public/
tests/
docker-compose.yml
```

Interview notes: `project-description/`

## Design notes

- API never sends email; worker does.
- Idempotency uses unique `idempotency_key` + field compare.
- Claiming uses `SELECT ... FOR UPDATE SKIP LOCKED`.
- Retries: max 3 attempts, fixed 5s delay.
- Not exactly-once: if the worker crashes after SMTP success but before `SENT`, a later run could send again. v1 does not implement crash recovery leases.
