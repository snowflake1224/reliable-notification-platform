const keyInput = document.getElementById("key");
const message = document.getElementById("message");
const rows = document.getElementById("rows");

keyInput.value = "demo-" + Date.now();

async function refresh() {
  const res = await fetch("/notifications");
  const data = await res.json();
  rows.innerHTML = "";

  for (const n of data.notifications || []) {
    const tr = document.createElement("tr");
    tr.innerHTML =
      "<td>" + n.status + "</td>" +
      "<td>" + n.recipient + "</td>" +
      "<td>" + n.subject + "</td>" +
      "<td>" + n.attempts + "</td>" +
      "<td>" + new Date(n.created_at).toLocaleString() + "</td>";
    rows.appendChild(tr);
  }
}

document.getElementById("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  message.textContent = "Sending…";

  const res = await fetch("/notifications", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": keyInput.value,
    },
    body: JSON.stringify({
      recipient: document.getElementById("recipient").value,
      subject: document.getElementById("subject").value,
      body: document.getElementById("body").value,
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    message.textContent = "HTTP " + res.status + "\n" + JSON.stringify(data, null, 2);
    return;
  }

  message.textContent =
    "HTTP " + res.status +
    (data.replay ? " (replay)" : " (new)") +
    "\nid: " + data.notification.id +
    "\nstatus: " + data.notification.status;

  await refresh();
});

document.getElementById("refresh").addEventListener("click", () => {
  refresh().catch((err) => {
    message.textContent = String(err);
  });
});

refresh().catch((err) => {
  message.textContent = String(err);
});

/* Short description: Browser JS for the submit form and notifications table. */

