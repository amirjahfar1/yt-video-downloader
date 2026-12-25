// Shared by all content scripts and the popup: small DOM helpers, quality rows,
// toasts, progress cards and the live connection to the background worker.
// CSS prefix: ytd-dl-

// `var`, because the right-click menu may load this file into a page that already has it.
var YTD = globalThis.YTD || (() => {
  const ACTIVE = ["queued", "preparing", "downloading", "processing"];
  const NAMES = { 2160: "4K", 1440: "2K", 1080: "Full HD", 720: "HD", 4320: "8K" };

  // Latest state from the background worker.
  // menuLink: the video that was right-clicked, set by the site scripts.
  const state = { jobs: [], batches: [], downloaded: new Set(), started: false, menuLink: null };

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "class") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node[key] = value;
    }
    node.append(...children.filter((child) => child != null));
    return node;
  }

  function icon() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", "M11 4h2v8h3.5L12 16.5 7.5 12H11zM5 18h14v2H5z");
    svg.append(path);
    return svg;
  }

  function formatSize(bytes) {
    if (!bytes) return "";
    const mb = bytes / 1048576;
    return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  }

  function formatTime(seconds) {
    if (!seconds) return "";
    const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds % 60)];
    if (!parts[0]) parts.shift();
    return parts.map((part, i) => (i ? String(part).padStart(2, "0") : part)).join(":");
  }

  async function send(message) {
    let reply;
    try {
      reply = await chrome.runtime.sendMessage(message);
    } catch {
      throw new Error("The extension was updated. Please refresh the page.");
    }
    if (!reply?.ok) throw new Error(reply?.error || "Something went wrong.");
    return reply.data;
  }

  // Keep clicks from pausing the video and keys from seeking.
  function shield(node) {
    for (const type of ["click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "wheel", "keydown", "keyup", "keypress", "contextmenu"]) {
      node.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
    }
  }

  const countText = (done, total, percent) => `${done}/${total} (${Math.floor(percent)}%)`;

  async function stop(list) {
    try {
      await send({ type: "cancel", jobIds: list.map((job) => job.id) });
      toast(list.length > 1 ? "Remaining downloads stopped" : "Download stopped");
    } catch (error) {
      toast(error.message);
    }
  }

  function statusText(job) {
    switch (job.status) {
      case "queued": return "Queued";
      case "preparing": return "Preparing...";
      case "downloading": return `${Math.floor(job.percent || 0)}%`;
      case "processing": return "Finishing...";
      case "done": return "Done";
      case "canceled": return "Stopped";
      default: return "Error";
    }
  }

  // One button per quality. A post with several videos gets a heading for each.
  function qualityRows(data, onPick) {
    const saved = state.jobs.findLast((job) => job.videoId === data.videoId && job.status === "done");
    const note = saved ? [el("div", { class: "ytd-dl-saved" }, el("span", {}, "Already downloaded"), openFolderButton(saved.id))] : [];
    return note.concat(data.items.flatMap((item, index) => {
      const row = (quality, name, detail, size) => el("button", {
        class: "ytd-dl-row", type: "button",
        onclick: () => onPick({ videoId: data.videoId, title: item.title, quality, item: index }),
      }, el("b", {}, name), el("span", {}, detail), el("em", {}, formatSize(size)), icon());
      const heading = data.items.length > 1 ? `Video ${index + 1} of ${data.items.length}` : "Choose quality";
      const rows = item.formats.map(({ quality, fps, size }) => quality
        ? row(quality, `${quality}p${fps > 30 ? fps : ""}`, ["MP4", NAMES[quality]].filter(Boolean).join(" · "), size)
        : row(9999, "Original", "MP4", size));
      if (item.hasAudio) rows.push(row("mp3", "MP3", "Audio only", item.audioSize));
      return [el("div", { class: "ytd-dl-label" }, heading), ...rows];
    }));
  }

  // Show a loading note, then the result or the error with a retry button.
  async function load(body, isCurrent, text, request, render) {
    body.replaceChildren(el("div", { class: "ytd-dl-note ytd-dl-loading" }, text));
    try {
      const data = await request();
      if (isCurrent()) render(data);
    } catch (error) {
      if (!isCurrent()) return;
      body.replaceChildren(
        el("div", { class: "ytd-dl-note ytd-dl-error" }, error.message),
        el("button", { class: "ytd-dl-secondary", type: "button", onclick: () => load(body, isCurrent, text, request, render) }, "Try again"));
    }
  }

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

  // ---------- Toast + progress cards ----------

  function toast(text, action) {
    document.querySelector(".ytd-dl-toast")?.remove();
    const node = el("div", { class: "ytd-dl-toast", role: "status" }, el("span", {}, text), action);
    (document.fullscreenElement || document.body).append(node);
    setTimeout(() => node.remove(), action ? 12000 : 4500);
  }

  // Opens the folder in Finder / File Explorer with the video selected.
  function openFolderButton(jobId) {
    return el("button", { class: "ytd-dl-open-folder", type: "button", onclick: async () => {
      try {
        const { found } = await send({ type: "reveal", jobId });
        if (!found) toast("This file was moved or deleted.");
      } catch (error) {
        toast(error.message);
      }
    } }, "Open folder");
  }

  // Playlist/channel progress (2/20), in the bottom corner of the page.
  const progress = el("div", { class: "ytd-dl-progress", role: "status" });
  const shown = new Map(); // batchId -> {root, count, fill, detail, ended}

  function renderCards(batches) {
    for (const batch of batches) {
      let card = shown.get(batch.id);
      if (!card) {
        if (!batch.active) continue; // group that finished earlier
        card = { count: el("b"), fill: el("i"), detail: el("small") };
        card.stop = el("button", { type: "button", onclick: () => {
          card.stop.disabled = true;
          stop(state.jobs.filter((job) => (job.batchId || job.id) === batch.id && ACTIVE.includes(job.status)));
        } }, "Stop");
        card.folder = el("span", { class: "ytd-dl-card-action", hidden: true });
        card.root = el("div", { class: "ytd-dl-batch" },
          el("div", {}, el("span", { title: batch.name }, batch.name), card.count),
          el("div", { class: "ytd-dl-bar" }, card.fill),
          el("div", {}, card.detail, card.folder, card.stop));
        shown.set(batch.id, card);
        progress.append(card.root);
      }
      card.count.textContent = batch.single ? `${Math.floor(batch.percent)}%` : countText(batch.done, batch.total, batch.percent);
      card.stop.hidden = !batch.active;
      // Finished: offer the folder, with the last finished video selected.
      const last = !batch.active && state.jobs.findLast((job) => (job.batchId || job.id) === batch.id && job.status === "done");
      if (last && card.folder.hidden) card.folder.replaceChildren(openFolderButton(last.id));
      card.folder.hidden = !last;
      card.fill.style.width = `${batch.percent}%`;
      card.detail.textContent = batch.single || [
        batch.active ? `${batch.active} left, downloading in the background` : batch.canceled ? `${batch.canceled} stopped` : "Done", batch.failed ? `${batch.failed} failed` : "",
      ].filter(Boolean).join(" · ");
      clearTimeout(card.ended);
      if (!batch.active) card.ended = setTimeout(() => removeBatch(batch.id), 20000);
    }
    for (const id of shown.keys()) if (!batches.some((batch) => batch.id === id)) removeBatch(id);
    if (shown.size && !progress.isConnected) document.body?.append(progress);
  }

  // Single videos use the same card, with a percentage instead of a count.
  function singles(list) {
    return list.filter((job) => !job.batchId && job.status !== "canceled").map((job) => ({
      id: job.id, name: job.title || "Video", active: ACTIVE.includes(job.status), percent: job.percent || 0,
      single: [job.label, job.status === "downloading" ? "Downloading" : job.status === "error" ? job.error : statusText(job)]
        .filter(Boolean).join(" · "),
    }));
  }

  function removeBatch(id) {
    shown.get(id)?.root.remove();
    shown.delete(id);
    if (!shown.size) progress.remove();
  }

  // Keeps `state` up to date. onChange runs after every update, tick once a second.
  function start({ onChange, tick, isMine }) {
    state.started = true;
    let port = null;

    function onMessage(message) {
      if (message.type === "downloaded") state.downloaded = new Set(message.ids);
      else {
        const before = new Map(state.jobs.map((job) => [job.id, job.status]));
        state.jobs = message.jobs;
        state.batches = message.batches || [];
        for (const job of state.jobs) {
          if (!before.has(job.id) || before.get(job.id) === job.status || !isMine(job)) continue;
          if (job.status === "done") toast("Download complete", openFolderButton(job.id));
          if (job.status === "error") toast(`Download failed: ${job.error}`);
        }
        renderCards([...state.batches, ...singles(state.jobs)]);
      }
      onChange();
    }

    function connect() {
      try {
        port = chrome.runtime.connect({ name: "jobs" });
      } catch {
        return clearInterval(timer); // the extension was reloaded
      }
      port.onMessage.addListener(onMessage);
      port.onDisconnect.addListener(() => { port = null; });
    }

    const timer = setInterval(() => {
      tick();
      if (!port) connect();
    }, 1000);
    connect();
    tick();
  }

  return { ACTIVE, state, el, icon, formatTime, send, shield, countText, stop, statusText, qualityRows, load, parseLink, toast, progress, start };
})();
