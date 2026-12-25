// Service worker: bridge between the content script / popup and the native helper.
// The download list lives here so nothing is lost when tabs change.

const HOST = "com.amirali.yt_downloader";
const ACTIVE = new Set(["queued", "preparing", "downloading", "processing"]);
const IDLE_CLOSE_MS = 5 * 60 * 1000;
const MAX_FINISHED = 200;
const MAX_RESTARTS = 3; // give up after this many restarts if the helper keeps dying

let native = null;
let nextReq = 1;
let idleTimer = null;
let publishTimer = null;
let restarts = 0;
let savedState = "";
const pending = new Map(); // reqId -> {resolve, reject}
const clients = new Set(); // open popup/content ports
const jobs = new Map(); // jobId -> job, oldest first

const downloaded = new Set(); // finished videos, remembered across Chrome restarts

const ready = Promise.all([
  chrome.storage.local.get("jobs"),
  chrome.storage.local.get("downloaded"),
]).then(([{ jobs: saved = [] }, { downloaded: ids = [] }]) => {
  for (const id of ids) downloaded.add(id);
  for (const job of saved) jobs.set(job.id, job);
  updateBadge();
});

// After an extension reload or Chrome restart, unfinished downloads start again on their own.
// The onStartup listener is needed, otherwise the worker never wakes when Chrome opens.
chrome.runtime.onStartup.addListener(() => {});
ready.then(resume);

async function resume() {
  const waiting = activeJobs();
  if (!waiting.length) return;
  for (const job of waiting) Object.assign(job, { status: "queued", percent: 0, speed: null });
  publish();
  while (!navigator.onLine) {
    await chrome.runtime.getPlatformInfo(); // keeps the worker alive
    await new Promise((done) => setTimeout(done, 5000));
  }
  for (const job of waiting) if (job.status === "queued") submit(job);
}

// ---------- Native helper ----------

function connect() {
  if (native) return native;
  const port = chrome.runtime.connectNative(HOST);
  native = port;
  port.onMessage.addListener(onNativeMessage);
  port.onDisconnect.addListener(() => {
    const reason = nativeError(chrome.runtime.lastError?.message);
    if (native === port) native = null;
    for (const { reject } of pending.values()) reject(new Error(reason));
    pending.clear();
    if (!activeJobs().length) return;
    if (reason !== NOT_INSTALLED && restarts++ < MAX_RESTARTS) {
      setTimeout(resume, 2000);
      return;
    }
    for (const job of activeJobs()) Object.assign(job, { status: "error", error: reason });
    publish();
  });
  return port;
}

const NOT_INSTALLED = "The helper is not installed. Please run the installer (see README).";

function nativeError(message = "") {
  if (/not found|forbidden/i.test(message)) return NOT_INSTALLED;
  return "The helper stopped. Please try again.";
}

function ask(type, payload = {}) {
  return new Promise((resolve, reject) => {
    const reqId = nextReq++;
    pending.set(reqId, { resolve, reject });
    connect().postMessage({ ...payload, type, reqId });
    scheduleIdleClose();
  });
}

function onNativeMessage(message) {
  if (message.event === "job") {
    const job = jobs.get(message.jobId);
    if (!job) return;
    // Late progress messages must not revive a stopped job.
    if (job.status === "canceled" && message.status !== "done") return;
    const { event, jobId, title, ...changes } = message;
    Object.assign(job, changes);
    if (title) job.title = title;
    if (job.status === "done") {
      restarts = 0;
      markDownloaded([job.videoId]);
    }
    save();
    publish();
  } else {
    const request = pending.get(message.reqId);
    pending.delete(message.reqId);
    if (message.ok) request?.resolve(message.data);
    else request?.reject(new Error(message.error));
  }
  scheduleIdleClose();
}

// An open native port keeps the worker alive; close it when idle.
function scheduleIdleClose() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (pending.size || activeJobs().length) return scheduleIdleClose();
    native?.disconnect();
    native = null;
  }, IDLE_CLOSE_MS);
}

// ---------- Jobs ----------

const activeJobs = () => [...jobs.values()].filter((job) => ACTIVE.has(job.status));

function startJob(spec) {
  const same = activeJobs().find(
    (job) => job.videoId === spec.videoId && (job.item || 0) === (spec.item || 0) && job.quality === spec.quality && job.playlistTitle === spec.playlistTitle
  );
  if (same) return;
  const job = { ...spec, id: crypto.randomUUID(), status: "queued", percent: 0 };
  jobs.set(job.id, job);
  submit(job);
}

function submit(job) {
  const { videoId, quality, playlistTitle, index, item } = job;
  ask("download", { videoId, quality, playlistTitle, index, item, jobId: job.id }).catch((error) => {
    // If the helper died, resume() handles it; this is only for a refusal by the helper.
    if (!native || !ACTIVE.has(job.status)) return;
    Object.assign(job, { status: "error", error: error.message });
    publish();
  });
}

// Write to disk only when a status changes, not on every percent.
function save() {
  const list = [...jobs.values()];
  const state = list.map((job) => job.id + job.status).join();
  if (state === savedState) return;
  savedState = state;
  chrome.storage.local.set({ jobs: list });
}

function markDownloaded(ids) {
  const fresh = ids.filter((id) => !downloaded.has(id));
  if (!fresh.length) return;
  for (const id of fresh) downloaded.add(id);
  const list = [...downloaded];
  chrome.storage.local.set({ downloaded: list });
  for (const client of clients) client.postMessage({ type: "downloaded", ids: list });
}

// On install/update, also recognise videos already in the folder.
chrome.runtime.onInstalled.addListener(() => {
  ready.then(() => ask("history")).then(({ videoIds }) => markDownloaded(videoIds)).catch(() => {});
});

// Videos started together form a group: this is the "2/20" count.
function batchList() {
  const batches = new Map();
  for (const job of jobs.values()) {
    if (!job.batchId) continue;
    let batch = batches.get(job.batchId);
    if (!batch) batches.set(job.batchId, (batch = { id: job.batchId, name: job.playlistTitle, source: job.source, total: 0, done: 0, failed: 0, canceled: 0, active: 0, percent: 0 }));
    batch.total++;
    if (job.status === "canceled") {
      batch.canceled++;
      continue;
    }
    if (ACTIVE.has(job.status)) batch.active++;
    else batch[job.status === "done" ? "done" : "failed"]++;
    batch.percent += ACTIVE.has(job.status) ? job.percent || 0 : 100;
  }
  for (const batch of batches.values()) batch.percent = batch.total ? batch.percent / batch.total : 0;
  return [...batches.values()];
}

// Finished jobs that may leave the list. Not those of a running group, or its 2/20 count would break.
function removableJobs() {
  const running = new Set(activeJobs().map((job) => job.batchId).filter(Boolean));
  return [...jobs.values()].filter((job) => !ACTIVE.has(job.status) && !running.has(job.batchId));
}

function trimFinished() {
  const finished = removableJobs();
  for (const job of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED))) jobs.delete(job.id);
}

function publish() {
  publishTimer ??= setTimeout(() => {
    publishTimer = null;
    trimFinished();
    const list = [...jobs.values()];
    save();
    const batches = batchList();
    for (const client of clients) client.postMessage({ type: "jobs", jobs: list, batches });
    updateBadge();
  }, 250);
}

function updateBadge() {
  const count = activeJobs().length;
  chrome.action.setBadgeBackgroundColor({ color: "#f1641e" });
  chrome.action.setBadgeText({ text: count ? String(count) : "" });
}

// ---------- Requests from the UI ----------

const actions = {
  ping: () => ask("ping"),
  formats: ({ videoId }) => ask("formats", { videoId }),
  playlist: ({ listId, videoId }) => ask("playlist", { listId, videoId }),
  channel: ({ channel, tab, start }) => ask("channel", { channel, tab, start }),
  reveal: ({ jobId }) => {
    const { place, file } = jobs.get(jobId) || {};
    return ask("reveal", { place, file });
  },
  download: ({ items }) => {
    const batchId = items.length > 1 ? crypto.randomUUID() : undefined;
    for (const item of items) startJob({ ...item, batchId });
    publish();
  },
  retry: ({ jobId }) => {
    const old = jobs.get(jobId);
    if (!old || ACTIVE.has(old.status)) return;
    jobs.delete(jobId);
    const { videoId, title, quality, playlistTitle, index, batchId, source, item } = old;
    startJob({ videoId, title, quality, playlistTitle, index, batchId, source, item });
    publish();
  },
  cancel: async ({ jobIds }) => {
    // Reverse order: queued jobs first, or stopping a running one would start the next.
    const ids = jobIds.filter((id) => ACTIVE.has(jobs.get(id)?.status)).reverse();
    for (const id of ids) jobs.get(id).status = "canceled";
    publish();
    await Promise.all(ids.map((jobId) => ask("cancel", { jobId })));
  },
  clear: () => {
    for (const job of removableJobs()) jobs.delete(job.id);
    publish();
  },
};

// Web pages may only ask for videos of the sites the extension runs on.
// Any other link has to be pasted into the popup by the user.
const SITE_MATCHES = chrome.runtime.getManifest().content_scripts.flatMap((script) => script.matches)
  .map((match) => match.replace("https://", "").replace("/*", ""));

const chosenLinks = new Set(); // links the user picked with the right-click menu

function fromKnownSite(videoId) {
  if (chosenLinks.has(videoId)) return true;
  if (!String(videoId).startsWith("https://")) return true; // YouTube ID, checked by the helper
  const host = new URL(videoId).hostname;
  return SITE_MATCHES.some((site) => (site.startsWith("*.") ? `.${host}`.endsWith(site.slice(1)) : host === site));
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const fromPopup = sender.url?.startsWith(chrome.runtime.getURL(""));
  const wanted = [message, ...(message.items || [])].map((item) => item.videoId).filter(Boolean);
  if (!fromPopup && !wanted.every(fromKnownSite)) return respond({ ok: false, error: "This link is not allowed here." });
  const action = Object.hasOwn(actions, message.type) && actions[message.type];
  if (!action) return;
  ready
    .then(() => action(message))
    .then((data) => respond({ ok: true, data }), (error) => respond({ ok: false, error: error.message }));
  return true;
});

// ---------- Right-click menu ----------

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "download", title: "Download video", contexts: ["page", "video", "link", "image"], documentUrlPatterns: ["https://*/*"],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const target = { tabId: tab.id };
  try {
    await chrome.scripting.insertCSS({ target, files: ["content.css"] });
    await chrome.scripting.executeScript({ target, files: ["common.js", "menu.js"] });
    // On supported sites the page script knows which video was under the mouse.
    const [{ result: found }] = await chrome.scripting.executeScript({ target, func: () => YTD.state.menuLink });
    const direct = info.mediaType === "video" && info.srcUrl?.startsWith("https://") ? info.srcUrl : null;
    const link = new URL(found || direct || info.linkUrl || info.frameUrl || info.pageUrl);
    link.protocol = "https:";
    chosenLinks.add(link.href);
    await chrome.scripting.executeScript({ target, func: (href) => openYtdMenu(href), args: [link.href] });
  } catch (error) {
    console.warn("Right-click download failed:", error.message); // pages Chrome protects, such as its web store
  }
});

chrome.runtime.onConnect.addListener((client) => {
  clients.add(client);
  client.onDisconnect.addListener(() => clients.delete(client));
  ready.then(() => {
    client.postMessage({ type: "downloaded", ids: [...downloaded] });
    client.postMessage({ type: "jobs", jobs: [...jobs.values()], batches: batchList() });
  });
});
