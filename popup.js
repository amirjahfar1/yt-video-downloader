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
  if (!reply?.ok) showHelperError(reply?.error || "Something went wrong.");
}

function statusText(job) {
  const speed = job.speed ? ` · ${(job.speed / 1048576).toFixed(1)} MB/s` : "";
  return {
    queued: "Queued",
    preparing: "Preparing...",
    downloading: `${Math.floor(job.percent || 0)}%${speed}`,
    processing: "Finishing...",
    done: "Done",
    canceled: "Stopped",
    error: job.error,
  }[job.status];
}

function render(job) {
  const active = ACTIVE.includes(job.status);
  const [label, message] = active
    ? ["Stop", { type: "cancel", jobIds: [job.id] }]
    : job.status === "done"
      ? ["Show", { type: "reveal", jobId: job.id }]
      : ["Retry", { type: "retry", jobId: job.id }];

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
  detail.textContent = [batch.active ? `${batch.active} left` : batch.canceled ? `${batch.canceled} stopped` : "Done", batch.failed ? `${batch.failed} failed` : ""]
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
  // Running first, then newest to oldest.
  const ordered = [...active, ...jobs.filter((job) => !ACTIVE.includes(job.status)).reverse()];
  const focused = document.activeElement?.dataset?.key;
  const scroll = $("list").scrollTop;
  $("batches").replaceChildren(...batches.map(renderBatch));
  $("list").replaceChildren(...ordered.map(render));
  $("list").scrollTop = scroll;
  if (focused) [...document.querySelectorAll("button")].find((b) => b.dataset.key === focused)?.focus();
  $("empty").hidden = jobs.length > 0;
  $("bulk").hidden = !jobs.length;
  $("summary").textContent = `${active.length} left · ${done} done`;
  $("cancel-all").hidden = !active.length;
  $("clear").hidden = active.length === jobs.length;
}

$("folder").addEventListener("click", () => send({ type: "reveal" }));
$("clear").addEventListener("click", () => send({ type: "clear" }));
$("cancel-all").addEventListener("click", () =>
  send({ type: "cancel", jobIds: jobs.filter((job) => ACTIVE.includes(job.status)).map((job) => job.id) }));

chrome.runtime.connect({ name: "jobs" }).onMessage.addListener((message) => {
  if (message.type !== "jobs") return;
  ({ jobs, batches = [] } = message); // right after an update, an old worker does not send batches
  renderAll();
});
send({ type: "ping" });

// ---------- Paste a link ----------

// YouTube links become a video ID, everything else is passed on as it is.
function parseLink(text) {
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new Error("This is not a valid link.");
  }
  url.protocol = "https:";
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  if (host === "youtube.com" || host === "youtu.be") {
    const id = host === "youtu.be" ? url.pathname.slice(1, 12) : url.searchParams.get("v") || url.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{11})/)?.[1];
    if (!/^[\w-]{11}$/.test(id || "")) throw new Error("Open this page on YouTube to download a playlist or channel.");
    return id;
  }
  return url.href;
}

$("link-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const token = ($("found").token = Symbol());
  const isCurrent = () => $("found").token === token;
  YTD.load($("found"), isCurrent, "Looking for the video...", async () => YTD.send({ type: "formats", videoId: parseLink($("link").value.trim()) }), (data) => {
    $("found").replaceChildren(...YTD.qualityRows(data, async (item) => {
      await send({ type: "download", items: [item] });
      $("found").replaceChildren();
      $("link").value = "";
    }));
  });
});

// Suggest the page the user is on (activeTab: only when they open the popup).
chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  if (/^https:\/\/[^/]+\/./.test(tab?.url || "") && !$("link").value) $("link").value = tab.url;
});
