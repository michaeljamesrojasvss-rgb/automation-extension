// Timestamp: background side (loaded by background.js with importScripts, after stamp-config.js).
// - registers the page script on the sites in Settings -> Timestamp (only those Chrome has allowed)
// - keyboard shortcut and right-click menu: both just tell the page to insert
(() => {
  const { COMMAND, MENU_ID, CONTENT_SCRIPT_ID, CONTENT_SCRIPT_FILES, MSG, SETTINGS_HASH, STORAGE_KEY } = StampConfig;
  const MENU_TITLE = "Insert timestamp";
  const SETTINGS_PAGE = "options.html";

  async function allowedSites(sites) {
    const out = [];
    for (const origin of sites) {
      try { if (await chrome.permissions.contains({ origins: [origin] })) out.push(origin); } catch (e) { /* not a valid pattern */ }
    }
    return out;
  }

  async function syncContentScript(s) {
    const matches = await allowedSites(s.sites);
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [CONTENT_SCRIPT_ID] }).catch(() => []);
    if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [CONTENT_SCRIPT_ID] }).catch(() => {});
    if (!matches.length) return;
    await chrome.scripting.registerContentScripts([{
      id: CONTENT_SCRIPT_ID, js: CONTENT_SCRIPT_FILES, matches, allFrames: true, runAt: "document_idle", persistAcrossSessions: true
    }]).catch(e => console.warn("[stamp] could not register the page script:", e));
  }

  async function syncMenu(s) {
    await new Promise(r => chrome.contextMenus.remove(MENU_ID, () => { void chrome.runtime.lastError; r(); }));
    if (!s.triggers.contextMenu) return;
    const documentUrlPatterns = await allowedSites(s.sites);
    if (!documentUrlPatterns.length) return;
    chrome.contextMenus.create({ id: MENU_ID, title: MENU_TITLE, contexts: ["editable"], documentUrlPatterns }, () => void chrome.runtime.lastError);
  }

  async function syncAll() {
    const s = await StampConfig.load();
    await syncContentScript(s);
    await syncMenu(s);
  }

  chrome.runtime.onInstalled.addListener(syncAll);
  chrome.runtime.onStartup.addListener(syncAll);
  chrome.permissions.onAdded.addListener(syncAll);
  chrome.permissions.onRemoved.addListener(syncAll);
  chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && changes[STORAGE_KEY]) syncAll(); });

  const sendInsert = (tabId, frameId) =>
    chrome.tabs.sendMessage(tabId, { type: MSG.INSERT }, frameId === undefined ? {} : { frameId }).catch(() => { /* page script not on this tab */ });

  chrome.commands.onCommand.addListener(async (command, tab) => {
    if (command !== COMMAND) return;
    const s = await StampConfig.load();
    if (!s.triggers.shortcut) return;
    const t = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    if (t) sendInsert(t.id);               // every frame gets it; only the focused one acts
  });

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === MENU_ID && tab) sendInsert(tab.id, info.frameId);
  });

  chrome.runtime.onMessage.addListener(msg => {
    if (msg && msg.type === MSG.OPEN_SETTINGS) chrome.tabs.create({ url: chrome.runtime.getURL(SETTINGS_PAGE + SETTINGS_HASH) });
  });
})();
