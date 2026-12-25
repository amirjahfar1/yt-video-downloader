// Instagram reels gallery: checkbox + download button on every reel thumbnail,
// and a floating bar at the bottom to download the selected ones in one batch.
// Loaded after common.js and social.js; runs only on Instagram.

(() => {
  if (!/(^|\.)instagram\.com$/.test(location.hostname)) return;
  const { ACTIVE, state, el, icon, send, shield, toast } = YTD;

  const DEFAULT_QUALITY = 720;
  const QUALITIES = [
    [9999, "Best available"], [1080, "1080p"], [720, "720p"],
    [480, "480p"], ["mp3", "Audio only (MP3)"],
  ];
  // Match /reel/ID/ anywhere in the path (profile reels links are /<user>/reel/<id>/).
  const REEL_PATH = /\/reels?\/([\w-]{5,})(?:\/|$)/;
  const MIN_SIZE = 120;

  const canonicalFromPath = (pathname) => {
    const match = pathname.match(REEL_PATH);
    return match && `https://www.instagram.com/reel/${match[1]}/`;
  };

  // ---------- State ----------

  const layer = el("div", { class: "ytd-dl-layer ytd-dl-ig-layer" });
  const cards = new Map(); // anchor -> {root, link, check, button}
  let bar = null; // bottom floating bar {root, count, quality, start}
  let viewerCheck = null; // {root, check, link} — checkbox next to the viewer's download button

  // Selection survives a page reload (sessionStorage: same tab, cleared on close).
  const SELECTED_KEY = "ytd-dl-ig-selected";
  const readSelected = () => {
    try { return new Set(JSON.parse(sessionStorage.getItem(SELECTED_KEY) || "[]")); }
    catch { return new Set(); }
  };
  const saveSelected = () => {
    try { sessionStorage.setItem(SELECTED_KEY, JSON.stringify([...selected])); } catch {}
  };
  const selected = readSelected();

  // ---------- Thumbnail detection ----------

  // A reel thumbnail is an <a href="/reel/ID/"> card in a grid. We take innermost anchors
  // so a wrapper link that contains another card is skipped.
  function findCards() {
    const out = new Map();
    for (const anchor of document.querySelectorAll('a[href*="/reel/"], a[href*="/reels/"]')) {
      let url;
      try { url = new URL(anchor.href, location.href); } catch { continue; }
      if (!/(^|\.)instagram\.com$/.test(url.hostname)) continue;
      const link = canonicalFromPath(url.pathname);
      if (!link) continue;
      const box = anchor.getBoundingClientRect();
      if (box.width < MIN_SIZE || box.height < MIN_SIZE) continue;
      if (box.bottom < -400 || box.top > innerHeight + 400) continue;
      if (anchor.querySelector('a[href*="/reel/"], a[href*="/reels/"]')) continue;
      out.set(anchor, link);
    }
    return out;
  }

  function createCard(anchor, link) {
    const entry = { anchor, link };
    entry.check = el("input", {
      type: "checkbox", class: "ytd-dl-ig-check", title: "Select for batch download",
      onchange: () => {
        if (entry.check.checked) selected.add(entry.link);
        else selected.delete(entry.link);
        renderBar();
      },
    });
    shield(entry.check);
    entry.button = el("button", {
      type: "button", class: "ytd-dl-button ytd-dl-ig-mini",
      title: `Download this reel (${DEFAULT_QUALITY}p)`,
      onclick: (event) => {
        event.preventDefault();
        event.stopPropagation();
        downloadOne(entry);
      },
    }, icon());
    shield(entry.button);
    entry.root = el("div", { class: "ytd-dl-ig-card" }, entry.check, entry.button);
    cards.set(anchor, entry);
    layer.append(entry.root);
    return entry;
  }

  function placeCards() {
    for (const entry of cards.values()) {
      const box = entry.anchor.getBoundingClientRect();
      entry.root.style.transform = `translate(${box.left}px, ${box.top}px)`;
      entry.root.style.width = `${box.width}px`;
      entry.root.style.height = `${box.height}px`;
    }
  }

  function scan() {
    if (!document.body) return;
    if (!layer.isConnected) document.body.append(layer);
    // Reel viewer open: hide the gallery overlays behind it, but keep the floating
    // bar visible (it docks to the top right) so a running selection can still be sent.
    layer.hidden = viewerOpen();
    updateViewerCheck();
    if (layer.hidden) { renderBar(); return; }
    const found = findCards();
    for (const [anchor, link] of found) {
      let entry = cards.get(anchor);
      if (!entry) entry = createCard(anchor, link);
      if (entry.link !== link) {
        selected.delete(entry.link);
        entry.link = link;
      }
      entry.check.checked = selected.has(link);
      const job = jobOf(link);
      const done = !job && state.downloaded.has(link);
      entry.root.classList.toggle("ytd-dl-ig-done", done);
      entry.root.classList.toggle("ytd-dl-ig-busy", Boolean(job));
    }
    for (const [anchor, entry] of cards) {
      if (found.has(anchor)) continue;
      entry.root.remove();
      cards.delete(anchor);
    }
    placeCards();
    renderBar();
  }

  const jobOf = (link) => state.jobs.findLast((job) => job.videoId === link && ACTIVE.includes(job.status));

  // ---------- Floating bottom bar ----------

  function renderBar() {
    if (!selected.size) {
      bar?.root.remove();
      bar = null;
      saveSelected();
      return;
    }
    if (!bar) {
      const count = el("b");
      const quality = el("select", { class: "ytd-dl-ig-quality" },
        ...QUALITIES.map(([value, name]) => el("option", { value }, name)));
      quality.value = String(DEFAULT_QUALITY);
      shield(quality);
      const start = el("button", { class: "ytd-dl-primary ytd-dl-ig-start", type: "button",
        onclick: () => startBatch() });
      const clear = el("button", { class: "ytd-dl-secondary ytd-dl-ig-clear", type: "button",
        onclick: clearSelection }, "Clear");
      const root = el("div", { class: "ytd-dl-ig-bar", role: "region", ariaLabel: "Reel downloads" },
        el("div", { class: "ytd-dl-ig-bar-count" }, count),
        el("label", { class: "ytd-dl-ig-bar-quality" },
          el("span", {}, "Quality"), quality),
        el("div", { class: "ytd-dl-ig-bar-actions" }, clear, start));
      shield(root);
      bar = { root, count, quality, start };
      document.body.append(root);
    }
    const n = selected.size;
    bar.count.textContent = `${n} reel${n === 1 ? "" : "s"} selected`;
    bar.start.textContent = `Download ${n}`;
    if (viewerCheck) viewerCheck.check.checked = selected.has(viewerCheck.link);
    saveSelected();
    // When a reel viewer modal is open, slide the bar out of its way (the player
    // hides the music row behind a fixed bottom-center element).
    bar.root.classList.toggle("ytd-dl-ig-bar-compact", viewerOpen());
  }

  // The viewer gets its own checkbox: select the opened reel for the batch too.
  function updateViewerCheck() {
    const link = viewerOpen() ? canonicalFromPath(location.pathname) : null;
    const video = link && [...document.querySelectorAll("video")]
      .map((v) => ({ v, box: v.getBoundingClientRect() }))
      .filter((x) => x.box.width > 200 && x.box.height > 300)
      .sort((a, b) => a.box.left - b.box.left)[0];
    if (!video) {
      viewerCheck?.root.remove();
      viewerCheck = null;
      return;
    }
    if (!viewerCheck) {
      const check = el("input", { type: "checkbox", onchange: () => {
        if (check.checked) selected.add(viewerCheck.link);
        else selected.delete(viewerCheck.link);
        renderBar();
      } });
      const root = el("label", { class: "ytd-dl-ig-viewer-check", title: "Add this reel to the batch" },
        check, el("span", {}, "Select"));
      shield(root);
      document.body.append(root);
      viewerCheck = { root, check, link };
    }
    viewerCheck.link = link;
    viewerCheck.check.checked = selected.has(link);
    const box = video.box;
    // Sit below the existing Download pill (top-left of the player).
    viewerCheck.root.style.transform = `translate(${box.left + 12}px, ${box.top + 60}px)`;
  }

  function viewerOpen() {
    // The reel viewer swaps the URL to /<user>/reel/<id>/ (or /reel/<id>/).
    if (REEL_PATH.test(location.pathname)) return true;
    for (const dialog of document.querySelectorAll('[role="dialog"]')) {
      const box = dialog.getBoundingClientRect();
      if (box.width > innerWidth * 0.5 && box.height > innerHeight * 0.5) return true;
    }
    return false;
  }

  function clearSelection() {
    selected.clear();
    cards.forEach((entry) => { entry.check.checked = false; });
    renderBar();
  }

  async function startBatch() {
    const value = bar.quality.value;
    const quality = value === "mp3" ? "mp3" : Number(value);
    // Group name: reels of this user (profile reels page) or "Explore" fallback.
    const userMatch = location.pathname.match(/^\/([\w.]+)\/reels\/?/);
    const name = userMatch ? userMatch[1] : "Explore";
    const title = `Instagram - ${name}`;
    const items = [...selected].map((videoId, index) => ({
      videoId, quality, playlistTitle: title, source: title, index: index + 1,
    }));
    bar.start.disabled = true;
    try {
      await send({ type: "download", items });
      toast(`${items.length} reel${items.length === 1 ? "" : "s"} queued`);
      clearSelection();
    } catch (error) {
      toast(error.message);
    } finally {
      if (bar) bar.start.disabled = false;
    }
  }

  // ---------- Single-reel direct download ----------

  async function downloadOne(entry) {
    if (jobOf(entry.link)) return; // already downloading
    entry.button.disabled = true;
    try {
      await send({ type: "download", items: [{
        videoId: entry.link, quality: DEFAULT_QUALITY,
      }] });
      toast(`Download started (${DEFAULT_QUALITY}p)`);
    } catch (error) {
      toast(error.message);
    } finally {
      entry.button.disabled = false;
    }
  }

  // ---------- Loop ----------

  let queued = false;
  const placeSoon = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; placeCards(); });
  };
  addEventListener("scroll", placeSoon, { capture: true, passive: true });
  addEventListener("resize", placeSoon, { passive: true });

  // social.js already runs YTD.start — state is kept fresh there. We only need our own
  // scan tick for the thumbnail layer.
  setInterval(scan, 1000);
  scan();
})();
