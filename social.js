// Download button on videos of Instagram, X, TikTok, Facebook, Pinterest and others.
// The buttons live in a layer of their own, positioned over each video, so the
// site's own page structure is never touched. Loaded after common.js.

(() => {
  const { ACTIVE, state, el, icon, send, shield, stop, statusText, qualityRows, load, toast, progress } = YTD;
  const MIN_WIDTH = 160;
  const MIN_HEIGHT = 120;
  const PLAYERS = 'video, iframe[src*="dailymotion.com/player"]'; // Dailymotion plays inside a frame

  // ---------- Which post does a video belong to? ----------

  const pathOf = (link) => new URL(link, location.href);
  const linksIn = (node) => (node ? [...node.querySelectorAll("a[href]")].map((a) => a.href) : []);

  // First link that `parse` understands. Inside a post only its own links count: using the
  // page address there could download a different video. Without a post, use the page address.
  function firstLink(post, parse) {
    for (const link of post ? linksIn(post) : [location.href]) {
      const found = parse(pathOf(link));
      if (found) return found;
    }
    return null;
  }

  const SITES = {
    "instagram.com": (video) => firstLink(video.closest("article"), ({ pathname }) => {
      const match = pathname.match(/\/(p|reels?|tv)\/([\w-]{5,})/);
      return match && `https://www.instagram.com/${match[1] === "reels" ? "reel" : match[1]}/${match[2]}/`;
    }),
    "x.com": (video) => firstLink(video.closest("article"), ({ pathname }) => {
      const match = pathname.match(/^\/(\w+)\/status\/(\d+)/);
      return match && `https://x.com/${match[1]}/status/${match[2]}`;
    }),
    "tiktok.com": (video) => {
      const id = video.closest('[id^="xgwrapper-"]')?.id.match(/(\d{15,})/)?.[1];
      const parse = ({ pathname }) => {
        const match = pathname.match(/^\/@([\w.-]*)\/video\/(\d+)/);
        return match && (!id || match[2] === id) ? `https://www.tiktok.com/@${match[1] || "_"}/video/${match[2]}` : null;
      };
      return firstLink(video.closest("article"), parse) || (id ? `https://www.tiktok.com/@_/video/${id}` : null);
    },
    "facebook.com": (video) => {
      const id = video.closest("[data-video-id]")?.dataset.videoId;
      if (/^\d+$/.test(id)) return `https://www.facebook.com/watch/?v=${id}`;
      return firstLink(video.closest('[role="article"]'), ({ pathname, searchParams }) => {
        const reel = pathname.match(/^\/reel\/(\d+)/);
        if (reel) return `https://www.facebook.com/reel/${reel[1]}`;
        const found = pathname.match(/\/videos\/(?:[^/]+\/)?(\d+)/)?.[1] || (/^\/(watch\/?|video\.php)$/.test(pathname) && searchParams.get("v"));
        return /^\d+$/.test(found) ? `https://www.facebook.com/watch/?v=${found}` : null;
      });
    },
    "linkedin.com": (video) => {
      const urn = video.closest('[data-urn*="urn:li:activity:"], [data-id*="urn:li:activity:"]');
      const id = (urn?.dataset.urn || urn?.dataset.id || location.href).match(/activity[:-](\d+)/)?.[1];
      if (id) return `https://www.linkedin.com/feed/update/urn:li:activity:${id}/`;
      return /^\/posts\/[\w%-]+/.test(location.pathname) ? location.origin + location.pathname : null;
    },
    "dailymotion.com": () => {
      const id = location.pathname.match(/\/video\/(\w+)/)?.[1];
      return id ? `https://www.dailymotion.com/video/${id}` : null;
    },
    "twitch.tv": () => {
      const clip = location.hostname === "clips.twitch.tv"
        ? location.pathname.match(/^\/([\w-]+)$/)?.[1] : location.pathname.match(/\/clip\/([\w-]+)/)?.[1];
      if (clip) return `https://clips.twitch.tv/${clip}`;
      const id = location.pathname.match(/^\/videos\/(\d+)/)?.[1];
      return id ? `https://www.twitch.tv/videos/${id}` : null;
    },
    "bilibili.com": () => {
      const id = location.pathname.match(/\/video\/((?:BV|av)\w+)/)?.[1];
      return id ? `https://www.bilibili.com/video/${id}` : null;
    },
    "bsky.app": (video) => firstLink(video.closest('[data-testid^="feedItem"], [data-testid^="postThreadItem"]'), ({ pathname }) => {
      const match = pathname.match(/^\/profile\/([\w.:-]+)\/post\/(\w+)/);
      return match && `https://bsky.app/profile/${match[1]}/post/${match[2]}`;
    }),
  };
  SITES["twitter.com"] = SITES["x.com"];

  // Pins in a grid link to themselves. Anything outside the grid is the pin the page is about.
  const pinterest = (video) => firstLink(video.closest('[data-grid-item], [data-test-id="pinWrapper"]'), ({ pathname }) => {
    const id = pathname.match(/^\/pin\/(?:[^/]*--)?(\d+)/)?.[1];
    return id && `https://www.pinterest.com/pin/${id}/`;
  });

  // Video pins in a grid only get a <video> while they play, so also look for their video marks.
  function pinterestPlayers() {
    const pins = [...document.querySelectorAll('[data-test-id="pinrep-video"], [data-test-id="PinTypeIdentifier"]')]
      .filter((mark) => mark.dataset.testId === "pinrep-video" || /\d:\d\d/.test(mark.textContent))
      .map((mark) => mark.closest('[data-test-id="pinWrapper"], [data-grid-item]')).filter(Boolean);
    const videos = [...document.querySelectorAll("video")].filter((video) => !pins.some((pin) => pin.contains(video)));
    return new Set([...pins, ...videos]);
  }

  const onPinterest = /(^|\.)pinterest\./.test(location.hostname);
  const players = onPinterest ? pinterestPlayers : () => document.querySelectorAll(PLAYERS);
  const linkFor = onPinterest ? pinterest
    : SITES[Object.keys(SITES).find((site) => `.${location.hostname}`.endsWith(`.${site}`))];
  if (!linkFor) return;

  // ---------- Buttons ----------

  const layer = el("div", { class: "ytd-dl-layer" });
  const buttons = new Map(); // video element -> {root, text, link, hovering}
  let panel = null; // {root, body, entry}

  function visibleBox(video) {
    const box = video.getBoundingClientRect();
    if (box.width < MIN_WIDTH || box.height < MIN_HEIGHT) return null;
    if (box.bottom < 60 || box.top > innerHeight - 40 || box.right < 60 || box.left > innerWidth - 60) return null;
    // Hidden behind a dialog? Then the element on top is in a dialog that the video is not in.
    const x = Math.min(Math.max(box.left + box.width / 2, 0), innerWidth - 1);
    const y = Math.min(Math.max(box.top + box.height / 2, 0), innerHeight - 1);
    const dialog = document.elementFromPoint(x, y)?.closest('[role="dialog"], [aria-modal="true"]');
    return dialog && !dialog.contains(video) ? null : box;
  }

  function createButton(video) {
    const entry = { video, link: null, hovering: false, text: el("span") };
    entry.root = el("button", {
      class: "ytd-dl-button", type: "button",
      onclick: () => {
        const job = jobOf(entry.link);
        if (panel?.entry === entry) closePanel();
        else if (job) stop([job]);
        else openPanel(entry);
      },
      onmouseenter: () => { entry.hovering = true; render(entry); },
      onmouseleave: () => { entry.hovering = false; render(entry); },
    }, icon(), entry.text);
    shield(entry.root);
    layer.append(entry.root);
    buttons.set(video, entry);
    return entry;
  }

  const jobOf = (link) => state.jobs.findLast((job) => job.videoId === link && ACTIVE.includes(job.status));

  function render(entry) {
    const job = jobOf(entry.link);
    const open = panel?.entry === entry;
    const done = !job && state.downloaded.has(entry.link);
    const text = job ? (entry.hovering ? "Stop" : statusText(job)) : done ? (entry.hovering || open ? "Download again" : "Downloaded") : "Download";
    if (entry.text.textContent !== text) entry.text.textContent = text;
    entry.root.classList.toggle("ytd-dl-busy", Boolean(job));
    entry.root.classList.toggle("ytd-dl-done", done);
    entry.root.classList.toggle("ytd-dl-open", open);
  }

  // Once a second: find videos and the posts they belong to.
  function scan() {
    if (!document.body) return;
    if (!layer.isConnected) document.body.append(layer);
    const found = new Set();
    for (const video of players()) {
      const link = visibleBox(video) && linkFor(video);
      if (!link) continue;
      found.add(video);
      const entry = buttons.get(video) || createButton(video);
      if (entry.link !== link) {
        if (panel?.entry === entry) closePanel();
        entry.link = link;
      }
      render(entry);
    }
    for (const [video, entry] of buttons) {
      if (found.has(video)) continue;
      if (panel?.entry === entry) closePanel();
      entry.root.remove();
      buttons.delete(video);
    }
    place();
  }

  // On every scroll: keep the buttons on their videos.
  function place() {
    for (const [video, { root }] of buttons) {
      const box = video.getBoundingClientRect();
      root.style.transform = `translate(${Math.max(box.left, 0) + 12}px, ${Math.max(box.top, 0) + 12}px)`;
    }
    if (!panel) return;
    const box = panel.entry.root.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = panel.root;
    const left = Math.min(Math.max(box.left, 8), innerWidth - width - 8);
    const top = Math.max(Math.min(box.bottom + 8, innerHeight - height - 8), 8);
    panel.root.style.transform = `translate(${left}px, ${top}px)`;
  }

  // ---------- Panel ----------

  function openPanel(entry) {
    closePanel();
    const body = el("div", { class: "ytd-dl-body" });
    const root = el("div", { class: "ytd-dl-panel" },
      el("div", { class: "ytd-dl-head" }, el("strong", {}, "Download"),
        el("button", { class: "ytd-dl-close", type: "button", title: "Close", ariaLabel: "Close", onclick: closePanel }, "×")),
      body);
    shield(root);
    const target = (panel = { root, body, entry });
    layer.append(root);
    render(entry);
    const link = entry.link;
    load(body, () => panel === target, "Checking available qualities...", () => send({ type: "formats", videoId: link }), (data) => {
      body.replaceChildren(...qualityRows(data, async (item) => {
        try {
          await send({ type: "download", items: [item] });
          closePanel();
          toast("Download started");
        } catch (error) {
          toast(error.message);
        }
      }));
      place();
    });
    place();
  }

  function closePanel() {
    const entry = panel?.entry;
    panel?.root.remove();
    panel = null;
    if (entry) render(entry);
  }

  // Right-click: remember the video under the mouse, and show Chrome's menu even where the
  // site has its own one (Shift + right-click still opens that).
  addEventListener("contextmenu", (event) => {
    const { clientX: x, clientY: y } = event;
    const video = [...players()].find((item) => {
      const box = visibleBox(item);
      return box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    });
    state.menuLink = linkFor(video || event.target) || null;
    if (video && !event.shiftKey) event.stopImmediatePropagation();
  }, true);

  let queued = false;
  const placeSoon = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; place(); });
  };
  addEventListener("scroll", placeSoon, { capture: true, passive: true });
  addEventListener("resize", placeSoon, { passive: true });
  progress.classList.add("ytd-dl-on-top");
  YTD.start({
    tick: scan,
    onChange: () => buttons.forEach(render),
    isMine: (job) => [...buttons.values()].some((entry) => entry.link === job.videoId),
  });
})();
