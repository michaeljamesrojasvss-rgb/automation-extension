// Tasks pop-up over the page: names, every setting with its default and limits, and the shortcut logic.
// Shared by the page script (modal-content.js), the background worker and the Tasks page.
// Every number the pop-up uses is here: the defaults (changed in Tasks > ⚙ Settings) and the fixed
// look (STYLE), so nothing is hard-coded in the other files.
globalThis.TasksModal = globalThis.TasksModal || (() => {
  const STORAGE_KEY = "tasksModal";
  const OPEN_KEY = "tasksModalOpen";             // { open, at }: shared open / closed, when "keep it open across pages" is on
  const VIEW = "modal";                          // tasks.html?view=modal
  const ALL_SITES = "https://*/*";               // must be in optional_host_permissions
  const SCRIPT_FILES = ["changes.js", "tasks/modal-config.js", "tasks/modal-content.js"];
  const MSG = {
    CLOSE: "tasksModal:close",                   // Tasks page / background -> top frame: close the pop-up
    TOGGLE: "tasksModal:toggle",                 // background (Alt+Shift+T) -> top frame: open or close it
    FRAME: "tasksModal:frame",                   // a page's sub-frame -> background -> top frame: { action } from the shortcut
    OPENED: "tasksModal:opened",                 // top frame -> Tasks page (postMessage): { focus } the pop-up was opened
    PAINTED: "tasksFrame:painted"                // Tasks page -> its page (postMessage): tasks are on screen (same as TasksEdge.MSG.PAINTED)
  };
  const MODES = { toggle: "Press to open, press again to close", hold: "Show only while held" };
  const POSITIONS = { center: "Middle of the page", top: "Top middle", left: "Left side", right: "Right side" };
  const OPENS = { panel: "the side panel", popup: "the pop-up over the page" };
  const MOD_KEYS = ["ctrl", "alt", "shift", "meta"];
  const MOD_NAMES = { ctrl: "Ctrl", alt: "Alt", shift: "Shift", meta: "Win" };
  const KEY_OF = { Control: "ctrl", Alt: "alt", Shift: "shift", Meta: "meta", OS: "meta" };   // KeyboardEvent.key -> modifier

  // number settings: [default, min, max]
  const NUMBERS = {
    holdDelayMs: [250, 0, 3000],                 // hold mode: held this long before it shows (a quick Ctrl+Alt+key never flashes it)
    tapMaxMs: [1000, 0, 10000],                  // toggle mode: a press held longer than this does nothing (0 = any length)
    leaveHideMs: [400, 0, 5000],                 // hold mode, kept open by the mouse: hides this long after the mouse leaves it
    width: [640, 280, 2000],                     // px (never wider than the page, see STYLE.maxViewportPct)
    height: [80, 20, 100],                       // % of the page's height
    backdrop: [35, 0, 90],                       // % dimming of the page behind it (0 = none)
    opacity: [100, 30, 100],                     // % of the pop-up itself
    animMs: [120, 0, 1000],                      // fade-in / grow time (0 = none)
    readyWaitMs: [400, 0, 3000]                  // the first time on a page: wait this long at most for the tasks to be drawn
                                                 // before showing the box (with a Loading line), so it never shows empty and white
  };
  const DEFAULTS = {
    on: true,
    mode: "toggle",
    mods: { ctrl: true, alt: true, shift: false, meta: false },
    key: "",                                     // "" = the modifiers alone; else a key with them, like "Space" or "k"
    position: "center",
    closeOnEsc: true,
    closeOnOutside: true,
    holdStayOnMouse: true,                       // hold mode: let go with the mouse on it and it stays open to click in
    ignoreAltGr: true,                           // AltGr (= Ctrl+Alt on many keyboards) never opens it
    allSites: false,
    syncOpen: false,                             // open in one tab = open in every tab and after going to another page
    syncFocus: false,                            // ...and each page that shows it that way gives it the keyboard
    command: "panel"                             // what Alt+Shift+T (the Open Tasks shortcut) opens
  };
  for (const [k, [def]] of Object.entries(NUMBERS)) DEFAULTS[k] = def;
  // The fixed look; change here, not in the page script.
  const STYLE = {
    zIndex: 2147483647,                          // the highest there is; only matters if the browser's top layer can't be used
    reshowPerSec: 5,                             // at most this often it moves back on top of a dialog the page opens after it
    radiusPx: 10, marginPx: 16, maxViewportPct: 96,
    shadow: "0 10px 40px rgba(0,0,0,.35)", backdropColor: "0,0,0", panelColor: "#fff",
    loading: { background: "#eef2f6", color: "#5b6b7b", text: "Loading tasks…" },   // shown until the tasks are drawn
    scale: 0.97                                  // grows from this size as it opens
  };

  const clampNum = (v, [def, min, max]) => {
    const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
    return typeof n === "number" && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
  };
  // "space" -> "Space", "K" -> "k", "f2" -> "F2"; a modifier or nothing -> "".
  function normKey(k) {
    const raw = String(k == null ? "" : k);
    if (raw === " ") return "Space";
    const s = raw.trim();
    if (!s || KEY_OF[s] || /^(control|alt|shift|meta|ctrl|win|cmd)$/i.test(s)) return "";
    if (/^space(bar)?$/i.test(s)) return "Space";
    if (s.length === 1) return s.toLowerCase();
    if (/^f\d{1,2}$/i.test(s)) return s.toUpperCase();
    return s[0].toUpperCase() + s.slice(1);
  }
  const keyOfEvent = e => e.key === " " ? "Space" : e.key && e.key.length === 1 ? e.key.toLowerCase() : e.key;

  // Any stored value (or nothing) -> a complete, valid settings object.
  function normalize(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const bool = k => typeof src[k] === "boolean" ? src[k] : DEFAULTS[k];
    const out = {
      on: bool("on"),
      mode: Object.prototype.hasOwnProperty.call(MODES, src.mode) ? src.mode : DEFAULTS.mode,
      mods: {},
      key: normKey(src.key),
      position: Object.prototype.hasOwnProperty.call(POSITIONS, src.position) ? src.position : DEFAULTS.position,
      closeOnEsc: bool("closeOnEsc"), closeOnOutside: bool("closeOnOutside"),
      holdStayOnMouse: bool("holdStayOnMouse"), ignoreAltGr: bool("ignoreAltGr"),
      allSites: src.allSites === true,
      syncOpen: bool("syncOpen"), syncFocus: bool("syncFocus"),
      command: Object.prototype.hasOwnProperty.call(OPENS, src.command) ? src.command : DEFAULTS.command
    };
    const m = src.mods && typeof src.mods === "object" ? src.mods : DEFAULTS.mods;
    for (const k of MOD_KEYS) out.mods[k] = m[k] === true;
    if (!MOD_KEYS.some(k => out.mods[k])) out.mods = Object.assign({}, DEFAULTS.mods);   // a shortcut needs at least one modifier
    for (const [k, spec] of Object.entries(NUMBERS)) out[k] = clampNum(src[k], spec);
    return out;
  }
  // "Ctrl+Alt", "Ctrl+Shift+Space"
  const label = s => MOD_KEYS.filter(k => s.mods[k]).map(k => MOD_NAMES[k]).concat(s.key ? [s.key.length === 1 ? s.key.toUpperCase() : s.key] : []).join("+");

  // The shortcut, as a little state machine fed with key events, so it can be tested without a browser.
  // Each method returns null or { action, consume }: action "toggle" | "show" | "hide" | "arm" (hold mode:
  // call tick() after holdDelayMs), consume = the caller should preventDefault the event.
  // Modifiers alone (the default, Ctrl+Alt): toggle fires when they are let go, only if they were down
  // together, with no other key or click in between (so Ctrl+Alt+T, Ctrl+Alt+Del and Ctrl+Alt+click never
  // open it) and for no longer than tapMaxMs. Hold shows after holdDelayMs and hides on letting go.
  // With a key (like Ctrl+Alt+Space): toggle fires on that key; hold shows while it is held.
  function createChord(getSettings) {
    let armed = false, armedAt = 0, dirty = false, shown = false;
    const held = e => ({ ctrl: !!e.ctrlKey, alt: !!e.altKey, shift: !!e.shiftKey, meta: !!e.metaKey });
    const exact = (h, s) => MOD_KEYS.every(k => h[k] === s.mods[k]);
    const noneHeld = (h, s) => MOD_KEYS.every(k => !(s.mods[k] && h[k]));
    const reset = () => { armed = false; dirty = false; };
    const isAltGr = e => !!(e.getModifierState && e.getModifierState("AltGraph")) || e.key === "AltGraph";
    return {
      get shown() { return shown; },
      set shown(v) { shown = !!v; },             // the page closed or opened it another way
      down(e, now) {
        const s = getSettings();
        if (!s.on) return null;
        if (s.ignoreAltGr && isAltGr(e)) { dirty = true; armed = false; return null; }
        const h = held(e), mod = KEY_OF[e.key];
        if (!s.key) {
          if (mod) {
            if (e.repeat) return null;
            if (MOD_KEYS.filter(k => h[k]).length === 1 && h[mod]) dirty = false;   // the first key of a new press (a lost key-up can't stick)
            if (exact(h, s) && !dirty && !armed) { armed = true; armedAt = now; return s.mode === "hold" ? { action: "arm" } : null; }
            if (!exact(h, s) && MOD_KEYS.some(k => h[k] && !s.mods[k])) { dirty = true; armed = false; }   // an extra modifier
            return null;
          }
          if (armed || !noneHeld(h, s)) { dirty = true; armed = false; }   // Ctrl+Alt+<key>: theirs, not ours
          return null;
        }
        if (mod) return null;
        if (keyOfEvent(e) === s.key && exact(h, s)) {
          if (e.repeat) return { action: null, consume: true };
          if (s.mode === "toggle") return { action: "toggle", consume: true };
          armed = true; armedAt = now;
          return { action: "arm", consume: true };
        }
        if (armed && !shown) armed = false;
        return null;
      },
      up(e, now) {
        const s = getSettings();
        if (!s.on) return null;
        const mod = KEY_OF[e.key], h = held(e);
        let out = null;
        if (!s.key) {
          if (!mod || !s.mods[mod]) return null;
          if (s.mode === "toggle") {
            if (armed && !dirty && (!s.tapMaxMs || now - armedAt <= s.tapMaxMs)) out = { action: "toggle", consume: true };
          } else if (shown) { shown = false; out = { action: "hide" }; }
          armed = false;
          if (noneHeld(h, s)) reset();
          return out;
        }
        const ours = keyOfEvent(e) === s.key || (mod && s.mods[mod]);
        if (!ours) return null;
        if (s.mode === "hold" && shown) { shown = false; out = { action: "hide", consume: keyOfEvent(e) === s.key }; }
        armed = false;
        return out;
      },
      tick(now) {
        const s = getSettings();
        if (!s.on || s.mode !== "hold" || !armed || dirty || shown) return null;
        if (now - armedAt + 1 < s.holdDelayMs) return null;
        shown = true;
        return { action: "show" };
      },
      pointer() { if (armed && !shown) { dirty = true; armed = false; } },   // Ctrl+Alt+click is the page's
      blur() {                                   // the window lost the keyboard: key-ups may never come
        const was = shown;
        reset(); shown = false;
        return was ? { action: "hide" } : null;
      }
    };
  }

  const load = async () => normalize((await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY]);
  const save = s => chrome.storage.local.set({ [STORAGE_KEY]: normalize(s) });
  function onChange(cb) {
    (globalThis.ExtChanges ? ExtChanges.on : f => chrome.storage.onChanged.addListener(f))((changes, area) => {   // in a page: from the background (changes.js)
      if (area === "local" && changes[STORAGE_KEY]) cb(normalize(changes[STORAGE_KEY].newValue));
    });
  }
  // The shared open / closed state (only used with syncOpen).
  const loadOpen = async () => { const v = (await chrome.storage.local.get(OPEN_KEY))[OPEN_KEY]; return !!(v && v.open === true); };
  const saveOpen = open => chrome.storage.local.set({ [OPEN_KEY]: { open: !!open, at: Date.now() } });
  function onOpenChange(cb) {
    (globalThis.ExtChanges ? ExtChanges.on : f => chrome.storage.onChanged.addListener(f))((changes, area) => {
      if (area === "local" && changes[OPEN_KEY]) cb(!!(changes[OPEN_KEY].newValue && changes[OPEN_KEY].newValue.open === true));
    });
  }
  return { STORAGE_KEY, OPEN_KEY, loadOpen, saveOpen, onOpenChange, VIEW, ALL_SITES, SCRIPT_FILES, MSG, MODES, POSITIONS, OPENS, MOD_KEYS, MOD_NAMES, NUMBERS, DEFAULTS, STYLE,
    normalize, normKey, keyOfEvent, label, createChord, load, save, onChange };
})();
if (typeof module !== "undefined") module.exports = globalThis.TasksModal;
