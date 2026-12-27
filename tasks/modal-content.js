// Tasks pop-up over the page: the real Tasks list in a box over the page, opened with a shortcut
// (Ctrl+Alt by default; all of it is in Tasks > ⚙ Settings, the numbers and their defaults in modal-config.js).
// * toggle mode: press and let go to open it, again (or Esc, or a click outside it) to close it
// * hold mode: it shows while the keys are held and hides when you let go; let go with the mouse on it and
//   it stays until the mouse leaves (click in it and it stays like toggle mode)
// * runs in every frame of the page, because the keys go to the frame you last clicked in; the top frame
//   draws the pop-up, sub-frames only pass the shortcut on (through the background)
// * adds nothing to the page until first used, then one fixed box: the page never moves or resizes
(() => {
  if (window.__tasksModalLoaded) return;
  window.__tasksModalLoaded = true;

  const { MSG, VIEW, STYLE, load, onChange, createChord } = TasksModal;
  const isTop = window.top === window;
  let settings = null;                           // null until loaded: the shortcut does nothing before that
  const chord = createChord(() => settings || Object.assign(TasksModal.normalize(), { on: false }));
  let holdTimer = 0;

  // After the extension is reloaded this old copy can't talk to it any more: stop.
  let dead = false;
  function alive() {
    if (!dead && chrome.runtime && chrome.runtime.id) return true;
    dead = true;
    if (host) host.remove();
    host = null;
    return false;
  }

  function run(r, e) {
    if (!r) return;
    if (r.consume && e) { e.preventDefault(); e.stopPropagation(); }
    if (r.action === "arm") {
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => run(chord.tick(performance.now())), settings.holdDelayMs);
      return;
    }
    if (r.action) act(r.action);
  }
  function act(action) {
    if (isTop) apply(action);
    else chrome.runtime.sendMessage({ type: MSG.FRAME, action }).catch(() => {});
  }
  addEventListener("keydown", e => {
    if (!alive() || !settings) return;
    if (e.key === "Escape" && !e.repeat) {
      if (isTop) { if (state !== "closed" && settings.closeOnEsc) { e.preventDefault(); e.stopPropagation(); close(); } }
      else act("esc");
      return;
    }
    run(chord.down(e, performance.now()), e);
  }, true);
  addEventListener("keyup", e => { if (alive() && settings) run(chord.up(e, performance.now()), e); }, true);
  addEventListener("pointerdown", () => chord.pointer(), true);
  addEventListener("blur", () => {
    if (!alive()) return;
    clearTimeout(holdTimer);
    run(chord.blur());
    if (isTop) setTimeout(focusMoved, 0);
  });

  if (!isTop) {
    load().then(s => { settings = s; });
    onChange(s => { settings = s; });
    return;
  }

  // ---------------- the pop-up (top frame only) ----------------
  let host = null, wrap = null, panel = null, frame = null;
  let state = "closed";                          // closed | open (toggle, or clicked in) | held (keys down) | sticky (kept by the mouse)
  let prevFocus = null, wantFocus = false, hideTimer = 0, leaveTimer = 0;
  const extOrigin = new URL(chrome.runtime.getURL("")).origin;

  const CSS = `
    #wrap{position:fixed;inset:0;z-index:${STYLE.zIndex};display:none;box-sizing:border-box;padding:${STYLE.marginPx}px}
    #wrap.shown{display:flex}
    #wrap.center{align-items:center;justify-content:center} #wrap.top{align-items:flex-start;justify-content:center}
    #wrap.left{align-items:center;justify-content:flex-start} #wrap.right{align-items:center;justify-content:flex-end}
    #back{position:absolute;inset:0;background:rgba(${STYLE.backdropColor},var(--dim));opacity:0;transition:opacity var(--anim) ease-out}
    #panel{position:relative;flex:none;width:min(var(--w),${STYLE.maxViewportPct}vw);height:var(--h);max-height:${STYLE.maxViewportPct}vh;
      background:${STYLE.panelColor};border-radius:${STYLE.radiusPx}px;box-shadow:${STYLE.shadow};overflow:hidden;
      opacity:0;transform:scale(${STYLE.scale});transition:opacity var(--anim) ease-out,transform var(--anim) ease-out}
    #wrap.open #back{opacity:1} #wrap.open #panel{opacity:var(--op);transform:none}
    iframe{display:block;width:100%;height:100%;border:0;color-scheme:light}
    @media (prefers-reduced-motion:reduce){#back,#panel{transition:none}}
    @media print{#wrap{display:none!important}}`;

  function build() {
    host = document.createElement("div");
    host.style.cssText = "all:initial;position:fixed;top:0;left:0;width:0;height:0";
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = CSS;
    wrap = document.createElement("div"); wrap.id = "wrap";
    const back = document.createElement("div"); back.id = "back";
    back.addEventListener("mousedown", e => e.preventDefault());               // the page keeps its caret
    back.addEventListener("click", () => { if (state !== "held" && settings.closeOnOutside) close(); });
    wrap.addEventListener("wheel", e => { if (e.target === back) e.preventDefault(); }, { passive: false });   // the page doesn't scroll behind
    panel = document.createElement("div"); panel.id = "panel";
    panel.addEventListener("mouseenter", () => clearTimeout(leaveTimer));
    panel.addEventListener("mouseleave", () => {
      clearTimeout(leaveTimer);
      if (state === "sticky") leaveTimer = setTimeout(() => { if (state === "sticky" && !focusInside()) close(); }, settings.leaveHideMs);
    });
    wrap.append(back, panel);
    root.append(style, wrap);
    restyle();
  }
  function restyle() {
    if (!wrap) return;
    const s = settings;
    wrap.style.setProperty("--w", s.width + "px");
    wrap.style.setProperty("--h", s.height + "vh");
    wrap.style.setProperty("--dim", String(s.backdrop / 100));
    wrap.style.setProperty("--op", String(s.opacity / 100));
    wrap.style.setProperty("--anim", s.animMs + "ms");
    for (const p of Object.keys(TasksModal.POSITIONS)) wrap.classList.toggle(p, p === s.position);
  }
  function makeFrame() {
    frame = document.createElement("iframe");
    frame.title = "Tasks";
    frame.allow = "clipboard-write *";
    frame.addEventListener("load", tellOpened);
    frame.src = chrome.runtime.getURL(`tasks/tasks.html?view=${VIEW}`);
    panel.append(frame);
  }
  const focusInside = () => !!host && document.activeElement === host;
  const overPanel = () => !!panel && panel.matches(":hover");
  function tellOpened() {
    if (state === "closed" || !frame.contentWindow) return;
    frame.contentWindow.postMessage({ type: MSG.OPENED, focus: wantFocus }, extOrigin);
  }

  function open(how) {
    if (!alive()) return;
    if (!host) build();
    if (!host.isConnected) document.documentElement.appendChild(host);
    if (!frame) makeFrame();                     // made on first use, then kept (what you typed stays)
    clearTimeout(hideTimer); clearTimeout(leaveTimer);
    state = how;
    wantFocus = how === "open";
    if (wantFocus) {
      const a = document.activeElement;
      prevFocus = a && a !== host && a !== document.body ? a : null;
    }
    wrap.classList.add("shown");
    void wrap.offsetWidth;                       // start the fade from the hidden look
    wrap.classList.add("open");
    if (wantFocus) frame.focus({ preventScroll: true });
    tellOpened();
  }
  function close() {
    clearTimeout(leaveTimer); clearTimeout(holdTimer);
    if (state === "closed") return;
    state = "closed";
    chord.shown = false;
    wrap.classList.remove("open");
    if (focusInside()) {                         // give the keyboard back to the page
      if (prevFocus && prevFocus.isConnected) prevFocus.focus({ preventScroll: true });
      else frame.blur();
    }
    prevFocus = null;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (state === "closed") wrap.classList.remove("shown"); }, settings.animMs);
  }
  // Clicked into the pop-up while it was only held or kept by the mouse: now it stays like toggle mode.
  function focusMoved() { if ((state === "sticky" || state === "held") && focusInside()) state = "open"; }

  function apply(action) {
    if (!settings || !settings.on) return;
    if (action === "toggle") { if (state === "closed") open("open"); else close(); }
    else if (action === "show") { if (state === "closed") open("held"); }
    else if (action === "hide") {
      if (state !== "held") return;
      if (focusInside()) state = "open";
      else if (settings.holdStayOnMouse && overPanel()) state = "sticky";
      else close();
    }
    else if (action === "esc") { if (state !== "closed" && settings.closeOnEsc) close(); }
  }

  chrome.runtime.onMessage.addListener(msg => {
    if (!msg || !alive()) return;
    if (msg.type === MSG.CLOSE) close();
    else if (msg.type === MSG.TOGGLE) apply("toggle");
    else if (msg.type === MSG.FRAME) apply(msg.action);
  });
  onChange(s => {
    settings = s;
    if (!s.on) close();
    restyle();
  });
  load().then(s => { settings = s; restyle(); });
})();
