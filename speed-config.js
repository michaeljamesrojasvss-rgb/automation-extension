// Speed settings: how often the scripts on busy pages look again (extension Settings > Speed).
// Shared by the settings page and the page scripts that use them (outlook-cat.js).
globalThis.SpeedConfig = globalThis.SpeedConfig || (() => {
  const STORAGE_KEY = "speedSettings";
  // [default, min, max, label, unit, help]
  const FIELDS = {
    outlookRefreshMs: [150, 0, 2000, "Outlook email buttons: look again at most every", "ms",
      "Outlook changes its page many times a second. The buttons on each email follow it at most this often (0 = every frame, the old way). Higher uses less of your computer; the buttons then show a little later."],
    outlookSafetyMs: [1500, 500, 60000, "Outlook email buttons: look again anyway every", "ms",
      "In case a change was missed, for example after switching folders."],
    inboxRefreshMs: [100, 0, 5000, "New-mail alerts: follow the watched inbox at most every", "ms",
      "How soon the alert's count follows an email being categorized, arriving or leaving the inbox (0 = at once on every change). Higher uses less of your computer."],
    inboxSafetyMs: [2000, 500, 60000, "New-mail alerts: look at the watched inbox anyway every", "ms",
      "In case a change was missed. Chrome slows this down in tabs you aren't looking at, so changes themselves are what keep the count right away."]
  };
  const DEFAULTS = Object.fromEntries(Object.entries(FIELDS).map(([k, f]) => [k, f[0]]));
  function normalize(s) {
    const out = Object.assign({}, DEFAULTS);
    for (const [k, [def, min, max]] of Object.entries(FIELDS)) {
      const v = Math.round(Number(s && s[k]));
      out[k] = Number.isFinite(v) && s && s[k] !== "" && s[k] != null ? Math.min(max, Math.max(min, v)) : def;
    }
    return out;
  }
  const load = async () => normalize((await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY]);
  const save = s => chrome.storage.local.set({ [STORAGE_KEY]: normalize(s) });
  function onChange(fn) {
    (globalThis.ExtChanges ? ExtChanges.on : f => chrome.storage.onChanged.addListener(f))((c, area) => {   // in a page: from the background (changes.js)
      if (area === "local" && c[STORAGE_KEY]) fn(normalize(c[STORAGE_KEY].newValue));
    });
  }
  return { STORAGE_KEY, FIELDS, DEFAULTS, normalize, load, save, onChange };
})();
if (typeof module !== "undefined") module.exports = globalThis.SpeedConfig;
