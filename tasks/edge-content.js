// Auto-hide Tasks: a slim tab on the edge of the page. Rest the mouse on it and the Tasks panel slides
// out over the page; move away and it hides again.
// (Chrome's own side panel can't do this: it can't shrink to a strip, and only opens from a click or a key.)
// * opens after a short rest, so passing by on the way to the scroll bar doesn't open it
// * hides after a short grace time, and not while you are typing, dragging or in a menu (the panel says when)
// * never takes the keyboard from the page: only a click inside the panel does
// * not shown while the side panel is docked in this window
(() => {
  if (window.top !== window || window.__tasksEdgeLoaded) return;
  window.__tasksEdgeLoaded = true;

  const { MSG, DOCK_PORT, VIEW, LOADING, load, onChange } = TasksEdge;
  const extOrigin = new URL(chrome.runtime.getURL("")).origin;
  const OPEN_DELAY_MS = 150, HIDE_DELAY_MS = 450, SLIDE_MS = 160;

  let settings = null, docked = false;
  let host = null, box = null, frame = null;
  let open = false, inside = false, busy = false;
  let openTimer = 0, hideTimer = 0;

  const CSS = `
    #box{position:fixed;top:0;bottom:0;width:min(380px,90vw);z-index:2147483645;pointer-events:none;
      transition:transform ${SLIDE_MS}ms ease-out}
    #box.right{right:0;transform:translateX(100%)} #box.left{left:0;transform:translateX(-100%)}
    #box.open{transform:none;pointer-events:auto}
    #panel{position:absolute;inset:0;background:#fff;visibility:hidden;transition:visibility 0s ${SLIDE_MS}ms}
    #box.open #panel{visibility:visible;transition-delay:0s;box-shadow:0 0 18px rgba(0,0,0,.35)}
    iframe{display:block;width:100%;height:100%;border:0;color-scheme:light}
    iframe.loading{opacity:0}                    /* not visibility:hidden: Chrome stops drawing hidden frames */
    #ph{position:absolute;inset:0;display:flex;align-items:flex-start;justify-content:center;padding-top:60px;
      background:${LOADING.background};color:${LOADING.color};font:13px system-ui,"Segoe UI",sans-serif}
    #ph[hidden]{display:none}
    #tab{position:absolute;top:50%;width:16px;height:92px;margin-top:-46px;padding:0;border:0;pointer-events:auto;cursor:pointer;
      background:#0f548c;color:#fff;font:600 11px/16px system-ui,"Segoe UI",sans-serif;letter-spacing:.5px;writing-mode:vertical-rl;
      text-align:center;opacity:.75;box-shadow:0 1px 5px rgba(0,0,0,.35)}
    #tab:hover,#box.open #tab{opacity:1}
    .right #tab{right:100%;border-radius:6px 0 0 6px} .left #tab{left:100%;border-radius:0 6px 6px 0}
    @media (prefers-reduced-motion:reduce){#box,#panel{transition:none}}
    @media print{#box{display:none}}`;

  // After the extension is reloaded this old copy can't talk to it any more: take the tab away.
  function alive() {
    if (chrome.runtime && chrome.runtime.id) return true;
    if (host) host.remove();
    host = null;
    return false;
  }

  function build() {
    host = document.createElement("div");
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = CSS;
    box = document.createElement("div"); box.id = "box";
    const tab = document.createElement("button");
    tab.id = "tab"; tab.type = "button"; tab.tabIndex = -1; tab.textContent = "Tasks";
    tab.setAttribute("aria-label", "Show Tasks");
    tab.addEventListener("mousedown", e => e.preventDefault());    // keep the caret where it is on the page
    tab.addEventListener("click", show);
    const panel = document.createElement("div"); panel.id = "panel";
    box.append(tab, panel);
    box.addEventListener("mouseenter", () => {
      inside = true;
      clearTimeout(hideTimer);
      if (!open) { clearTimeout(openTimer); openTimer = setTimeout(show, OPEN_DELAY_MS); }
    });
    box.addEventListener("mouseleave", () => { inside = false; clearTimeout(openTimer); hideSoon(); });
    root.append(style, box);
  }

  function show() {
    clearTimeout(openTimer);
    if (!alive() || !host) return;
    if (!frame) {                                                  // made on first use, then kept
      frame = document.createElement("iframe");
      frame.title = "Tasks";
      frame.allow = "clipboard-write *";
      frame.src = chrome.runtime.getURL(`tasks/tasks.html?view=${VIEW}`);
      frame.className = "loading";                                 // until the tasks are drawn: the Loading line instead of white
      const ph = document.createElement("div"); ph.id = "ph"; ph.textContent = LOADING.text;
      box.querySelector("#panel").append(ph, frame);
      addEventListener("message", e => {
        if (!frame || e.source !== frame.contentWindow || e.origin !== extOrigin || !e.data || e.data.type !== MSG.PAINTED) return;
        frame.classList.remove("loading"); ph.hidden = true;
      });
    }
    open = true;
    box.classList.add("open");
  }
  function hide() {
    clearTimeout(openTimer); clearTimeout(hideTimer);
    if (!open) return;
    open = false;
    box.classList.remove("open");
    if (document.activeElement === host) frame.blur();             // give the keyboard back to the page
  }
  function hideSoon() {
    clearTimeout(hideTimer);
    if (open && !inside && !busy) hideTimer = setTimeout(hide, HIDE_DELAY_MS);
  }

  // Shows or removes the tab to match the settings and the docked side panel.
  function sync() {
    if (!settings) return;
    if (!settings.on || docked) {
      hide();
      if (host) host.style.display = "none";
      return;
    }
    if (!host) build();
    host.style.display = "";
    box.classList.toggle("left", settings.side === "left");
    box.classList.toggle("right", settings.side !== "left");
    if (!host.isConnected) document.documentElement.appendChild(host);
  }

  async function checkDocked() {
    if (!alive()) return;
    docked = !!(await chrome.runtime.sendMessage({ type: MSG.IS_DOCKED }).catch(() => false));
    sync();
  }

  chrome.runtime.onMessage.addListener(msg => {
    if (!msg) return;
    if (msg.type === MSG.BUSY) { busy = !!msg.busy; if (busy) clearTimeout(hideTimer); else hideSoon(); }
    else if (msg.type === MSG.HIDE) { busy = false; hide(); }
  });
  // The side panel connects to the tab in front of it. The connection breaks however the panel is closed.
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== DOCK_PORT) return;
    docked = true; sync();
    port.onDisconnect.addListener(() => { docked = false; sync(); });
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkDocked(); });
  onChange(s => { settings = s; sync(); });
  load().then(s => { settings = s; return checkDocked(); });
})();
