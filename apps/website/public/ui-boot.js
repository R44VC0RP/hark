// Dashboard and invite screens use Hark's dark UI system: paint the shell
// colour and preload Inter before the first frame so the marketing green never
// flashes and text lays out once.
(() => {
  try {
    const path = window.location.pathname;
    const isDashboard = path === "/dashboard" || path.startsWith("/dashboard/");
    const isJoin = path === "/join" || path.startsWith("/join/");
    if (!isDashboard && !isJoin && path !== "/dev/ui") return;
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
