// Page variables: background side (loaded by background.js with importScripts, after vars-core.js).
// * Right-click anything on a web page > "Save as a {{variable}} for Tasks…": the element you right-clicked
//   (or the text you highlighted) gets a name; if the page wasn't ready for it, you click the element once.
// * Reads the variables from the open tabs: when Tasks asks (it does while it's open and a task uses one),
//   and when a tab on a variable's site loads or is switched to. The last value seen is kept.
// The site's permission is asked once when you save there (work sites are already allowed);
// without it a variable keeps its last value, and Tasks > {{ }} offers "Allow".
(() => {
  const MENU_ID = "pagevars-save";
  const FILES = ["changes.js", "vars/vars-core.js", "vars/vars-page.js"];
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
  // What a read confirmed goes to chrome.storage.session (PageVars.CONFIRM_KEY); Tasks shows a value as current only
  // while it is confirmed there. A read that finished after the page moved on, or older than the last one saved, is dropped.
  let running = null, again = false, seq = 0, savedSeq = 0;
  function refresh() {
    if (running) { again = true; return running; }
    running = (async () => {
      do { again = false; await readTabs(); } while (again);
    })().catch(e => console.warn("[pagevars] refresh:", e)).finally(() => { running = null; });
    return running;
  }
  const setConfirm = c => chrome.storage.session.set({ [PageVars.CONFIRM_KEY]: c }).catch(() => {});
  // Nothing is confirmed any more (the page you're on changed): Tasks stops showing values as current at once.
  async function unconfirm(reason) {
    const mine = ++seq;
    savedSeq = mine;
    await setConfirm({ at: 0, seq: mine, ids: {}, reason });
  }

  async function readTabs() {
    const mine = ++seq;
    const store = await PageVars.load();
    const read = store.read;
    if (!store.vars.length) return;
    const tabs = (await chrome.tabs.query({})).filter(t => !t.discarded && t.url);
    const win = await chrome.windows.getLastFocused().catch(() => null);
    const working = PageVars.workingTab(tabs, win && win.id);
    const plan = new Map();                        // tab id -> { tab, vars }
    const order = new Map();                       // var id -> its tabs, best first
    for (const v of store.vars) {
      const list = PageVars.tabsFor(v, tabs, win && win.id, read);
      order.set(v.id, list);
      for (const t of list) {
        if (!plan.has(t.id)) plan.set(t.id, { tab: t, vars: [] });
        plan.get(t.id).vars.push(v);
      }
    }
    const results = new Map(), failed = new Set();
    await Promise.all([...plan.values()].map(async ({ tab, vars }) => {
      const specs = vars.map(v => PageVars.specFor(v, tab.url, read));
      const opts = { settleMs: read.settleMs, settleMaxMs: read.settleMaxMs, watch: true };
      const run = async allFrames => {
        const target = { tabId: tab.id, allFrames };
        await chrome.scripting.executeScript({ target, files: FILES });
        const res = await chrome.scripting.executeScript({ target, func: (s, o) => window.__pageVars ? window.__pageVars.readAll(s, o) : null, args: [specs, opts] });
        const main = res.find(r => (r.frameId || 0) === 0);
        // the page didn't settle, or its address changed while reading: nothing here counts
        if (!main || !main.result || main.result.unsettled) return { values: {}, url: main && main.result ? main.result.url : "" };
        const merged = {};
        res.sort((a, b) => (a.frameId || 0) - (b.frameId || 0))   // the page itself before its frames
          .forEach(r => { if (r.result && !r.result.unsettled) Object.entries(r.result.values || {}).forEach(([id, f]) => { if (!merged[id]) merged[id] = f; }); });
        return { values: merged, url: main.result.url };
      };
      let got;
      try { got = await run(true); }
      catch { try { got = await run(false); } catch { failed.add(tab.id); return; } }
      // the tab may have moved to another record while it was being read
      const now = await chrome.tabs.get(tab.id).catch(() => null);
      if (!now || now.url !== got.url || now.url !== tab.url) { again = true; return; }
      results.set(tab.id, got.values);
    }));
    const found = {}, blocked = new Set();
    for (const v of store.vars) {
      const list = order.get(v.id) || [];
      for (const t of list) { const r = results.get(t.id); if (r && r[v.id]) { found[v.id] = r[v.id]; break; } }
      if (!found[v.id] && list.length && list.every(t => failed.has(t.id))) blocked.add(v.id);
    }
    if (mine < savedSeq) return;                   // a newer read (or a page change) already spoke
    savedSeq = mine;
    await PageVars.mutate(s => {
      // only the variables read now (one may have been added or renamed meanwhile)
      const known = new Set(store.vars.map(v => v.id));
      const part = { vars: s.vars.filter(v => known.has(v.id)) };
      return PageVars.applyReads(part, found, blocked) ? true : false;
    });
    const ids = Object.fromEntries(Object.entries(found).map(([id, f]) => [id, PageVars.cleanValue(f.value)]));
    await setConfirm({ at: Date.now(), seq: mine, tabId: working ? working.id : null, url: working ? working.url : "", ids });
  }

  // The tab you're working in changed (another tab or window, or a new address in it): drop what was confirmed and read again.
  let soon = 0, lastWorking = "";
  async function workingMaybeChanged(tabId) {
    const store = await PageVars.load();
    if (!store.vars.length) return;
    const tabs = (await chrome.tabs.query({})).filter(t => !t.discarded && t.url);
    const win = await chrome.windows.getLastFocused().catch(() => null);
    const w = PageVars.workingTab(tabs, win && win.id);
    const key = w ? w.id + " " + w.url : "";
    const changed = key !== lastWorking;
    if (changed) { lastWorking = key; await unconfirm("page changed"); }
    if (!changed && (tabId === undefined || !w || w.id !== tabId)) return;   // something in another tab: nothing to do
    clearTimeout(soon);
    soon = setTimeout(refresh, 0);
  }
  chrome.tabs.onUpdated.addListener((id, change) => { if (change.url || change.status === "complete") workingMaybeChanged(id); });
  chrome.tabs.onActivated.addListener(() => workingMaybeChanged());
  chrome.tabs.onRemoved.addListener(() => workingMaybeChanged());
  if (chrome.windows && chrome.windows.onFocusChanged) chrome.windows.onFocusChanged.addListener(() => workingMaybeChanged());

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === PageVars.MSG.CHANGED) {
      // a page we read says its record or address changed
      (msg.urlChanged ? unconfirm("address changed") : Promise.resolve()).then(() => refresh());
      return;
    }
    if (msg.type !== PageVars.MSG.REFRESH) return;
    refresh().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  });
})();
