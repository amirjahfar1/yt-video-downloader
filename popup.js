const ACTIVE = ["queued", "preparing", "downloading", "processing"];
const $ = (id) => document.getElementById(id);
let jobs = [];
let batches = [];

function showHelperError(message) {
  $("helper").textContent = message;
  $("helper").hidden = false;
}

async function send(message) {
  const reply = await chrome.runtime.sendMessage(message);
  if (!reply?.ok) showHelperError(reply?.error || "Kuch ghalat ho gaya.");
}

function statusText(job) {
  const speed = job.speed ? ` · ${(job.speed / 1048576).toFixed(1)} MB/s` : "";
  return {
    queued: "Queue me",
    preparing: "Tayyari...",
    downloading: `${Math.floor(job.percent || 0)}%${speed}`,
    processing: "File ban rahi hai...",
    done: "Mukammal",
    canceled: "Stop kar diya",
    error: job.error,
  }[job.status];
}

function render(job) {
  const active = ACTIVE.includes(job.status);
  const [label, message] = active
    ? ["Stop", { type: "cancel", jobIds: [job.id] }]
    : job.status === "done"
      ? ["Dikhayen", { type: "reveal", jobId: job.id }]
      : ["Dobara", { type: "retry", jobId: job.id }];

  const node = document.createElement("div");
  node.className = `job ${job.status}`;
  const title = document.createElement("div");
  title.className = "job-title";
  title.textContent = title.title = job.title || job.videoId;
  node.append(title);
  if (active) {
    const bar = document.createElement("div");
    bar.className = "bar";
    const fill = document.createElement("i");
    fill.style.width = `${job.percent || 0}%`;
    bar.append(fill);
    node.append(bar);
  }
  const line = document.createElement("div");
  line.className = "job-line";
  const status = document.createElement("span");
  status.textContent = [job.label, statusText(job)].filter(Boolean).join(" · ");
  const button = document.createElement("button");
  button.className = "link";
  button.textContent = label;
  button.dataset.key = `${job.id}:${label}`;
  button.addEventListener("click", () => send(message));
  line.append(status, button);
  node.append(line);
  return node;
}

function renderBatch(batch) {
  const node = document.createElement("div");
  node.className = "batch";
  node.innerHTML = `<div class="job-title"><span></span><b></b></div><div class="bar"><i></i></div><div class="job-line"><span></span></div>`;
  const [name, detail] = node.querySelectorAll("span");
  name.textContent = name.title = batch.name;
  node.querySelector("b").textContent = `${batch.done}/${batch.total} (${Math.floor(batch.percent)}%)`;
  node.querySelector("i").style.width = `${batch.percent}%`;
  detail.textContent = [batch.active ? `${batch.active} baqi` : batch.canceled ? `${batch.canceled} stop ki gayin` : "Mukammal", batch.failed ? `${batch.failed} fail` : ""]
    .filter(Boolean).join(" · ");
  if (batch.active) {
    const button = document.createElement("button");
    button.className = "link";
    button.textContent = "Stop";
    button.dataset.key = `batch:${batch.id}`;
    button.addEventListener("click", () => send({
      type: "cancel",
      jobIds: jobs.filter((job) => job.batchId === batch.id && ACTIVE.includes(job.status)).map((job) => job.id),
    }));
    node.querySelector(".job-line").append(button);
  }
  return node;
}

function renderAll() {
  const active = jobs.filter((job) => ACTIVE.includes(job.status));
  const done = jobs.filter((job) => job.status === "done").length;
  // Chalti hui pehle, phir nayi se purani.
  const ordered = [...active, ...jobs.filter((job) => !ACTIVE.includes(job.status)).reverse()];
  const focused = document.activeElement?.dataset?.key;
  const scroll = $("list").scrollTop;
  $("batches").replaceChildren(...batches.map(renderBatch));
  $("list").replaceChildren(...ordered.map(render));
  $("list").scrollTop = scroll;
  if (focused) [...document.querySelectorAll("button")].find((b) => b.dataset.key === focused)?.focus();
  $("empty").hidden = jobs.length > 0;
  $("bulk").hidden = !jobs.length;
  $("summary").textContent = `${active.length} baqi · ${done} mukammal`;
  $("cancel-all").hidden = !active.length;
  $("clear").hidden = active.length === jobs.length;
}

$("folder").addEventListener("click", () => send({ type: "reveal" }));
$("clear").addEventListener("click", () => send({ type: "clear" }));
$("cancel-all").addEventListener("click", () =>
  send({ type: "cancel", jobIds: jobs.filter((job) => ACTIVE.includes(job.status)).map((job) => job.id) }));

chrome.runtime.connect({ name: "jobs" }).onMessage.addListener((message) => {
  if (message.type !== "jobs") return;
  ({ jobs, batches = [] } = message); // update ke foran baad purana worker batches nahi bhejta
  renderAll();
});
send({ type: "ping" });
