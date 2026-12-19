// Benchmark of the running stack:  docker compose up -d --build && node load-tests/bench.mjs
// Needs k6. Measures API latency, end-to-end delivery time (created -> email accepted by SMTP),
// and how fast a backlog drains with 1 vs 3 workers. Starts/stops worker containers.
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import pg from "pg";

const TARGET = "http://localhost:8090";
const db = new pg.Pool({ connectionString: "postgres://notify:notify@localhost:55433/notifications" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(cmd, args) {
  const result = spawnSync(cmd, args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(" ")}\n${result.stderr || result.stdout}`);
}

function k6(tag, env) {
  mkdirSync("load-tests/results", { recursive: true });
  const out = `load-tests/results/run-${tag}.json`;
  const flags = Object.entries({ ...env, TARGET, TAG: tag, OUT: out }).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  run("k6", ["run", "--quiet", ...flags, "load-tests/k6/notifications.js"]);
  const result = JSON.parse(readFileSync(out, "utf8"));
  if (result.accepted === 0) throw new Error(`no request was accepted: ${JSON.stringify(result)}`);
  return result;
}

async function waitUntil(sql, params, check, timeoutMs = 300_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await db.query(sql, params);
    if (check(rows[0])) return rows[0];
    if (Date.now() > deadline) throw new Error(`timed out waiting: ${JSON.stringify(rows[0])}`);
    await sleep(250);
  }
}

const waitAllDone = (tag, total) =>
  waitUntil(
    "SELECT count(*) FILTER (WHERE status IN ('sent','failed'))::int AS done FROM notifications WHERE subject LIKE $1",
    [`${tag} #%`],
    (r) => r.done >= total
  );

async function deliveryStats(tag) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status = 'sent')::int AS sent,
            max(attempts)::int AS max_attempts,
            percentile_cont(0.5)  WITHIN GROUP (ORDER BY extract(epoch FROM sent_at - created_at) * 1000) AS p50,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM sent_at - created_at) * 1000) AS p95,
            percentile_cont(0.99) WITHIN GROUP (ORDER BY extract(epoch FROM sent_at - created_at) * 1000) AS p99,
            count(*) / nullif(extract(epoch FROM max(sent_at) - min(sent_at)), 0) AS drain_per_sec
     FROM notifications WHERE subject LIKE $1`,
    [`${tag} #%`]
  );
  return rows[0];
}

async function mailpitCount(tag) {
  const res = await fetch(`http://localhost:58025/api/v1/search?query=${encodeURIComponent(`subject:"${tag}"`)}&limit=1`);
  return (await res.json()).messages_count;
}

const round = (x) => Math.round(Number(x));
const results = [];

async function steady(rate) {
  const tag = `steady${rate}-${randomUUID().slice(0, 8)}`;
  console.log(`steady ${rate}/s for 30 s ...`);
  const api = k6(tag, { RATE: rate, DURATION: "30s" });
  await waitAllDone(tag, api.accepted);
  const d = await deliveryStats(tag);
  results.push({
    test: `steady ${rate} req/s for 30 s, 3 workers`,
    "API req/s": round(api.reqPerSec),
    "API p95 ms": Number(api.p95ms.toFixed(1)),
    "non-202": api.other,
    sent: `${d.sent}/${d.total}`,
    "e2e p50 / p95 / p99 ms": `${round(d.p50)} / ${round(d.p95)} / ${round(d.p99)}`,
    "emails in Mailpit": await mailpitCount(tag)
  });
}

async function backlog(workers, count) {
  const tag = `backlog${workers}-${randomUUID().slice(0, 8)}`;
  console.log(`backlog of ${count} with ${workers} worker(s) ...`);
  run("docker", ["compose", "stop", "worker"]);
  const api = k6(tag, { COUNT: count });
  await waitUntil(
    "SELECT count(*) FILTER (WHERE published_at IS NOT NULL)::int AS published FROM notifications WHERE subject LIKE $1",
    [`${tag} #%`],
    (r) => r.published >= api.accepted
  );
  run("docker", ["compose", "up", "-d", "--scale", `worker=${workers}`, "worker"]);
  await waitAllDone(tag, api.accepted);
  const d = await deliveryStats(tag);
  results.push({
    test: `backlog of ${count}, ${workers} worker(s)`,
    "API req/s": round(api.reqPerSec),
    "API p95 ms": Number(api.p95ms.toFixed(1)),
    "non-202": api.other,
    sent: `${d.sent}/${d.total}`,
    "drain emails/s": round(d.drain_per_sec),
    "max attempts": d.max_attempts,
    "emails in Mailpit": await mailpitCount(tag)
  });
}

try {
  await steady(100);
  await steady(300);
  await backlog(1, 5000);
  await backlog(3, 5000);
} finally {
  run("docker", ["compose", "up", "-d", "--scale", "worker=3", "worker"]);
  await db.end();
}
console.table(results);
