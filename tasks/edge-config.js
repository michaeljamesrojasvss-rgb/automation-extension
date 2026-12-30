// Auto-hide Tasks tab: names, defaults and stored settings.
// Shared by the page script (edge-content.js), the background worker and the Tasks page.
globalThis.TasksEdge = globalThis.TasksEdge || (() => {
  const STORAGE_KEY = "tasksEdge";
  const VIEW = "edge";                           // tasks.html?view=edge
  const ALL_SITES = "https://*/*";               // must be in optional_host_permissions
  const MSG = {
    BUSY: "tasksEdge:busy",                      // panel -> its page: { busy } don't hide now / free to hide
    HIDE: "tasksEdge:hide",                      // panel -> its page: hide at once (it was pinned)
    IS_DOCKED: "tasksEdge:isDocked",             // page -> background: is the side panel open in my window?
    PAINTED: "tasksFrame:painted"                // panel -> its page (postMessage): tasks are on screen (same as TasksModal.MSG.PAINTED)
  };
  // shown in the panel until the tasks are drawn, so it never shows empty and white
  const LOADING = { background: "#eef2f6", color: "#5b6b7b", text: "Loading tasks…" };
  // side panel -> page: the side panel is open for as long as this port is connected
  const DOCK_PORT = "tasksEdge:docked";
  const DEFAULTS = { on: true, side: "right", allSites: false };

  // Any stored value (or nothing) -> a complete, valid settings object.
  function normalize(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    return {
      on: typeof src.on === "boolean" ? src.on : DEFAULTS.on,
      side: src.side === "left" ? "left" : DEFAULTS.side,
      allSites: src.allSites === true
    };
  }
  const load = async () => normalize((await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY]);
  const save = s => chrome.storage.local.set({ [STORAGE_KEY]: normalize(s) });
  function onChange(cb) {
    (globalThis.ExtChanges ? ExtChanges.on : f => chrome.storage.onChanged.addListener(f))((changes, area) => {   // in a page: from the background (changes.js)
      if (area === "local" && changes[STORAGE_KEY]) cb(normalize(changes[STORAGE_KEY].newValue));
    });
  }
  return { STORAGE_KEY, VIEW, ALL_SITES, MSG, LOADING, DOCK_PORT, DEFAULTS, normalize, load, save, onChange };
})();
if (typeof module !== "undefined") module.exports = globalThis.TasksEdge;
