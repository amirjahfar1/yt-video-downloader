// Instagram reels gallery: checkbox + download button on every reel thumbnail,
// and a floating bar at the bottom to download the selected ones in one batch.
// Loaded after common.js and social.js; runs only on Instagram.

(() => {
  if (!/(^|\.)instagram\.com$/.test(location.hostname)) return;
  const { ACTIVE, state, el, icon, send, shield, load, qualityRows, toast } = YTD;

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
  const selected = new Set(); // canonical reel URLs
  let panel = null; // single-reel quality panel {root, body, entry}
  let bar = null; // bottom floating bar {root, count, quality, start}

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
      type: "button", class: "ytd-dl-button ytd-dl-ig-mini", title: "Download this reel",
      onclick: (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (panel?.entry === entry) closePanel();
        else openPanel(entry);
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
    if (panel) placePanel();
  }

  function scan() {
    if (!document.body) return;
    if (!layer.isConnected) document.body.append(layer);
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
      if (panel?.entry === entry) closePanel();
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
      return;
    }
    if (!bar) {
      const count = el("b");
      const quality = el("select", { class: "ytd-dl-ig-quality" },
        ...QUALITIES.map(([value, name]) => el("option", { value }, name)));
      quality.value = "1080";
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

  // ---------- Single-reel quality panel ----------

  function openPanel(entry) {
    closePanel();
    const body = el("div", { class: "ytd-dl-body" });
    const root = el("div", { class: "ytd-dl-panel" },
      el("div", { class: "ytd-dl-head" }, el("strong", {}, "Download reel"),
        el("button", { class: "ytd-dl-close", type: "button", title: "Close",
          ariaLabel: "Close", onclick: closePanel }, "×")),
      body);
    shield(root);
    const target = (panel = { root, body, entry });
    layer.append(root);
    placePanel();
    const link = entry.link;
    load(body, () => panel === target, "Checking available qualities...",
      () => send({ type: "formats", videoId: link }),
      (data) => {
        body.replaceChildren(...qualityRows(data, async (item) => {
          try {
            await send({ type: "download", items: [item] });
            closePanel();
            toast("Download started");
          } catch (error) {
            toast(error.message);
          }
        }));
        placePanel();
      });
  }

  function closePanel() {
    panel?.root.remove();
    panel = null;
  }

  function placePanel() {
    if (!panel) return;
    const anchor = panel.entry.anchor.getBoundingClientRect();
    const width = panel.root.offsetWidth || 330;
    const height = panel.root.offsetHeight || 240;
    const left = Math.min(Math.max(anchor.left, 8), innerWidth - width - 8);
    const top = Math.max(Math.min(anchor.bottom + 8, innerHeight - height - 8), 8);
    panel.root.style.transform = `translate(${left}px, ${top}px)`;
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
