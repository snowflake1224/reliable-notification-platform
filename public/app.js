const keyInput = document.getElementById("key");
const message = document.getElementById("message");
const rows = document.getElementById("rows");

keyInput.value = "demo-" + Date.now();

function cell(text) {
  const td = document.createElement("td");
  td.textContent = text ?? "";
  return td;
}

async function refresh() {
  const res = await fetch("/notifications");
  const data = await res.json();
  rows.replaceChildren(
    ...data.notifications.map((n) => {
      const tr = document.createElement("tr");
      tr.className = n.status;
      tr.append(
        cell(n.status),
        cell(n.recipient),
        cell(n.subject),
        cell(String(n.attempts)),
        cell(n.lastError),
        cell(new Date(n.createdAt).toLocaleString())
      );
      return tr;
    })
  );
}

document.getElementById("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const res = await fetch("/notifications", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": keyInput.value },
    body: JSON.stringify({
      recipient: document.getElementById("recipient").value,
      subject: document.getElementById("subject").value,
      body: document.getElementById("body").value
    })
  });
  const data = await res.json();
  message.textContent = res.ok
    ? `HTTP ${res.status}${data.replay ? " (replay of an earlier request)" : ""}\nid: ${data.notification.id}`
    : `HTTP ${res.status}: ${data.error}`;
  await refresh();
});

document.getElementById("refresh").addEventListener("click", () => refresh());
refresh();
setInterval(refresh, 2000);
