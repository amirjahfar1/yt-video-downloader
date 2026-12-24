// YouTube player ke upar Download button + quality / playlist panel.
// CSS prefix: ytd-dl- (YouTube ke apne tags "ytd-" se shuru hote hain, classes nahi takrati)

(() => {
  const ACTIVE = ["queued", "preparing", "downloading", "processing"];
  const PLAYLIST_QUALITIES = [
    [9999, "Sab se achi (4K tak)"], [1440, "1440p"], [1080, "1080p"], [720, "720p"],
    [480, "480p"], [360, "360p"], ["mp3", "Sirf audio (MP3)"],
  ];
  const NAMES = { 2160: "4K", 1440: "2K", 1080: "Full HD", 720: "HD", 4320: "8K" };

  let jobs = [];
  let batches = [];
  let downloaded = new Set();
  let hovering = false;
  let panel = null; // {root, body, footer, videoId, listId}
  let port = null;

  // ---------- Helpers ----------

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
      throw new Error("Extension update hui hai. Page ko refresh karein.");
    }
    if (!reply?.ok) throw new Error(reply?.error || "Kuch ghalat ho gaya.");
    return reply.data;
  }

  function pageInfo() {
    const url = new URL(location.href);
    const short = url.pathname.match(/^\/shorts\/([\w-]{11})/);
    const videoId = short ? short[1] : url.pathname === "/watch" ? url.searchParams.get("v") : null;
    const listId = ["/watch", "/playlist"].includes(url.pathname) ? url.searchParams.get("list") : null;
    let channel = null; // [channel, tab]
    const match = url.pathname.match(/^\/(@[^/]+|(?:channel|c|user)\/[^/]+)(?:\/([^/]+))?/);
    if (match) {
      try {
        channel = [decodeURIComponent(match[1]), ["shorts", "streams"].includes(match[2]) ? match[2] : "videos"];
      } catch { /* toota hua URL */ }
    }
    return { videoId, listId, channel, isShort: Boolean(short) };
  }

  // ---------- Button ----------

  const button = el("button", {
    class: "ytd-dl-button",
    type: "button",
    onclick: (event) => {
      event.stopPropagation();
      const job = currentJob();
      if (job && !panel) stop([job]);
      else panel ? closePanel() : openPanel();
    },
    onmouseenter: () => { hovering = true; renderButton(); },
    onmouseleave: () => { hovering = false; renderButton(); },
  });
  const buttonText = el("span");
  button.append(icon(), buttonText);
  shield(button);

  // Player ke andar click se video pause aur keys se seek na ho.
  function shield(node) {
    for (const type of ["click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "wheel", "keydown", "keyup", "keypress", "contextmenu"]) {
      node.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
    }
  }

  function placeButton() {
    const { videoId, listId, channel, isShort } = pageInfo();
    const player = videoId && document.querySelector(isShort ? "#shorts-player" : "#movie_player");
    const parent = player || ((listId || channel) && !videoId ? document.body : null);
    if (panel && String(panel.channel) !== String(channel)) closePanel();
    if (panel && (panel.videoId !== videoId || panel.listId !== listId)) {
      // Playlist agli video par chali jaye to user ki lagayi hui ticks zaya na hon.
      if (panel.view === showPlaylist && panel.listId === listId && videoId) panel.videoId = videoId;
      else closePanel();
    }
    if (!parent) return button.remove();
    button.classList.toggle("ytd-dl-floating", parent === document.body);
    progress.classList.toggle("ytd-dl-left", parent === document.body);
    if (button.parentElement !== parent) {
      closePanel();
      parent.append(button);
    }
    renderButton();
  }

  function currentJob() {
    const { videoId } = pageInfo();
    return videoId && jobs.findLast((job) => job.videoId === videoId && !job.batchId && ACTIVE.includes(job.status));
  }

  const sourceOf = ({ listId, channel }) => listId || channel?.[0];

  // Is playlist/channel ki chalti hui download (do dafa shuru ki ho to dono mila kar).
  function runningBatch(source) {
    const running = source ? batches.filter((batch) => batch.active && batch.source === source) : [];
    if (!running.length) return null;
    const sum = (key) => running.reduce((total, batch) => total + batch[key], 0);
    const total = sum("total");
    const percent = running.reduce((all, batch) => all + batch.percent * batch.total, 0) / total;
    return { ids: running.map((batch) => batch.id), percent, text: countText(sum("done"), total, percent) };
  }

  const countText = (done, total, percent) => `${done}/${total} (${Math.floor(percent)}%)`;

  async function stop(list) {
    try {
      await send({ type: "cancel", jobIds: list.map((job) => job.id) });
      toast(list.length > 1 ? "Baqi downloads stop kar di gayin" : "Download stop kar diya");
    } catch (error) {
      toast(error.message);
    }
  }

  function renderButton() {
    const info = pageInfo();
    const { videoId, channel } = info;
    const batch = runningBatch(sourceOf(info));
    const job = currentJob();
    const done = !job && !batch && Boolean(videoId) && downloaded.has(videoId);
    const text = job ? (hovering && !panel ? "Stop" : statusText(job))
      : batch ? batch.text
      : done ? (hovering || panel ? "Download again" : "Downloaded")
      : videoId ? "Download" : channel ? "Channel videos download" : "Playlist download";
    if (buttonText.textContent !== text) buttonText.textContent = text;
    button.classList.toggle("ytd-dl-busy", Boolean(job));
    button.classList.toggle("ytd-dl-done", done);
  }

  function statusText(job) {
    switch (job.status) {
      case "queued": return "Queue me";
      case "preparing": return "Tayyari...";
      case "downloading": return `${Math.floor(job.percent || 0)}%`;
      case "processing": return "File ban rahi hai...";
      case "done": return "Mukammal";
      case "canceled": return "Cancel";
      default: return "Error";
    }
  }

  // ---------- Panel ----------

  function openPanel() {
    const { videoId, listId, channel } = pageInfo();
    const body = el("div", { class: "ytd-dl-body" });
    const footer = el("div", { class: "ytd-dl-footer" });
    const tabs = el("div", { class: "ytd-dl-tabs" });
    const root = el("div", { class: "ytd-dl-panel" },
      el("div", { class: "ytd-dl-head" },
        el("strong", {}, "Download"),
        el("button", { class: "ytd-dl-close", type: "button", title: "Band karein", ariaLabel: "Band karein", onclick: closePanel }, "×")),
      tabs, body, footer);
    shield(root);
    root.classList.toggle("ytd-dl-floating", button.classList.contains("ytd-dl-floating"));
    panel = { root, body, footer, videoId, listId, channel };
    button.classList.add("ytd-dl-open");
    button.after(root);

    const views = [];
    if (videoId) views.push(["Ye video", showVideo]);
    if (listId) views.push(["Poori playlist", showPlaylist]);
    if (channel) views.push(["Channel", showChannel]);
    const show = (index) => {
      [...tabs.children].forEach((tab, i) => tab.classList.toggle("ytd-dl-active", i === index));
      footer.replaceChildren();
      panel.refresh = null;
      panel.view = views[index][1];
      panel.view(panel);
    };
    if (views.length > 1) {
      tabs.append(...views.map(([name], i) => el("button", { type: "button", onclick: () => show(i) }, name)));
    }
    // Playlist chal rahi ho to seedha us ki progress dikhao.
    show(listId && runningBatch(listId) ? views.length - 1 : 0);
    renderButton();
  }

  function closePanel() {
    panel?.root.remove();
    panel = null;
    button.classList.remove("ytd-dl-open");
    renderButton();
  }

  // Lookup ke dauran tab badal jaye ya panel band ho to purana jawab ignore karo.
  async function load(target, text, request, render) {
    const token = (target.token = Symbol());
    target.body.replaceChildren(el("div", { class: "ytd-dl-note ytd-dl-loading" }, text));
    try {
      const data = await request();
      if (panel === target && target.token === token) render(data);
    } catch (error) {
      if (panel !== target || target.token !== token) return;
      target.body.replaceChildren(
        el("div", { class: "ytd-dl-note ytd-dl-error" }, error.message),
        el("button", { class: "ytd-dl-secondary", type: "button", onclick: () => load(target, text, request, render) }, "Dobara try karein"));
    }
  }

  function showVideo(target) {
    load(target, "Qualities dekh raha hoon...", () => send({ type: "formats", videoId: target.videoId }), (data) => {
      const rows = data.formats.map((format) => qualityRow(target, data,
        format.quality, `${format.quality}p${format.fps > 30 ? format.fps : ""}`,
        ["MP4", NAMES[format.quality]].filter(Boolean).join(" · "), format.size));
      if (data.hasAudio) rows.push(qualityRow(target, data, "mp3", "MP3", "Sirf audio", data.audioSize));
      target.body.replaceChildren(el("div", { class: "ytd-dl-label" }, "Quality chunein"), ...rows);
    });
  }

  function qualityRow(target, data, quality, name, detail, size) {
    return el("button", {
      class: "ytd-dl-row", type: "button",
      onclick: () => download(target, [{ videoId: data.videoId, title: data.title, quality }]),
    }, el("b", {}, name), el("span", {}, detail), el("em", {}, formatSize(size)), icon());
  }

  function showPlaylist(target) {
    showList(target, "Playlist ki videos dekh raha hoon...",
      () => send({ type: "playlist", listId: target.listId, videoId: target.videoId }));
  }

  function showChannel(target) {
    const fetchPage = (start) => {
      const [channel, tab] = target.channel;
      return send({ type: "channel", channel, tab, start });
    };
    showList(target, "Channel ki videos dekh raha hoon...", () => fetchPage(1), fetchPage);
  }

  // Playlist aur channel dono ki list. fetchPage sirf channel ke liye: wahan videos hisson me aati hain.
  function showList(target, text, request, fetchPage) {
    load(target, text, request, (data) => {
      const isChannel = Boolean(fetchPage);
      const videos = [];
      const boxes = [];
      const rows = [];
      const source = sourceOf(target);
      let followed = null;
      const select = el("select", {}, ...PLAYLIST_QUALITIES.map(([value, name]) => el("option", { value }, name)));
      select.value = "1080";
      const list = el("div");
      const allText = el("span");
      const all = el("input", { type: "checkbox", onchange: () => {
        boxes.forEach((box) => { if (!box.disabled) box.checked = all.checked; });
        update();
      } });
      const start = el("button", { class: "ytd-dl-primary", type: "button", onclick: () => {
        const quality = select.value === "mp3" ? "mp3" : Number(select.value);
        // Channel me number nahi: nayi video aate hi sab ke number badal jate.
        const items = videos.map((video, i) => ({
          videoId: video.id, title: video.title, quality, playlistTitle: data.title, source, index: isChannel ? 0 : i + 1,
        })).filter((_, i) => boxes[i].checked && !boxes[i].disabled);
        download(target, items, data.title);
      } });

      function add(more) {
        for (const video of more) {
          if (videos.some((item) => item.id === video.id)) continue;
          const done = downloaded.has(video.id);
          // Playlist me sab ticked, siwaye downloaded ke (warna doosri copy banti). Channel me user khud chune.
          const box = el("input", { type: "checkbox", checked: !isChannel && !done, onchange: update });
          videos.push(video);
          boxes.push(box);
          const tag = el("i", { class: "ytd-dl-tag", hidden: true });
          const fill = el("i");
          const bar = el("div", { class: "ytd-dl-bar", hidden: true }, fill);
          const root = el("label", { class: "ytd-dl-item", title: video.title }, box,
            el("span", {}, `${videos.length}. ${video.title}`), tag,
            el("em", {}, formatTime(video.duration)), bar);
          rows.push({ root, box, tag, bar, fill, live: false });
          list.append(root);
        }
        refresh();
      }

      // Har progress update par: chalti video highlight + bar, baqi par queue/downloaded/fail.
      function refresh() {
        const latest = new Map(jobs.map((job) => [job.videoId, job]));
        let first = null;
        rows.forEach((row, i) => {
          const job = latest.get(videos[i].id);
          const live = Boolean(job) && ACTIVE.includes(job.status);
          const running = live && job.status !== "queued";
          const saved = downloaded.has(videos[i].id);
          const failed = !live && !saved && job?.status === "error";
          if (live !== row.live) {
            row.live = live;
            row.box.disabled = live;
            // Ruki ya fail hui video ka tick wapas, taake ek click me dobara shuru ho sake.
            row.box.checked = live || !saved;
          }
          const text = live ? [job.label, statusText(job)].filter(Boolean).join(" · ") : saved ? "Downloaded" : failed ? "Fail" : "";
          if (row.tag.textContent !== text) row.tag.textContent = text;
          row.tag.hidden = !text;
          row.tag.title = failed ? job.error : "";
          row.tag.classList.toggle("ytd-dl-wait", live);
          row.tag.classList.toggle("ytd-dl-fail", failed);
          row.root.classList.toggle("ytd-dl-now", running);
          row.bar.hidden = !running;
          row.fill.style.width = `${running ? job.percent || 0 : 0}%`;
          if (running) first ??= row.root;
        });
        // List khud chalti video tak aaye, magar jab user us par mouse rakhe ho to nahi.
        if (first && first !== followed && !target.body.matches(":hover")) {
          followed = first;
          target.body.scrollTop += first.getBoundingClientRect().top - target.body.getBoundingClientRect().top - 60;
        }
        const batch = runningBatch(source);
        status.hidden = !batch;
        if (batch) {
          statusTextNode.textContent = batch.text;
          statusFill.style.width = `${batch.percent}%`;
        } else stopButton.disabled = false;
        update();
      }

      const statusTextNode = el("b");
      const statusFill = el("i");
      const stopButton = el("button", { class: "ytd-dl-stop", type: "button", onclick: () => {
        const ids = runningBatch(source)?.ids || [];
        stopButton.disabled = true;
        stop(jobs.filter((job) => ids.includes(job.batchId) && ACTIVE.includes(job.status)));
      } }, "Stop");
      const status = el("div", { class: "ytd-dl-status", hidden: true },
        el("div", { class: "ytd-dl-count" }, statusFill, statusTextNode), stopButton);

      function update() {
        const free = boxes.filter((box) => !box.disabled);
        const count = free.filter((box) => box.checked).length;
        all.checked = count > 0 && count === free.length;
        all.indeterminate = count > 0 && count < free.length;
        start.hidden = !status.hidden && !count;
        allText.textContent = `Sab chunein (${videos.length})`;
        start.disabled = !count;
        start.textContent = count ? `${count} ${count === 1 ? "video" : "videos"} download karein` : "Videos chunein";
      }

      let next = data.next;
      const more = el("button", { class: "ytd-dl-secondary ytd-dl-more", type: "button", onclick: async () => {
        more.disabled = true;
        more.textContent = "Aa rahi hain...";
        try {
          const page = await fetchPage(next);
          next = page.next;
          add(page.videos);
        } catch (error) {
          toast(error.message);
        }
        more.disabled = false;
        more.textContent = "Aur purani videos dikhayen";
        more.hidden = !next;
      } }, "Aur purani videos dikhayen");
      more.hidden = !next;

      target.refresh = refresh;
      add(data.videos);
      target.body.replaceChildren(
        el("div", { class: "ytd-dl-title" }, data.title),
        el("label", { class: "ytd-dl-field" }, el("span", { class: "ytd-dl-label" }, "Quality"), select),
        el("label", { class: "ytd-dl-item ytd-dl-all" }, all, allText),
        list, more);
      target.footer.replaceChildren(status, start,
        el("small", {}, `Sab ek folder me: Downloads/YouTube/${data.title}`),
        el("small", {}, "Jis video me ye quality na ho wo us se neeche wali me aayegi, jaise 1080p na ho to 720p."));
    });
  }

  async function download(target, items, folder) {
    try {
      await send({ type: "download", items });
      if (panel === target && !folder) closePanel(); // playlist ka panel khula rahe: progress wahin dikhti hai
      toast(folder ? `${items.length} ${items.length === 1 ? "video" : "videos"} queue me. Folder: Downloads/YouTube/${folder}` : "Download shuru ho gaya");
    } catch (error) {
      toast(error.message);
    }
  }

  // ---------- Toast + job updates ----------

  function toast(text) {
    document.querySelector(".ytd-dl-toast")?.remove();
    const node = el("div", { class: "ytd-dl-toast", role: "status" }, text);
    (document.fullscreenElement || document.body).append(node);
    setTimeout(() => node.remove(), 4500);
  }

  // Playlist/channel ki ginti (2/20), har YouTube page par neeche kone me.
  const progress = el("div", { class: "ytd-dl-progress", role: "status" });
  const shown = new Map(); // batchId -> {root, count, fill, detail, ended}

  function renderCards(batches) {
    for (const batch of batches) {
      let card = shown.get(batch.id);
      if (!card) {
        if (!batch.active) continue; // purana mukammal group
        card = { count: el("b"), fill: el("i"), detail: el("small") };
        card.stop = el("button", { type: "button", onclick: () => {
          card.stop.disabled = true;
          stop(jobs.filter((job) => (job.batchId || job.id) === batch.id && ACTIVE.includes(job.status)));
        } }, "Stop");
        card.root = el("div", { class: "ytd-dl-batch" },
          el("div", {}, el("span", { title: batch.name }, batch.name), card.count),
          el("div", { class: "ytd-dl-bar" }, card.fill),
          el("div", {}, card.detail, card.stop));
        shown.set(batch.id, card);
        progress.append(card.root);
      }
      card.count.textContent = batch.single ? `${Math.floor(batch.percent)}%` : countText(batch.done, batch.total, batch.percent);
      card.stop.hidden = !batch.active;
      card.fill.style.width = `${batch.percent}%`;
      card.detail.textContent = batch.single || [
        batch.active ? `${batch.active} baqi, khud download hoti rahengi` : batch.canceled ? `${batch.canceled} stop ki gayin` : "Mukammal", batch.failed ? `${batch.failed} fail` : "",
      ].filter(Boolean).join(" · ");
      clearTimeout(card.ended);
      if (!batch.active) card.ended = setTimeout(() => removeBatch(batch.id), 10000);
    }
    for (const id of shown.keys()) if (!batches.some((batch) => batch.id === id)) removeBatch(id);
    if (shown.size && !progress.isConnected) document.body?.append(progress);
  }

  // Akeli video ka card bhi usi shakl me: count ki jagah %.
  function singles(list) {
    return list.filter((job) => !job.batchId && job.status !== "canceled").map((job) => ({
      id: job.id, name: job.title || "Video", active: ACTIVE.includes(job.status), percent: job.percent || 0,
      single: [job.label, job.status === "downloading" ? "Download ho rahi hai" : job.status === "error" ? job.error : statusText(job)]
        .filter(Boolean).join(" · "),
    }));
  }

  function removeBatch(id) {
    shown.get(id)?.root.remove();
    shown.delete(id);
    if (!shown.size) progress.remove();
  }

  function onJobs(next) {
    const { videoId } = pageInfo();
    for (const job of next) {
      const before = jobs.find((item) => item.id === job.id);
      if (!before || before.status === job.status || job.videoId !== videoId) continue;
      if (job.status === "done") toast("Download mukammal: Downloads/YouTube folder dekhein");
      if (job.status === "error") toast(`Download fail: ${job.error}`);
    }
    jobs = next;
    renderButton();
    panel?.refresh?.();
  }

  function connect() {
    try {
      port = chrome.runtime.connect({ name: "jobs" });
    } catch {
      return clearInterval(timer); // extension reload ho chuki hai
    }
    port.onMessage.addListener((message) => {
      if (message.type === "jobs") {
        batches = message.batches || [];
        onJobs(message.jobs);
        return renderCards([...batches, ...singles(message.jobs)]);
      }
      downloaded = new Set(message.ids);
      renderButton();
      panel?.refresh?.();
    });
    port.onDisconnect.addListener(() => { port = null; });
  }

  // document_start par chalta hai: slow internet par video page load hone se pehle chalne lagti hai.
  // YouTube single-page app hai: player kabhi der se banta hai, kabhi badal jata hai.
  const timer = setInterval(() => {
    placeButton();
    if (!port) connect();
  }, 1000);
  document.addEventListener("yt-navigate-finish", placeButton);
  connect();
  placeButton();
})();
