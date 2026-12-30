// Tasks pop-up over the page, background side (loaded by background.js with importScripts):
// * manifest.json puts the page script on the work sites; this adds every other site when that is turned
//   on in Tasks > ⚙ Settings and Chrome has allowed it
// * passes the shortcut on from a page's sub-frames to its top frame, which draws the pop-up
// * keeps the settings at hand for the Open Tasks shortcut (tasks-background.js), which must not wait
importScripts("tasks/modal-config.js");
(() => {
  const { MSG, ALL_SITES, SCRIPT_FILES } = TasksModal;
  const SCRIPT_ID = "tasks-modal";
  // the Copilot tabs are worked by the extension itself
  const EXCLUDE = ["https://copilot.cloud.microsoft/*", "https://m365.cloud.microsoft/*"];

  let current = TasksModal.normalize();
  TasksModal.load().then(s => { current = s; });
  TasksModal.onChange(s => { current = s; });
  globalThis.TasksModalBg = { settings: () => current };

  async function register() {
    const s = await TasksModal.load();
    const want = s.on && s.allSites && await chrome.permissions.contains({ origins: [ALL_SITES] });
    const got = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
    const have = got.length > 0;
    // registered by an older version with other files: bring the file list up to date
    if (want && have && JSON.stringify(got[0].js) !== JSON.stringify(SCRIPT_FILES)) await chrome.scripting.updateContentScripts([{ id: SCRIPT_ID, js: SCRIPT_FILES }]);
    if (want && !have) {
      await chrome.scripting.registerContentScripts([{
        id: SCRIPT_ID, js: SCRIPT_FILES, matches: [ALL_SITES], excludeMatches: EXCLUDE, allFrames: true,
        runAt: "document_idle", persistAcrossSessions: true
      }]);
    } else if (!want && have) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
  }
  let queue = Promise.resolve();                 // one at a time: several events can arrive together
  const sync = () => { queue = queue.then(register).catch(e => console.warn("[tasks modal]", e)); };

  chrome.runtime.onInstalled.addListener(sync);
  chrome.runtime.onStartup.addListener(sync);
  chrome.runtime.onStartup.addListener(() => TasksModal.saveOpen(false));   // a new Chrome starts with it closed
  chrome.permissions.onAdded.addListener(sync);
  chrome.permissions.onRemoved.addListener(sync);
  TasksModal.onChange(sync);

  const ACTIONS = new Set(["toggle", "show", "hide", "esc"]);
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || msg.type !== MSG.FRAME || !sender.tab || !sender.frameId || !ACTIONS.has(msg.action)) return;
    chrome.tabs.sendMessage(sender.tab.id, { type: MSG.FRAME, action: msg.action }, { frameId: 0 }).catch(() => {});
  });
})();
