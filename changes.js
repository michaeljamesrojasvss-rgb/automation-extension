// Saved-settings change events for the scripts that run inside web pages (Salesforce, Outlook, ...).
// Chrome hands each chrome.storage change, with the old and the new value, to every frame of every tab where one
// of these scripts listens, even when the script only wants a small setting. When the tasks list changed, that is
// the whole list twice, unpacked in the page itself: with a big list each tick froze the page for a moment, more
// with every frame. So page scripts don't listen to chrome.storage; the background passes them each change instead,
// without the big lists that only the Tasks views use.
//   ExtChanges.on(fn)   fn(changes, area) like chrome.storage.onChanged, in a page script or in an extension page
//   ExtChanges.relay()  in the background: pass the changes on to the page scripts
globalThis.ExtChanges = globalThis.ExtChanges || (() => {
  const MSG = "extChanges:changed";
  // Kept back: the tasks list, its archive, its backups and the notices of saved changes (only the extension's own
  // pages use them, and they read them straight from storage).
  const KEEP_BACK = ["tasks", "tasksArchive", "tasksBackup", "tasksChange", "tasksBackupLatest"];
  const inPage = () => typeof location !== "undefined" && !String(location.protocol).startsWith("chrome-extension");

  function on(fn) {
    if (!inPage()) { chrome.storage.onChanged.addListener(fn); return; }
    chrome.runtime.onMessage.addListener(m => { if (m && m.type === MSG && m.changes) fn(m.changes, m.area); });
  }

  // The part of a change event a page script may get (null: nothing left).
  function forPages(changes) {
    const out = {};
    for (const k of Object.keys(changes || {})) if (!KEEP_BACK.includes(k)) out[k] = changes[k];
    return Object.keys(out).length ? out : null;
  }

  function relay() {
    chrome.storage.onChanged.addListener(async (changes, area) => {
      const passed = forPages(changes);
      if (!passed) return;
      const tabs = await chrome.tabs.query({}).catch(() => []);
      for (const t of tabs) {
        if (!/^https?:/.test(t.url || t.pendingUrl || "")) continue;              // page scripts only run on web pages
        chrome.tabs.sendMessage(t.id, { type: MSG, area, changes: passed }).catch(() => {});   // every frame; none there: fine
      }
    });
  }

  return { MSG, KEEP_BACK, on, forPages, relay };
})();
if (typeof module !== "undefined") module.exports = globalThis.ExtChanges;
