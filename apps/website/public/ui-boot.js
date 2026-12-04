// Screens built with Hark's new interface paint its shell colour, and ask for
// its font, before anything else loads, so the old green theme never flashes
// and text is set once. The list of screens grows as they are converted; it
// matches `usesAppFrame` in the client.
(() => {
  try {
    const path = window.location.pathname;
    if (!/^\/dashboard\/teams\/[^/]+\/pages\/?$/.test(path) && path !== "/dev/ui") return;
    document.documentElement.dataset.ui = "dark";
    const font = document.createElement("link");
    font.rel = "preload";
    font.as = "font";
    font.type = "font/woff2";
    font.crossOrigin = "anonymous";
    font.href = "/fonts/inter-variable.woff2";
    document.head.appendChild(font);
  } catch {}
})();