// Service worker: content script / popup aur native helper ke darmiyan pul.
// Downloads ki list yahan rehti hai, taake tab badalne se kuch na khoye.

const HOST = "com.amirali.yt_downloader";
const ACTIVE = new Set(["queued", "preparing", "downloading", "processing"]);
const IDLE_CLOSE_MS = 5 * 60 * 1000;
const MAX_FINISHED = 200;
const MAX_RESTARTS = 3; // helper bar bar band ho to itni koshishon ke baad ruk jao

let native = null;
let nextReq = 1;
let idleTimer = null;
let publishTimer = null;
let restarts = 0;
let savedState = "";
const pending = new Map(); // reqId -> {resolve, reject}
const clients = new Set(); // khuli hui popup/content ports
const jobs = new Map(); // jobId -> job, purani se nayi tarteeb

const downloaded = new Set(); // jin videos ki download mukammal ho chuki (Chrome band hone par bhi yaad)

const ready = Promise.all([
  chrome.storage.local.get("jobs"),
  chrome.storage.local.get("downloaded"),
]).then(([{ jobs: saved = [] }, { downloaded: ids = [] }]) => {
  for (const id of ids) downloaded.add(id);
  for (const job of saved) jobs.set(job.id, job);
  updateBadge();
});

// Extension reload ya Chrome restart: jo downloads baqi thin wo khud dobara shuru hon.
// onStartup listener zaroori hai, warna Chrome khulne par worker uthta hi nahi.
chrome.runtime.onStartup.addListener(() => {});
ready.then(resume);

async function resume() {
  const waiting = activeJobs();
  if (!waiting.length) return;
  for (const job of waiting) Object.assign(job, { status: "queued", percent: 0, speed: null });
  publish();
  while (!navigator.onLine) {
    await chrome.runtime.getPlatformInfo(); // worker ko zinda rakhta hai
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

const NOT_INSTALLED = "Helper installed nahi hai. README ke mutabiq helper install karein.";

function nativeError(message = "") {
  if (/not found|forbidden/i.test(message)) return NOT_INSTALLED;
  return "Helper band ho gaya. Dobara try karein.";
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
    // Stop dabane ke baad raaste me aaya hua purana progress use dobara zinda na kare.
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

// Khula native port worker ko zinda rakhta hai; kaam na ho to band kar do.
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
    (job) => job.videoId === spec.videoId && job.quality === spec.quality && job.playlistTitle === spec.playlistTitle
  );
  if (same) return;
  const job = { ...spec, id: crypto.randomUUID(), status: "queued", percent: 0 };
  jobs.set(job.id, job);
  submit(job);
}

function submit(job) {
  const { videoId, quality, playlistTitle, index } = job;
  ask("download", { videoId, quality, playlistTitle, index, jobId: job.id }).catch((error) => {
    // Helper band hua to resume() dekh lega; yahan sirf helper ka apna inkaar.
    if (!native || !ACTIVE.has(job.status)) return;
    Object.assign(job, { status: "error", error: error.message });
    publish();
  });
}

// Sirf status badalne par disk par likho, har % par nahi.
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

// Install/update par: folder me pehle se maujood videos ko bhi pehchano.
chrome.runtime.onInstalled.addListener(() => {
  ready.then(() => ask("history")).then(({ videoIds }) => markDownloaded(videoIds)).catch(() => {});
});

// Ek sath shuru ki hui videos ka group: "2/20" ka hisaab.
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

// Mukammal jobs jo list se hat sakti hain; chalte hue group ki nahi, warna 2/20 ki ginti bigar jaye.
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

// ---------- UI ki requests ----------

const actions = {
  ping: () => ask("ping"),
  formats: ({ videoId }) => ask("formats", { videoId }),
  playlist: ({ listId, videoId }) => ask("playlist", { listId, videoId }),
  channel: ({ channel, tab, start }) => ask("channel", { channel, tab, start }),
  reveal: ({ jobId }) => ask("reveal", { jobId }),
  download: ({ items }) => {
    const batchId = items.length > 1 ? crypto.randomUUID() : undefined;
    for (const item of items) startJob({ ...item, batchId });
    publish();
  },
  retry: ({ jobId }) => {
    const old = jobs.get(jobId);
    if (!old || ACTIVE.has(old.status)) return;
    jobs.delete(jobId);
    const { videoId, title, quality, playlistTitle, index, batchId, source } = old;
    startJob({ videoId, title, quality, playlistTitle, index, batchId, source });
    publish();
  },
  cancel: async ({ jobIds }) => {
    // Ulti tarteeb: pehle queue wali, warna chalti hui rukte hi agli shuru ho jati.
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

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  const action = Object.hasOwn(actions, message.type) && actions[message.type];
  if (!action) return;
  ready
    .then(() => action(message))
    .then((data) => respond({ ok: true, data }), (error) => respond({ ok: false, error: error.message }));
  return true;
});

chrome.runtime.onConnect.addListener((client) => {
  clients.add(client);
  client.onDisconnect.addListener(() => clients.delete(client));
  ready.then(() => {
    client.postMessage({ type: "downloaded", ids: [...downloaded] });
    client.postMessage({ type: "jobs", jobs: [...jobs.values()], batches: batchList() });
  });
});
