// POSTs notifications to TARGET. Every request uses a new Idempotency-Key; subjects start with TAG
// so load-tests/bench.mjs can find the rows afterwards.
//   RATE=200 DURATION=30s -> steady arrival rate      COUNT=5000 -> as fast as possible with 64 VUs
import http from "k6/http";
import exec from "k6/execution";
import { Counter } from "k6/metrics";

const accepted = new Counter("accepted"); // 202 responses
const other = new Counter("other");

export const options = {
  discardResponseBodies: true,
  scenarios: __ENV.RATE
    ? {
        steady: {
          executor: "constant-arrival-rate",
          rate: Number(__ENV.RATE),
          timeUnit: "1s",
          duration: __ENV.DURATION || "30s",
          preAllocatedVUs: 50,
          maxVUs: 300
        }
      }
    : { burst: { executor: "shared-iterations", vus: 64, iterations: Number(__ENV.COUNT || 5000), maxDuration: "5m" } }
};

export default function () {
  const i = exec.scenario.iterationInTest;
  const res = http.post(
    `${__ENV.TARGET}/notifications`,
    JSON.stringify({ recipient: `user${i % 50}@example.com`, subject: `${__ENV.TAG} #${i}`, body: "load test" }),
    { headers: { "content-type": "application/json", "idempotency-key": `${__ENV.TAG}-${i}` } }
  );
  if (res.status === 202) accepted.add(1);
  else other.add(1);
}

export function handleSummary(data) {
  const value = (name, field) => (data.metrics[name] ? (data.metrics[name].values || data.metrics[name])[field] ?? 0 : 0);
  return {
    [__ENV.OUT]: JSON.stringify({
      requests: value("http_reqs", "count"),
      reqPerSec: value("http_reqs", "rate"),
      accepted: value("accepted", "count"),
      other: value("other", "count"),
      p50ms: value("http_req_duration", "med"),
      p95ms: value("http_req_duration", "p(95)")
    })
  };
}
