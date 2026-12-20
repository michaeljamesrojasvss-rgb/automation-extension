// Timestamp: runs on the note pages (Salesforce by default; the Sites list in Settings -> Timestamp).
// Wires the four triggers to one action, insertStamp(). Each trigger can be switched off in settings;
// when one is off, its listener does nothing and nothing of it is shown on the page.
(() => {
  if (window.__woStampLoaded) return;
  window.__woStampLoaded = true;

  const { MSG, load, onChange } = StampConfig;
  const UI = {
    BUTTON_LABEL: "\u{1F552}",              // clock face
    BUTTON_TITLE: "Insert timestamp",
    BUTTON_SIZE_PX: 24,
    BUTTON_GAP_PX: 4,                     // inside the box's top-right corner
    TOAST_MS: 3500,
    Z_INDEX: 2147483647,
    TOAST_BOTTOM_PX: 24
  };

  let settings = null;
  let busy = false;                       // our own insert fires "input" too: don't react to it
  load().then(s => { settings = s; syncButton(); });
  onChange(s => { settings = s; syncButton(); });

  // ---------- the one action ----------
  function insertStamp(el, { replaceTypedTrigger = false } = {}) {
    if (!settings || !StampInsert.isEditable(el)) return false;
    const needsName = StampFormat.usedTokens(settings.presets[settings.active].template).includes("name");
    if (needsName && !settings.name) {
      toast("Add your name first (Settings → Timestamp). Opening the settings…", true);
      chrome.runtime.sendMessage({ type: MSG.OPEN_SETTINGS }).catch(() => {});
      return false;
    }
    busy = true;
    try {
      const text = StampFormat.buildInsertText(settings, new Date());
      // a typed trigger is replaced where it was typed; other triggers honour the "where" setting
      return StampInsert.insert(el, text, replaceTypedTrigger ? "cursor" : settings.position);
    } finally { busy = false; }
  }

  // ---------- keyboard shortcut + right-click menu (sent by the background worker) ----------
  chrome.runtime.onMessage.addListener(msg => {
    if (!msg || msg.type !== MSG.INSERT || !document.hasFocus()) return;
    const el = StampInsert.deepActiveElement();
    if (StampInsert.isEditable(el)) insertStamp(el);
  });

  // ---------- type-to-expand ----------
  document.addEventListener("input", e => {
    if (busy || e.isComposing || !settings || !settings.triggers.typed) return;
    if (!e.inputType || !e.inputType.startsWith("insert")) return;
    const el = StampInsert.editableFromEvent(e);
    if (el && StampInsert.selectTypedTrigger(el, settings.typedTrigger)) insertStamp(el, { replaceTypedTrigger: true });
  }, true);

  // ---------- floating button ----------
  let host = null, btn = null, target = null, rafId = 0;

  function makeButton() {
    host = document.createElement("div");
    const root = host.attachShadow({ mode: "closed" });
    btn = document.createElement("button");
    btn.type = "button"; btn.textContent = UI.BUTTON_LABEL; btn.title = UI.BUTTON_TITLE; btn.setAttribute("aria-label", UI.BUTTON_TITLE);
    const style = document.createElement("style");
    style.textContent = `button{position:fixed;z-index:${UI.Z_INDEX};width:${UI.BUTTON_SIZE_PX}px;height:${UI.BUTTON_SIZE_PX}px;padding:0;
      border:1px solid #0f548c;border-radius:4px;background:#fff;cursor:pointer;font-size:13px;line-height:1;opacity:.85;display:none}
      button:hover{opacity:1;background:#eef4fa}`;
    btn.addEventListener("mousedown", e => e.preventDefault());   // keep the caret in the box
    btn.addEventListener("click", () => { if (target) insertStamp(target); });
    root.append(style, btn);
    document.documentElement.appendChild(host);
  }

  function place() {
    rafId = 0;
    if (!btn || !target || !target.isConnected) { hide(); return; }
    const r = target.getBoundingClientRect();
    if (!r.width || !r.height) { btn.style.display = "none"; return; }
    btn.style.left = `${r.right - UI.BUTTON_SIZE_PX - UI.BUTTON_GAP_PX}px`;
    btn.style.top = `${r.top + UI.BUTTON_GAP_PX}px`;
    btn.style.display = "block";
  }
  const schedulePlace = () => { if (target && !rafId) rafId = requestAnimationFrame(place); };
  function hide() { target = null; if (btn) btn.style.display = "none"; }

  function onFocusIn(e) {
    const el = StampInsert.editableFromEvent(e);
    if (el && StampInsert.isMultiLine(el)) { target = el; if (!host) makeButton(); schedulePlace(); }
  }
  function onFocusOut(e) {
    const el = StampInsert.editableFromEvent(e);
    if (el && el === target) hide();
  }

  let buttonOn = false;
  function syncButton() {
    const want = !!(settings && settings.triggers.button);
    if (want === buttonOn) return;
    buttonOn = want;
    const method = want ? "addEventListener" : "removeEventListener";
    document[method]("focusin", onFocusIn, true);
    document[method]("focusout", onFocusOut, true);
    window[method]("scroll", schedulePlace, true);
    window[method]("resize", schedulePlace);
    document[method]("input", schedulePlace, true);   // a growing textarea moves its corner
    if (!want) { hide(); if (host) { host.remove(); host = btn = null; } }
    else { const el = StampInsert.deepActiveElement(); if (StampInsert.isEditable(el) && StampInsert.isMultiLine(el)) { target = el; makeButton(); schedulePlace(); } }
  }

  // ---------- small message ----------
  function toast(text, isError) {
    const t = document.createElement("div");
    t.textContent = text;
    Object.assign(t.style, {
      position: "fixed", left: "50%", bottom: `${UI.TOAST_BOTTOM_PX}px`, transform: "translateX(-50%)", zIndex: String(UI.Z_INDEX),
      background: isError ? "#a4262c" : "#0f548c", color: "#fff", padding: "8px 14px", borderRadius: "4px", font: "13px system-ui,sans-serif"
    });
    document.documentElement.appendChild(t);
    setTimeout(() => t.remove(), UI.TOAST_MS);
  }
})();
