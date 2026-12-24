// Download button on top of the YouTube player, plus the quality / playlist panel.
// CSS prefix: ytd-dl- (YouTube's own tags start with "ytd-", but the class names do not collide)
// Loaded after common.js.

(() => {
  const PLAYLIST_QUALITIES = [
    [9999, "Best available (up to 4K)"], [1440, "1440p"], [1080, "1080p"], [720, "720p"],
    [480, "480p"], [360, "360p"], ["mp3", "Audio only (MP3)"],
  ];

  const { ACTIVE, state, el, icon, formatTime, send, shield, countText, stop, statusText, qualityRows, load, toast, progress } = YTD;
  let hovering = false;
  let panel = null; // {root, body, footer, videoId, listId}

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
      } catch { /* malformed URL */ }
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

  function placeButton() {
    const { videoId, listId, channel, isShort } = pageInfo();
    const player = videoId && document.querySelector(isShort ? "#shorts-player" : "#movie_player");
    const parent = player || ((listId || channel) && !videoId ? document.body : null);
    if (panel && String(panel.channel) !== String(channel)) closePanel();
    if (panel && (panel.videoId !== videoId || panel.listId !== listId)) {
      // Keep the user's selection when the playlist moves on to the next video.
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
    return videoId && state.jobs.findLast((job) => job.videoId === videoId && !job.batchId && ACTIVE.includes(job.status));
  }

  const sourceOf = ({ listId, channel }) => listId || channel?.[0];

  // The running download for this playlist/channel (combined if it was started twice).
  function runningBatch(source) {
    const running = source ? state.batches.filter((batch) => batch.active && batch.source === source) : [];
    if (!running.length) return null;
    const sum = (key) => running.reduce((total, batch) => total + batch[key], 0);
    const total = sum("total");
    const percent = running.reduce((all, batch) => all + batch.percent * batch.total, 0) / total;
    return { ids: running.map((batch) => batch.id), percent, text: countText(sum("done"), total, percent) };
  }

  function renderButton() {
    const info = pageInfo();
    const { videoId, channel } = info;
    const batch = runningBatch(sourceOf(info));
    const job = currentJob();
    const done = !job && !batch && Boolean(videoId) && state.downloaded.has(videoId);
    const text = job ? (hovering && !panel ? "Stop" : statusText(job))
      : batch ? batch.text
      : done ? (hovering || panel ? "Download again" : "Downloaded")
      : videoId ? "Download" : channel ? "Download channel videos" : "Download playlist";
    if (buttonText.textContent !== text) buttonText.textContent = text;
    button.classList.toggle("ytd-dl-busy", Boolean(job));
    button.classList.toggle("ytd-dl-done", done);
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
        el("button", { class: "ytd-dl-close", type: "button", title: "Close", ariaLabel: "Close", onclick: closePanel }, "×")),
      tabs, body, footer);
    shield(root);
    root.classList.toggle("ytd-dl-floating", button.classList.contains("ytd-dl-floating"));
    panel = { root, body, footer, videoId, listId, channel };
    button.classList.add("ytd-dl-open");
    button.after(root);

    const views = [];
    if (videoId) views.push(["This video", showVideo]);
    if (listId) views.push(["Full playlist", showPlaylist]);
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
    // If the playlist is downloading, go straight to its progress.
    show(listId && runningBatch(listId) ? views.length - 1 : 0);
    renderButton();
  }

  function closePanel() {
    panel?.root.remove();
    panel = null;
    button.classList.remove("ytd-dl-open");
    renderButton();
  }

  function loadInto(target, text, request, render) {
    // Ignore a stale answer if the tab changed or the panel closed during the lookup.
    const token = (target.token = Symbol());
    load(target.body, () => panel === target && target.token === token, text, request, render);
  }

  function showVideo(target) {
    loadInto(target, "Checking available qualities...", () => send({ type: "formats", videoId: target.videoId }), (data) => {
      target.body.replaceChildren(...qualityRows(data, (item) => download(target, [item])));
    });
  }

  function showPlaylist(target) {
    showList(target, "Loading playlist videos...",
      () => send({ type: "playlist", listId: target.listId, videoId: target.videoId }));
  }

  function showChannel(target) {
    const fetchPage = (start) => {
      const [channel, tab] = target.channel;
      return send({ type: "channel", channel, tab, start });
    };
    showList(target, "Loading channel videos...", () => fetchPage(1), fetchPage);
  }

  // List for both playlists and channels. fetchPage is only for channels, which load in pages.
  function showList(target, text, request, fetchPage) {
    loadInto(target, text, request, (data) => {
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
        // No numbering for channels: every new upload would shift all the numbers.
        const items = videos.map((video, i) => ({
          videoId: video.id, title: video.title, quality, playlistTitle: data.title, source, index: isChannel ? 0 : i + 1,
        })).filter((_, i) => boxes[i].checked && !boxes[i].disabled);
        download(target, items, data.title);
      } });

      function add(more) {
        for (const video of more) {
          if (videos.some((item) => item.id === video.id)) continue;
          const done = state.downloaded.has(video.id);
          // Playlists start fully ticked except downloaded videos (they would become second copies). On channels the user picks.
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

      // On every update: highlight and bar for running videos, queued/downloaded/failed for the rest.
      function refresh() {
        const latest = new Map(state.jobs.map((job) => [job.videoId, job]));
        let first = null;
        rows.forEach((row, i) => {
          const job = latest.get(videos[i].id);
          const live = Boolean(job) && ACTIVE.includes(job.status);
          const running = live && job.status !== "queued";
          const saved = state.downloaded.has(videos[i].id);
          const failed = !live && !saved && job?.status === "error";
          if (live !== row.live) {
            row.live = live;
            row.box.disabled = live;
            // Re-tick stopped or failed videos so one click restarts them.
            row.box.checked = live || !saved;
          }
          const text = live ? [job.label, statusText(job)].filter(Boolean).join(" · ") : saved ? "Downloaded" : failed ? "Failed" : "";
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
        // Follow the running video, but not while the mouse is over the list.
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
        stop(state.jobs.filter((job) => ids.includes(job.batchId) && ACTIVE.includes(job.status)));
      } }, "Stop");
      const status = el("div", { class: "ytd-dl-status", hidden: true },
        el("div", { class: "ytd-dl-count" }, statusFill, statusTextNode), stopButton);

      function update() {
        const free = boxes.filter((box) => !box.disabled);
        const count = free.filter((box) => box.checked).length;
        all.checked = count > 0 && count === free.length;
        all.indeterminate = count > 0 && count < free.length;
        start.hidden = !status.hidden && !count;
        allText.textContent = `Select all (${videos.length})`;
        start.disabled = !count;
        start.textContent = count ? `Download ${count} ${count === 1 ? "video" : "videos"}` : "Select videos";
      }

      let next = data.next;
      const more = el("button", { class: "ytd-dl-secondary ytd-dl-more", type: "button", onclick: async () => {
        more.disabled = true;
        more.textContent = "Loading...";
        try {
          const page = await fetchPage(next);
          next = page.next;
          add(page.videos);
        } catch (error) {
          toast(error.message);
        }
        more.disabled = false;
        more.textContent = "Show older videos";
        more.hidden = !next;
      } }, "Show older videos");
      more.hidden = !next;

      target.refresh = refresh;
      add(data.videos);
      target.body.replaceChildren(
        el("div", { class: "ytd-dl-title" }, data.title),
        el("label", { class: "ytd-dl-field" }, el("span", { class: "ytd-dl-label" }, "Quality"), select),
        el("label", { class: "ytd-dl-item ytd-dl-all" }, all, allText),
        list, more);
      target.footer.replaceChildren(status, start,
        el("small", {}, `Saved together in: Downloads/YouTube/${data.title}`),
        el("small", {}, "If a video doesn't have this quality, the next lower one is used, e.g. 720p instead of 1080p."));
    });
  }

  async function download(target, items, folder) {
    try {
      await send({ type: "download", items });
      if (panel === target && !folder) closePanel(); // keep the playlist panel open: it shows the progress
      toast(folder ? `${items.length} ${items.length === 1 ? "video" : "videos"} queued. Folder: Downloads/YouTube/${folder}` : "Download started");
    } catch (error) {
      toast(error.message);
    }
  }

  // Runs at document_start: on slow connections the video plays long before the page finishes loading.
  // YouTube is a single-page app: the player can appear late or be replaced.
  // Right-click: remember the video under the mouse, and show Chrome's menu instead of
  // the player's own one (Shift + right-click still opens that).
  addEventListener("contextmenu", (event) => {
    const { videoId } = pageInfo();
    const onPlayer = videoId && event.target.closest?.("#movie_player, #shorts-player");
    const card = event.target.closest?.("a[href*='/watch?'], a[href*='/shorts/']") || event.target
      .closest?.("ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ytd-playlist-video-renderer, ytd-playlist-panel-video-renderer, yt-lockup-view-model")
      ?.querySelector("a[href*='/watch?'], a[href*='/shorts/']");
    state.menuLink = onPlayer ? `https://www.youtube.com/watch?v=${videoId}` : card?.href || null;
    if (onPlayer && !event.shiftKey) event.stopImmediatePropagation();
  }, true);

  YTD.start({
    tick: placeButton,
    onChange: () => { renderButton(); panel?.refresh?.(); },
    isMine: (job) => job.videoId === pageInfo().videoId,
  });
  document.addEventListener("yt-navigate-finish", placeButton);
})();
