// Pinterest grid: checkbox on every video pin, and a floating bar at the bottom
// to download the selected ones in one batch at 720p. The single-pin download
// button is still added by social.js; this module only adds the selection UI.
// Loaded after common.js and social.js; runs only on Pinterest.

(() => {
  if (!/(^|\.)pinterest\.[a-z.]+$/.test(location.hostname)) return;
  const { state, el, shield, send, toast } = YTD;

  const DEFAULT_QUALITY = 720;
  const QUALITIES = [
    [9999, "Best available"], [1080, "1080p"], [720, "720p"],
    [480, "480p"], ["mp3", "Audio only (MP3)"],
  ];
  const MIN_SIZE = 100;
  const PIN = '[data-test-id="pinWrapper"], [data-grid-item]';

  const pinLink = ({ pathname }) => {
    const id = pathname.match(/^\/pin\/(?:[^/]*--)?(\d+)/)?.[1];
    return id ? `https://www.pinterest.com/pin/${id}/` : null;
  };
  const pathOf = (link) => new URL(link, location.href);
  const linksIn = (node) => (node ? [...node.querySelectorAll("a[href]")].map((a) => a.href) : []);
  const firstLink = (node, parse) => {
    for (const link of linksIn(node)) {
      const found = parse(pathOf(link));
      if (found) return found;
    }
    return null;
  };

  // ---------- State ----------

  const SELECTED_KEY = "ytd-dl-pt-selected";
  const readSelected = () => {
    try { return new Set(JSON.parse(sessionStorage.getItem(SELECTED_KEY) || "[]")); }
    catch { return new Set(); }
  };
  const saveSelected = () => {
    try { sessionStorage.setItem(SELECTED_KEY, JSON.stringify([...selected])); } catch {}
  };
  const selected = readSelected();

  const layer = el("div", { class: "ytd-dl-layer ytd-dl-ig-layer" });
  const cards = new Map(); // pin element -> {root, link, check}
  let bar = null;
  let viewerCheck = null;

  // ---------- Pin detection ----------

  // Mirrors social.js's video-pin detection: the mark lives either inside a <video>
  // thumbnail card or as a text duration ("0:09") in the pin's type identifier.
  function findPins() {
    const out = new Map();
    const marks = [...document.querySelectorAll('[data-test-id="pinrep-video"], [data-test-id="PinTypeIdentifier"]')]
      .filter((mark) => mark.dataset.testId === "pinrep-video" || /\d:\d\d/.test(mark.textContent));
    for (const mark of marks) {
      const pin = mark.closest(PIN);
      if (!pin || out.has(pin)) continue;
      const box = pin.getBoundingClientRect();
      if (box.width < MIN_SIZE || box.height < MIN_SIZE) continue;
      if (box.bottom < -400 || box.top > innerHeight + 400) continue;
      if (isOpenPin(pin)) continue; // the pin on its own page: handled by viewerCheck
      const link = firstLink(pin, pinLink);
      if (!link) continue;
      out.set(pin, link);
    }
    return out;
  }

  // Same idea as social.js: the pin that is open on its own page either has no self-link
  // or its card is wider than the video (it holds the description panel).
  function isOpenPin(card) {
    if (!pinLink(location)) return false;
    const hasSelfLink = linksIn(card).some((link) => pinLink(pathOf(link)));
    if (!hasSelfLink) return true;
    const cardBox = card.getBoundingClientRect();
    const video = card.querySelector("video, img");
    if (!video) return cardBox.width > 600;
    return cardBox.width > video.getBoundingClientRect().width * 1.4;
  }

  function createCard(pin, link) {
    const entry = { pin, link };
    entry.check = el("input", {
      type: "checkbox", class: "ytd-dl-ig-check", title: "Select for batch download",
      onchange: () => {
        if (entry.check.checked) selected.add(entry.link);
        else selected.delete(entry.link);
        renderBar();
      },
    });
    shield(entry.check);
    entry.root = el("div", { class: "ytd-dl-ig-card" }, entry.check);
    cards.set(pin, entry);
    layer.append(entry.root);
    return entry;
  }

  function placeCards() {
    for (const entry of cards.values()) {
      const box = entry.pin.getBoundingClientRect();
      entry.root.style.transform = `translate(${box.left}px, ${box.top}px)`;
      entry.root.style.width = `${box.width}px`;
      entry.root.style.height = `${box.height}px`;
    }
  }

  function scan() {
    if (!document.body) return;
    if (!layer.isConnected) document.body.append(layer);
    layer.hidden = viewerOpen();
    updateViewerCheck();
    if (layer.hidden) { renderBar(); return; }
    const found = findPins();
    for (const [pin, link] of found) {
      let entry = cards.get(pin);
      if (!entry) entry = createCard(pin, link);
      if (entry.link !== link) {
        selected.delete(entry.link);
        entry.link = link;
      }
      entry.check.checked = selected.has(link);
    }
    for (const [pin, entry] of cards) {
      if (found.has(pin)) continue;
      entry.root.remove();
      cards.delete(pin);
    }
    placeCards();
    renderBar();
  }

  function viewerOpen() {
    if (pinLink(location)) return true;
    for (const dialog of document.querySelectorAll('[role="dialog"]')) {
      const box = dialog.getBoundingClientRect();
      if (box.width > innerWidth * 0.5 && box.height > innerHeight * 0.5) return true;
    }
    return false;
  }

  function updateViewerCheck() {
    const link = viewerOpen() ? pinLink(location) : null;
    const video = link && [...document.querySelectorAll("video")]
      .map((v) => ({ v, box: v.getBoundingClientRect() }))
      .filter((x) => x.box.width > 200 && x.box.height > 200)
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
      const root = el("label", { class: "ytd-dl-ig-viewer-check", title: "Add this pin to the batch" },
        check, el("span", {}, "Select"));
      shield(root);
      document.body.append(root);
      viewerCheck = { root, check, link };
    }
    viewerCheck.link = link;
    viewerCheck.check.checked = selected.has(link);
    // social.js pushes its icon to left:72 on an open pin (Pinterest's back arrow
    // sits at the top-left). Our Select chip sits to the right of that.
    const box = video.box;
    viewerCheck.root.style.transform = `translate(${box.left + 72 + 44}px, ${box.top + 12}px)`;
  }

  // ---------- Floating bar ----------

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
      const root = el("div", { class: "ytd-dl-ig-bar", role: "region", ariaLabel: "Pin downloads" },
        el("div", { class: "ytd-dl-ig-bar-count" }, count),
        el("label", { class: "ytd-dl-ig-bar-quality" }, el("span", {}, "Quality"), quality),
        el("div", { class: "ytd-dl-ig-bar-actions" }, clear, start));
      shield(root);
      bar = { root, count, quality, start };
      document.body.append(root);
    }
    const n = selected.size;
    bar.count.textContent = `${n} pin${n === 1 ? "" : "s"} selected`;
    bar.start.textContent = `Download ${n}`;
    bar.root.classList.toggle("ytd-dl-ig-bar-compact", viewerOpen());
    if (viewerCheck) viewerCheck.check.checked = selected.has(viewerCheck.link);
    saveSelected();
  }

  function clearSelection() {
    selected.clear();
    cards.forEach((entry) => { entry.check.checked = false; });
    renderBar();
  }

  async function startBatch() {
    const value = bar.quality.value;
    const quality = value === "mp3" ? "mp3" : Number(value);
    const title = "Pinterest";
    const items = [...selected].map((videoId, index) => ({
      videoId, quality, playlistTitle: title, source: title, index: index + 1,
    }));
    bar.start.disabled = true;
    try {
      await send({ type: "download", items });
      toast(`${items.length} pin${items.length === 1 ? "" : "s"} queued`);
      clearSelection();
    } catch (error) {
      toast(error.message);
    } finally {
      if (bar) bar.start.disabled = false;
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

  setInterval(scan, 1000);
  scan();
})();
