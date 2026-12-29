// New-mail alerts: background side (loaded by background.js with importScripts, after alert-background.js and inbox-core.js).
//
// Pick the Outlook inbox open in a tab (right-click on the page > "Watch this inbox for new-mail alerts", or the
// popup's Outlook tab). That tab then reports the new emails that are still not categorized (inbox-content.js), and
// this shows ONE alert that is updated with the count, quietly when it goes down and with a sound when a new email
// comes in, and goes away when they are all categorized. Clicking it brings the inbox tab to the front.
//
// The watched tab is remembered by its tab id and by its inbox address, so after a reload or a Chrome restart the
// same inbox picks it up again. While the tab is closed the alerts are paused (you get one short notice).
(() => {
  const KEY = "inboxWatch";            // chrome.storage.local: { tabId, windowId, key, url, folder, title, rule, startedAt, waiting, away }
  const STATE = "inboxWatchState";     // the counting state (written by inbox-content.js)
  const ALERT = "inbox-watch";
  const MENU_ON = "inbox-watch-on", MENU_OFF = "inbox-watch-off";
  const ICON = "tasks/timer-128.png";
  const PAGES = ["https://outlook.cloud.microsoft/*", "https://outlook.office.com/*", "https://outlook.office365.com/*"];
  const FILES = ["speed-config.js", "inbox/inbox-core.js", "inbox/inbox-content.js"];
  const SHOWN = "inboxAlertShown";     // chrome.storage.session: the alert was shown since the extension (re)started

  let busy = Promise.resolve();
  const serial = fn => (busy = busy.then(fn, fn).catch(err => console.warn("Inbox alerts:", err)));
  const load = async () => (await chrome.storage.local.get(KEY))[KEY] || null;
  const save = w => w ? chrome.storage.local.set({ [KEY]: w }) : chrome.storage.local.remove(KEY);
  const tabAlive = id => id == null ? Promise.resolve(null) : chrome.tabs.get(id).catch(() => null);
  const keepTab = (id, keep) => { if (id != null) chrome.tabs.update(id, { autoDiscardable: !keep }).catch(() => {}); };  // Chrome's Memory Saver must not unload it

  function tell(message) {
    ExtAlert.create("inbox-note-" + Date.now(), { type: "basic", iconUrl: chrome.runtime.getURL(ICON), title: "Inbox alerts", message, priority: 0 }).catch(() => {});
  }

  // ---------- right-click menu ----------
  function makeMenus() {
    for (const id of [MENU_ON, MENU_OFF]) chrome.contextMenus.remove(id, () => void chrome.runtime.lastError);
    const add = o => chrome.contextMenus.create(o, () => void chrome.runtime.lastError);
    add({ id: MENU_ON, title: "Watch this inbox for new-mail alerts", contexts: ["page", "link", "selection"], documentUrlPatterns: PAGES });
    add({ id: MENU_OFF, title: "Stop new-mail alerts", contexts: ["page", "link", "selection"], documentUrlPatterns: PAGES });
    syncMenus();
  }
  async function syncMenus() {
    const w = await load();
    chrome.contextMenus.update(MENU_OFF, { visible: !!w }, () => void chrome.runtime.lastError);
    chrome.contextMenus.update(MENU_ON, { title: w ? "Watch this inbox for new-mail alerts (instead)" : "Watch this inbox for new-mail alerts" }, () => void chrome.runtime.lastError);
  }
  // After an update or reload the copy of inbox-content.js in the open Outlook tab is cut off: put a new one in, which
  // carries on with the saved count (and shows the alert again, as the update closed it).
  async function reconnect() {
    const w = await load();
    if (!w) return;
    let tab = await tabAlive(w.tabId);
    if (!tab || InboxCore.mailboxKey(tab.url || "") !== w.key) {
      const tabs = await chrome.tabs.query({ url: PAGES }).catch(() => []);
      tab = tabs.find(t => InboxCore.mailboxKey(t.url || "") === w.key) || null;
    }
    if (!tab) return;
    w.tabId = tab.id; w.windowId = tab.windowId;
    await save(w); keepTab(tab.id, true);
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: FILES })
      .catch(e => console.warn("Inbox alerts: couldn't reconnect to the Outlook tab (reload it):", e.message || e));
  }
  chrome.runtime.onInstalled.addListener(() => { makeMenus(); serial(reconnect); });
  chrome.runtime.onStartup.addListener(() => serial(async () => {
    makeMenus();
    const w = await load();
    if (w) { w.tabId = null; await save(w); }   // tab ids start over after a restart; the inbox's own tab says hello
  }));
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === MENU_ON) start(tab);
    else if (info.menuItemId === MENU_OFF) stop(true);
  });

  // ---------- start / stop ----------
  async function sendOn(tabId, watch, reset) {
    const msg = { type: "inboxWatch", act: "on", watch, reset };
    try { return await chrome.tabs.sendMessage(tabId, msg); }
    catch {
      // opened before the extension was installed or updated: put the script in now
      await chrome.scripting.executeScript({ target: { tabId }, files: FILES });
      return chrome.tabs.sendMessage(tabId, msg);
    }
  }

  const start = tab => serial(async () => {
    if (!tab || tab.id == null || !InboxCore.isOutlook(tab.url || "")) {
      tell("Open your Outlook inbox (Outlook on the web) in this tab first, then pick \"Watch this inbox\" again.");
      return { error: "Not an Outlook page" };
    }
    const old = await load();
    if (old && old.tabId != null && old.tabId !== tab.id) {
      keepTab(old.tabId, false);
      chrome.tabs.sendMessage(old.tabId, { type: "inboxWatch", act: "off" }).catch(() => {});
    }
    await ExtAlert.clear(ALERT);
    await chrome.storage.local.remove(STATE);
    const watch = { tabId: tab.id, windowId: tab.windowId, key: InboxCore.mailboxKey(tab.url), url: tab.url, folder: "",
      title: tab.title || "", rule: (old && old.rule) || InboxCore.DONE_WHEN, startedAt: Date.now(), waiting: 0, away: false };
    let r;
    try { r = await sendOn(tab.id, watch, true); }
    catch (e) {
      tell("Couldn't start on this tab (" + (e.message || e) + "). Reload the Outlook tab and try again.");
      return { error: String(e.message || e) };
    }
    watch.folder = (r && r.folder) || "";
    if (r && r.key) watch.key = r.key;
    await save(watch);
    keepTab(tab.id, true);
    syncMenus();
    tell("Watching " + (watch.folder ? "\"" + watch.folder + "\"" : "this inbox") + " for new mail. Keep that tab open; it can stay in the background.");
    return { ok: true, watch };
  });

  const stop = notify => serial(async () => {
    const w = await load();
    await save(null);
    await chrome.storage.local.remove(STATE);
    await ExtAlert.clear(ALERT);
    if (w && w.tabId != null) {
      keepTab(w.tabId, false);
      chrome.tabs.sendMessage(w.tabId, { type: "inboxWatch", act: "off" }).catch(() => {});
    }
    syncMenus();
    if (notify && w) tell("Stopped new-mail alerts.");
    return { ok: true };
  });

  // the watched tab is gone or left Outlook: pause until that inbox is open again
  const pause = (tabId, why, quiet) => serial(async () => {
    const w = await load();
    if (!w || w.tabId !== tabId) return;
    w.tabId = null; w.waiting = 0;
    await save(w);
    await ExtAlert.clear(ALERT);
    if (!quiet) tell("New-mail alerts are paused: " + why + ". Open that Outlook inbox again and they carry on.");
  });
  // (no notice when a whole window closes, e.g. Chrome shutting down: it picks up again by itself after a restart)
  chrome.tabs.onRemoved.addListener((tabId, info) => pause(tabId, "the Outlook tab you were watching was closed", info && info.isWindowClosing));
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.url && !InboxCore.isOutlook(info.url)) pause(tabId, "the watched tab left Outlook");
  });
  chrome.tabs.onReplaced.addListener((added, removed) => serial(async () => {
    const w = await load();
    if (w && w.tabId === removed) { w.tabId = added; await save(w); keepTab(added, true); }
  }));

  async function focusInbox() {
    const w = await load();
    const tab = w && await tabAlive(w.tabId);
    if (!tab) { tell("The watched Outlook tab isn't open."); return; }
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    await chrome.windows.update(tab.windowId, { focused: true, state: "normal" }).catch(() => {});
  }
  ExtAlert.onClicked.addListener(id => { if (id !== ALERT) return; ExtAlert.clear(id); focusInbox(); });
  ExtAlert.onButtonClicked.addListener((id, index) => {
    if (id !== ALERT) return;
    ExtAlert.clear(id);
    if (index === 0) focusInbox(); else stop(true);
  });

  // ---------- the one alert ----------
  async function showCount(w, pending, arrived, resume) {
    const t = InboxCore.alertText(pending);
    if (!t) { await ExtAlert.clear(ALERT); return; }
    const opts = {
      type: "basic", iconUrl: chrome.runtime.getURL(ICON), title: t.title, message: t.message,
      contextMessage: "Inbox: " + (w.folder || w.title || "Outlook"), priority: 2,
      buttons: [{ title: "Open inbox" }, { title: "Stop watching" }], requireInteraction: true, silent: false
    };
    const shown = (await chrome.storage.session.get(SHOWN))[SHOWN];
    if (arrived > 0) await ExtAlert.create(ALERT, opts);   // new mail: show it (again, if you had closed it), with a sound
    else if (resume && !shown) await ExtAlert.create(ALERT, Object.assign(opts, { silent: true }));   // back after an update or restart, quietly
    else { await ExtAlert.update(ALERT, opts); return; }   // only the count went down: change it quietly if it's still up
    await chrome.storage.session.set({ [SHOWN]: true });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== "inboxWatch") return;
    const tabId = sender.tab ? sender.tab.id : null;
    if (msg.act === "hello") {
      serial(async () => {
        const w = await load();
        if (!w || tabId == null) return { watched: false };
        if (w.tabId === tabId) return { watched: true, watch: w };
        // same inbox opened again (after closing it, a reload into a new tab, or a Chrome restart)
        if (InboxCore.mailboxKey(sender.tab.url || "") === w.key && !(await tabAlive(w.tabId))) {
          w.tabId = tabId; w.windowId = sender.tab.windowId;
          await save(w); keepTab(tabId, true);
          return { watched: true, watch: w };
        }
        return { watched: false };
      }).then(sendResponse);
      return true;
    }
    if (msg.act === "report") {
      serial(async () => {
        const w = await load();
        if (!w || w.tabId !== tabId) return;
        const pending = Array.isArray(msg.pending) ? msg.pending.slice(0, 200) : [];
        w.waiting = pending.length; w.away = !!msg.away;
        await save(w);
        await showCount(w, pending, Number(msg.arrived) || 0, !!msg.resume);
      });
      return;
    }
    if (msg.act === "stop") { stop(true).then(r => sendResponse(r)); return true; }
    // from the popup
    if (msg.act === "status") { load().then(w => sendResponse({ watch: w })); return true; }
    if (msg.act === "start") {
      chrome.tabs.get(msg.tabId).then(tab => start(tab), () => ({ error: "Tab not found" })).then(r => sendResponse(r || {}));
      return true;
    }
  });
})();
