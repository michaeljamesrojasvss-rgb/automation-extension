// Auto-hide Tasks tab, background side (loaded by background.js with importScripts):
// * manifest.json puts the tab on the work sites; this adds every other site when that is turned on
//   in Tasks > Settings and Chrome has allowed it
// * tells pages whether the side panel is docked in their window, so the tab isn't shown twice
importScripts("tasks/edge-config.js");
(() => {
  const { MSG, ALL_SITES } = TasksEdge;
  const SCRIPT_ID = "tasks-edge";
  const FILES = ["tasks/edge-config.js", "tasks/edge-content.js"];
  // the Copilot tabs are worked by the extension itself
  const EXCLUDE = ["https://copilot.cloud.microsoft/*", "https://m365.cloud.microsoft/*"];

  async function register() {
    const s = await TasksEdge.load();
    const want = s.on && s.allSites && await chrome.permissions.contains({ origins: [ALL_SITES] });
    const have = (await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] })).length > 0;
    if (want && !have) {
      await chrome.scripting.registerContentScripts([{
        id: SCRIPT_ID, js: FILES, matches: [ALL_SITES], excludeMatches: EXCLUDE, runAt: "document_idle", persistAcrossSessions: true
      }]);
    } else if (!want && have) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
  }
  let queue = Promise.resolve();                 // one at a time: several events can arrive together
  const sync = () => { queue = queue.then(register).catch(e => console.warn("[tasks edge]", e)); };

  chrome.runtime.onInstalled.addListener(sync);
  chrome.runtime.onStartup.addListener(sync);
  chrome.permissions.onAdded.addListener(sync);
  chrome.permissions.onRemoved.addListener(sync);
  TasksEdge.onChange(sync);

  async function isDocked(windowId) {
    if (!chrome.runtime.getContexts) return false;
    return (await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"], windowIds: [windowId] })).length > 0;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === MSG.IS_DOCKED && sender.tab) {
      isDocked(sender.tab.windowId).then(sendResponse, () => sendResponse(false));
      return true;
    }
  });
})();
