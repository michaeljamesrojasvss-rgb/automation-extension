// Page variables: background side (loaded by background.js with importScripts, after vars-core.js).
// * Right-click anything on a web page > "Save as a {{variable}} for Tasks…": the element you right-clicked
//   (or the text you highlighted) gets a name; if the page wasn't ready for it, you click the element once.
// * Reads the variables from the open tabs: when Tasks asks (it does while it's open and a task uses one),
//   and when a tab on a variable's site loads or is switched to. The last value seen is kept.
// The site's permission is asked once when you save there (work sites are already allowed);
// without it a variable keeps its last value, and Tasks > {{ }} offers "Allow".
(() => {
  const MENU_ID = "pagevars-save";
  const FILES = ["vars/vars-core.js", "vars/vars-page.js"];
  const ICON = "tasks/timer-128.png";
  const PER_VAR_TABS = 6;

  function makeMenu() {
    chrome.contextMenus.remove(MENU_ID, () => {
      void chrome.runtime.lastError;
      chrome.contextMenus.create({
        id: MENU_ID, title: "Save as a {{variable}} for Tasks…",
        contexts: ["page", "selection", "link", "image", "editable", "frame"],
        documentUrlPatterns: ["https://*/*", "http://*/*"]
      }, () => void chrome.runtime.lastError);
    });
  }
  chrome.runtime.onInstalled.addListener(makeMenu);
  chrome.runtime.onStartup.addListener(makeMenu);

  function tell(message) {
    ExtAlert.create("pagevars-" + Date.now(), {
      type: "basic", iconUrl: chrome.runtime.getURL(ICON), title: "Page variables", message, priority: 0
    }).catch(() => {});
  }

  const pageToast = (tabId, frameId, text) => chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] }, func: t => window.__pageVars && window.__pageVars.toast(t), args: [text]
  }).catch(() => {});

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== MENU_ID || !tab || tab.id == null) return;
    const url = info.frameUrl || info.pageUrl || tab.url;
    const site = PageVars.sitePattern(url);
    // asked straight from the click (Chrome needs that); already-allowed sites answer at once without asking
    const allowed = site ? chrome.permissions.request({ origins: [site] }).catch(() => false) : Promise.resolve(false);
    saveFrom(tab, info.frameId || 0, !!info.selectionText, allowed);
  });

  async function saveFrom(tab, frameId, fromSelection, allowedP) {
    const allowed = await allowedP;
    const target = { tabId: tab.id, frameIds: [frameId] };
    let pick;
    try {
      await chrome.scripting.executeScript({ target, files: FILES });
      const store = await PageVars.load();
      const [r] = await chrome.scripting.executeScript({
        target, func: (names, sel) => window.__pageVars.save(names, sel), args: [store.vars.map(v => v.name), fromSelection]
      });
      pick = r && r.result;
    } catch (e) {
      tell("Chrome doesn't let extensions read this page (Chrome's own pages, the Web Store and PDFs are closed to them).");
      return;
    }
    if (!pick) return;
    const out = await PageVars.mutate(store => PageVars.put(store, pick));
    if (!out.ok) { pageToast(tab.id, frameId, "Not saved: " + out.error); return; }
    const v = out.var;
    const shown = v.part ? PageVars.applyPart(v.value, v.part).text : v.value;
    pageToast(tab.id, frameId, `Saved {{${v.name}}}` + (shown ? ` = ${shown.length > 60 ? shown.slice(0, 59) + "…" : shown}` : " (no value yet)") +
      (allowed ? ". Write it in a task to show it there." : ". Chrome didn't allow reading this site, so it updates only while this page stays open here: Tasks > {{ }} can allow it."));
  }

  // ---------------- reading the open tabs ----------------
  let running = null, again = false;
  function refresh() {
    if (running) { again = true; return running; }
    running = (async () => {
      do { again = false; await readTabs(); } while (again);
    })().catch(e => console.warn("[pagevars] refresh:", e)).finally(() => { running = null; });
    return running;
  }

  async function readTabs() {
    const store = await PageVars.load();
    if (!store.vars.length) return;
    const tabs = (await chrome.tabs.query({})).filter(t => !t.discarded && t.url);
    const win = await chrome.windows.getLastFocused().catch(() => null);
    const plan = new Map();                        // tab id -> { tab, vars }
    const order = new Map();                       // var id -> its tabs, best first
    for (const v of store.vars) {
      const list = PageVars.tabsFor(v, tabs, win && win.id).slice(0, PER_VAR_TABS);
      order.set(v.id, list);
      for (const t of list) {
        if (!plan.has(t.id)) plan.set(t.id, { tab: t, vars: [] });
        plan.get(t.id).vars.push(v);
      }
    }
    const results = new Map(), failed = new Set();
    await Promise.all([...plan.values()].map(async ({ tab, vars }) => {
      const specs = vars.map(v => PageVars.specFor(v, tab.url));
      const run = async allFrames => {
        const target = { tabId: tab.id, allFrames };
        await chrome.scripting.executeScript({ target, files: FILES });
        const res = await chrome.scripting.executeScript({ target, func: s => window.__pageVars ? window.__pageVars.readAll(s) : {}, args: [specs] });
        const merged = {};
        res.sort((a, b) => (a.frameId || 0) - (b.frameId || 0))   // the page itself before its frames
          .forEach(r => Object.entries(r.result || {}).forEach(([id, f]) => { if (!merged[id]) merged[id] = f; }));
        return merged;
      };
      try { results.set(tab.id, await run(true)); }
      catch { try { results.set(tab.id, await run(false)); } catch { failed.add(tab.id); } }
    }));
    const found = {}, blocked = new Set();
    for (const v of store.vars) {
      const list = order.get(v.id) || [];
      for (const t of list) { const r = results.get(t.id); if (r && r[v.id]) { found[v.id] = r[v.id]; break; } }
      if (!found[v.id] && list.length && list.every(t => failed.has(t.id))) blocked.add(v.id);
    }
    await PageVars.mutate(s => {
      // only the variables read now (one may have been added or renamed meanwhile)
      const known = new Set(store.vars.map(v => v.id));
      const part = { vars: s.vars.filter(v => known.has(v.id)) };
      return PageVars.applyReads(part, found, blocked) ? true : false;
    });
  }

  // A tab on a variable's site loaded or came to the front: read again (soon, once).
  let soon = 0;
  async function maybeRefresh(url) {
    const p = url ? PageVars.pageOf(url) : null;
    if (url && !p) return;
    const store = await PageVars.load();
    if (!store.vars.length || (p && !store.vars.some(v => v.host === p.host))) return;
    clearTimeout(soon);
    soon = setTimeout(refresh, 700);
  }
  chrome.tabs.onUpdated.addListener((id, change, tab) => { if (change.status === "complete") maybeRefresh(tab.url); });
  chrome.tabs.onActivated.addListener(info => chrome.tabs.get(info.tabId).then(t => maybeRefresh(t.url)).catch(() => {}));
  chrome.tabs.onRemoved.addListener(() => maybeRefresh(""));

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== PageVars.MSG.REFRESH) return;
    refresh().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  });
})();
