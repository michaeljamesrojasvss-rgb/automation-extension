// Tasks pop-up over the page: the real Tasks list in a box over the page, opened with a shortcut
// (Ctrl+Alt by default; all of it is in Tasks > ⚙ Settings, the numbers and their defaults in modal-config.js).
// * toggle mode: press and let go to open it, again (or Esc, or a click outside it) to close it
// * hold mode: it shows while the keys are held and hides when you let go; let go with the mouse on it and
//   it stays until the mouse leaves (click in it and it stays like toggle mode)
// * runs in every frame of the page, because the keys go to the frame you last clicked in; the top frame
//   draws the pop-up, sub-frames only pass the shortcut on (through the background)
// * adds nothing to the page until first used, then one fixed box: the page never moves or resizes
// * "Keep it open across pages and tabs" (off by default): opening or closing it in one tab does the same in
//   the others, and a page you go to shows it if it was open. Only the tab you can see draws it: a tab in the
//   background shows it when you go to it, and puts it away when you leave. On those pages it doesn't take the
//   keyboard unless that is turned on too (click in it to type).
// * always on top: it is shown in the browser's top layer (a modal dialog when it takes the keyboard, a popover
//   while only held), above every z-index, transform and stacking trick a page uses (Salesforce has many); if
//   the page opens its own dialog or popover afterwards, the pop-up moves back on top of it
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
  let host = null, pop = null, wrap = null, panel = null, frame = null;
  let state = "closed";                          // closed | open (toggle, or clicked in) | held (keys down) | sticky (kept by the mouse)
                                                 // | shown (open in another tab or page, without the keyboard)
  let prevFocus = null, wantFocus = false, leaveTimer = 0;
  let reshows = [];
  const extOrigin = new URL(chrome.runtime.getURL("")).origin;

  const CSS = `
    #wrap{position:fixed;inset:0;z-index:${STYLE.zIndex};box-sizing:border-box;padding:${STYLE.marginPx}px;margin:0;border:0;
      width:auto;height:auto;max-width:none;max-height:none;background:transparent;color:inherit;overflow:visible}
    #wrap[open]{display:flex;visibility:visible;pointer-events:auto}
    #wrap::backdrop{background:transparent}
    #pop{position:fixed;inset:0;margin:0;border:0;padding:0;width:auto;height:auto;background:transparent;overflow:visible}
    #pop:not(:popover-open){display:block;visibility:hidden;pointer-events:none}
    #wrap.center{align-items:center;justify-content:center} #wrap.top{align-items:flex-start;justify-content:center}
    #wrap.left{align-items:center;justify-content:flex-start} #wrap.right{align-items:center;justify-content:flex-end}
    #back{position:absolute;inset:0;background:rgba(${STYLE.backdropColor},var(--dim));opacity:0;transition:opacity var(--anim) ease-out}
    #panel{position:relative;flex:none;width:min(var(--w),${STYLE.maxViewportPct}vw);height:var(--h);max-height:${STYLE.maxViewportPct}vh;
      background:${STYLE.panelColor};border-radius:${STYLE.radiusPx}px;box-shadow:${STYLE.shadow};overflow:hidden;
      opacity:0;transform:scale(${STYLE.scale});transition:opacity var(--anim) ease-out,transform var(--anim) ease-out}
    #wrap.open #back{opacity:1} #wrap.open #panel{opacity:var(--op);transform:none}
    iframe{display:block;width:100%;height:100%;border:0;color-scheme:light}
    iframe.loading{opacity:0}                    /* not visibility:hidden: Chrome stops drawing hidden frames */
    #panel.wait{opacity:0!important}
    #ph{position:absolute;inset:0;display:flex;align-items:flex-start;justify-content:center;padding-top:60px;
      background:${STYLE.loading.background};color:${STYLE.loading.color};font:13px system-ui,"Segoe UI",sans-serif}
    #ph[hidden]{display:none}
    @media (prefers-reduced-motion:reduce){#back,#panel{transition:none}}
    @media print{#wrap{display:none!important}}`;

  function build() {
    host = document.createElement("div");
    host.style.cssText = `all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:${STYLE.zIndex}`;
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = CSS;
    // #pop (a popover) holds #wrap (a dialog): the dialog goes to the top layer as a modal when the pop-up takes
    // the keyboard; while only held, the popover goes there with the dialog simply marked open inside it
    // (showing a dialog any other way moves the keyboard into it). The Tasks frame never moves (that reloads it).
    pop = document.createElement("div"); pop.id = "pop";
    pop.popover = "manual";
    wrap = document.createElement("dialog"); wrap.id = "wrap";
    wrap.addEventListener("cancel", e => { e.preventDefault(); if (settings.closeOnEsc) close(); });   // Esc on the modal dialog
    // closed some other way (the event comes later, so a dialog shown again since is still open: leave that)
    wrap.addEventListener("close", () => { if (!wrap.open && state !== "closed") close(); });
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
    pop.append(wrap);
    root.append(style, pop);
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
    frame.className = "loading";                 // until the tasks are drawn (see painted): the Loading line, never white
    ph = document.createElement("div"); ph.id = "ph"; ph.textContent = STYLE.loading.text;
    panel.append(ph, frame);
  }
  const focusInside = () => !!host && document.activeElement === host;
  const overPanel = () => !!panel && panel.matches(":hover");
  function tellOpened() {
    if (state === "closed" || !frame.contentWindow) return;
    frame.contentWindow.postMessage({ type: MSG.OPENED, focus: wantFocus }, extOrigin);
  }

  // The Tasks page says when its tasks are on screen (MSG.PAINTED). Until then the box waits (settings.readyWaitMs at
  // most) and then shows the Loading line, so it never shows an empty white box.
  let ph = null, painted = false, waitTimer = 0;
  const unwait = () => { clearTimeout(waitTimer); if (panel) panel.classList.remove("wait"); };
  addEventListener("message", e => {
    if (!frame || e.source !== frame.contentWindow || e.origin !== extOrigin || !e.data || e.data.type !== MSG.PAINTED) return;
    painted = true;
    frame.classList.remove("loading");
    if (ph) ph.hidden = true;
    unwait();
  });
  function open(how) {
    if (!alive()) return;
    if (!host) build();
    if (!host.isConnected) document.documentElement.appendChild(host);
    if (!frame) makeFrame();                     // made on first use, then kept (what you typed stays)
    if (!painted) { panel.classList.add("wait"); clearTimeout(waitTimer); waitTimer = setTimeout(unwait, settings.readyWaitMs); }
    clearTimeout(leaveTimer);
    state = how;
    wantFocus = how === "open";
    if (wantFocus) {
      const a = document.activeElement;
      prevFocus = a && a !== host && a !== document.body ? a : null;
    }
    wrap.classList.remove("open");
    putOnTop();
    void wrap.offsetWidth;                       // start the fade from the hidden look
    wrap.classList.add("open");
    if (wantFocus) frame.focus({ preventScroll: true });
    tellOpened();
  }
  // Into the top layer: a modal dialog when it takes the keyboard (so it also works over a dialog the page
  // has open), a popover while only held (it must not take the keyboard). Last shown is on top.
  function putOnTop() {
    hideTop();
    try {
      if (wantFocus) wrap.showModal();
      else { pop.showPopover(); wrap.setAttribute("open", ""); }
    } catch (e) {                                // no top layer here: the highest z-index has to do
      wrap.setAttribute("open", "");
    }
  }
  function hideTop() {
    if (wrap.matches(":modal")) wrap.close(); else wrap.removeAttribute("open");
    try { if (pop.matches(":popover-open")) pop.hidePopover(); } catch (e) { /* not shown */ }
  }
  // The page opened its own dialog or popover over the pop-up: move back on top (not too often, in case the
  // page answers by doing the same).
  function pageWentOnTop(el) {
    if (state === "closed" || !el || el === host) return;
    const t = Date.now();
    reshows = reshows.filter(x => t - x < 1000);
    if (reshows.length >= STYLE.reshowPerSec) return;
    reshows.push(t);
    const hadFocus = focusInside();
    putOnTop();
    if (hadFocus || state === "open") frame.focus({ preventScroll: true });
  }
  addEventListener("toggle", e => { if (e.newState === "open") requestAnimationFrame(() => pageWentOnTop(e.target)); }, true);
  new MutationObserver(list => {
    for (const m of list) if (m.target.tagName === "DIALOG" && m.target.open) requestAnimationFrame(() => pageWentOnTop(m.target));
  }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["open"] });
  // share: tell the other tabs (a close the user made); a tab only putting it away for itself doesn't
  function close(share = true) {
    clearTimeout(leaveTimer); clearTimeout(holdTimer);
    if (state === "closed") return;
    if (share && settings.syncOpen) TasksModal.saveOpen(false);
    state = "closed";
    chord.shown = false;
    const hadFocus = focusInside();
    wrap.classList.remove("open");
    hideTop();                                   // at once: while a modal dialog is up the page can't take the keyboard back
    if (hadFocus) {                              // give the keyboard back to the page
      if (prevFocus && prevFocus.isConnected) prevFocus.focus({ preventScroll: true });
      else if (document.activeElement === host) frame.blur();
    }
    prevFocus = null;
  }
  // Clicked into the pop-up while it was only held or kept by the mouse: now it stays like toggle mode.
  function focusMoved() { if ((state === "sticky" || state === "held" || state === "shown") && focusInside()) state = "open"; }

  function apply(action) {
    if (!settings || !settings.on) return;
    if (action === "toggle") {
      if (state === "closed") { open("open"); if (settings.syncOpen) TasksModal.saveOpen(true); }
      else close();
    }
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
  // ---- open across pages and tabs: only the visible tab draws it ----
  let sharedOpen = false;
  function followShared() {
    if (!settings || !settings.on || !settings.syncOpen) return;
    if (document.visibilityState !== "visible") { if (state === "shown") close(false); return; }
    if (sharedOpen && state === "closed") open(settings.syncFocus ? "open" : "shown");
    else if (!sharedOpen && state !== "closed" && state !== "held" && state !== "sticky") close(false);
  }
  TasksModal.onOpenChange(v => { sharedOpen = v; followShared(); });
  document.addEventListener("visibilitychange", followShared);

  onChange(s => {
    settings = s;
    if (!s.on) close(false);
    followShared();
    restyle();
  });
  Promise.all([load(), TasksModal.loadOpen()]).then(([s, o]) => { settings = s; sharedOpen = o; restyle(); followShared(); });
})();
