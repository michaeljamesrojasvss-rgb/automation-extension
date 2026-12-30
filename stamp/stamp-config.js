// Timestamp feature: names, defaults and stored settings.
// Shared by the background worker, the settings page and the content script on note pages.
// Nothing here touches a page; every default the feature uses lives in STAMP_DEFAULTS.
globalThis.StampConfig = globalThis.StampConfig || (() => {
  const STORAGE_KEY = "stampSettings";
  const COMMAND = "insert-timestamp";            // must match the "commands" key in manifest.json
  const MENU_ID = "wo-insert-timestamp";
  const CONTENT_SCRIPT_ID = "wo-stamp";
  const CONTENT_SCRIPT_FILES = ["changes.js", "stamp/stamp-config.js", "stamp/stamp-tokens.js", "stamp/stamp-format.js", "stamp/stamp-insert.js", "stamp/stamp-content.js"];
  const MSG = { INSERT: "stamp:insert", OPEN_SETTINGS: "stamp:openSettings" };
  const SETTINGS_HASH = "#stamp";

  const POSITIONS = { cursor: "At the cursor", top: "At the top of the box" };
  const AFTER = { newline: "\n", space: " ", none: "" };
  const AFTER_LABELS = { newline: "New line", space: "A space", none: "Nothing" };
  const TZ_LABEL_MODES = { auto: "Automatic (follows daylight saving, e.g. CST / CDT)", fixed: "Always this text" };

  const TRIGGERS = {
    typed:       { label: "Type-to-expand", help: "Type the trigger text (below) in any text box and it turns into the timestamp." },
    shortcut:    { label: "Keyboard shortcut", help: "Press your shortcut while typing in a text box. Chrome keeps the key itself: set it on chrome://extensions/shortcuts (Alt+Shift+T is a good choice)." },
    button:      { label: "Floating button", help: "A small button appears next to the multi-line text box you are typing in." },
    contextMenu: { label: "Right-click menu", help: "Right-click a text box and choose \"Insert timestamp\"." }
  };

  const DEFAULT_PRESET_NAME = "Case note";
  const DEFAULT_PRESET = { template: "{{date}} {{time}} {{tz}}: {{name}}:", dateFormat: "YYYY-MM-DD", timeFormat: "hh:mm A" };

  const DEFAULTS = {
    name: "",
    timeZone: "America/Chicago",
    tzLabel: { mode: "auto", text: "CST" },
    presets: { [DEFAULT_PRESET_NAME]: DEFAULT_PRESET },
    active: DEFAULT_PRESET_NAME,
    position: "cursor",
    after: "newline",
    triggers: { typed: true, shortcut: false, button: false, contextMenu: false },
    typedTrigger: ";ts",
    sites: ["https://*.force.com/*", "https://*.salesforce.com/*"]
  };

  const clone = o => JSON.parse(JSON.stringify(o));
  const pick = (value, allowed, fallback) => Object.prototype.hasOwnProperty.call(allowed, value) ? value : fallback;
  const str = (v, fallback) => typeof v === "string" ? v : fallback;

  // A missing zone would silently mean "the computer's zone", so it must be a non-empty string.
  function isValidTimeZone(tz) {
    if (typeof tz !== "string" || !tz.trim()) return false;
    try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch (e) { return false; }
  }

  // "*.force.com", "force.com" or a full Chrome match pattern -> a match pattern, or "" if it can't be one.
  function toMatchPattern(site) {
    let s = String(site || "").trim();
    if (!s) return "";
    if (!s.includes("://")) s = "https://" + s;
    if (!/^(https?|\*):\/\/[^/]+/.test(s)) return "";
    if (!/^(https?|\*):\/\/[^/]+\//.test(s)) s += "/";
    if (s.endsWith("/")) s += "*";
    return s;
  }

  function normalizePreset(p) {
    const src = p && typeof p === "object" ? p : {};
    return {
      template: str(src.template, DEFAULT_PRESET.template),
      dateFormat: str(src.dateFormat, DEFAULT_PRESET.dateFormat),
      timeFormat: str(src.timeFormat, DEFAULT_PRESET.timeFormat)
    };
  }

  // Any stored object (or nothing) -> a complete, valid settings object.
  function normalize(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const out = clone(DEFAULTS);
    out.name = str(src.name, out.name).trim();
    if (isValidTimeZone(src.timeZone)) out.timeZone = src.timeZone;
    const tl = src.tzLabel || {};
    out.tzLabel = { mode: pick(tl.mode, TZ_LABEL_MODES, out.tzLabel.mode), text: str(tl.text, out.tzLabel.text) };

    const presets = {};
    for (const [n, p] of Object.entries(src.presets || {})) presets[n] = normalizePreset(p);
    if (Object.keys(presets).length) out.presets = presets;
    out.active = Object.prototype.hasOwnProperty.call(out.presets, src.active) ? src.active : Object.keys(out.presets)[0];

    out.position = pick(src.position, POSITIONS, out.position);
    out.after = pick(src.after, AFTER, out.after);
    for (const k of Object.keys(TRIGGERS)) if (src.triggers && typeof src.triggers[k] === "boolean") out.triggers[k] = src.triggers[k];
    const trig = str(src.typedTrigger, out.typedTrigger).trim();
    if (trig) out.typedTrigger = trig;
    if (Array.isArray(src.sites)) out.sites = [...new Set(src.sites.map(toMatchPattern).filter(Boolean))];
    return out;
  }

  async function load() {
    const d = await chrome.storage.local.get(STORAGE_KEY);
    return normalize(d[STORAGE_KEY]);
  }
  async function save(s) { await chrome.storage.local.set({ [STORAGE_KEY]: normalize(s) }); }
  function onChange(cb) {
    (globalThis.ExtChanges ? ExtChanges.on : f => chrome.storage.onChanged.addListener(f))((changes, area) => {   // in a page: from the background (changes.js)
      if (area === "local" && changes[STORAGE_KEY]) cb(normalize(changes[STORAGE_KEY].newValue));
    });
  }

  return {
    STORAGE_KEY, COMMAND, MENU_ID, CONTENT_SCRIPT_ID, CONTENT_SCRIPT_FILES, MSG, SETTINGS_HASH,
    POSITIONS, AFTER, AFTER_LABELS, TZ_LABEL_MODES, TRIGGERS, DEFAULT_PRESET_NAME, DEFAULT_PRESET, DEFAULTS,
    clone, isValidTimeZone, toMatchPattern, normalize, normalizePreset, load, save, onChange
  };
})();
if (typeof module !== "undefined") module.exports = globalThis.StampConfig;
