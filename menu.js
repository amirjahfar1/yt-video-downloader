// "Download video" in the right-click menu: a small quality panel on any page.
// Loaded by background.js, after common.js, when the menu item is clicked.

var openYtdMenu = globalThis.openYtdMenu || (() => {
  const { state, el, send, shield, qualityRows, load, parseLink, toast } = YTD;
  let root = null;

  const close = () => { root?.remove(); root = null; };

  return (link) => {
    close();
    // Pages without our own script still need the progress card.
    if (!state.started) YTD.start({ onChange() {}, tick() {}, isMine: () => false });
    const body = el("div", { class: "ytd-dl-body" });
    const mine = (root = el("div", { class: "ytd-dl-panel ytd-dl-menu" },
      el("div", { class: "ytd-dl-head" }, el("strong", {}, "Download"),
        el("button", { class: "ytd-dl-close", type: "button", title: "Close", ariaLabel: "Close", onclick: close }, "×")),
      body));
    shield(mine);
    (document.fullscreenElement || document.body).append(mine);
    load(body, () => root === mine, "Looking for the video...", async () => send({ type: "formats", videoId: parseLink(link) }), (data) => {
      body.replaceChildren(...qualityRows(data, async (item) => {
        try {
          await send({ type: "download", items: [item] });
          close();
          toast("Download started");
        } catch (error) {
          toast(error.message);
        }
      }));
    });
  };
})();
