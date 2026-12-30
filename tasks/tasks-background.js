// Tasks in the background:
// * the keyboard shortcut opens the Tasks side panel
//   (sidePanel.open must be called straight from the shortcut - no await before it - or Chrome refuses it)
// * timers: an alarm at each timer's due time, a notification when it's due (two buttons, chosen in Settings: two snooze lengths, or Done and Snooze… which opens snooze.html;
//   stays until you act; reminds again every few minutes while overdue - see Settings in Up next),
//   and the overdue count on the extension icon.
importScripts("tasks/tasks-db.js", "tasks/tasks-store.js", "tasks/timers.js");
(() => {
  const OPEN_COMMAND = "open-tasks";             // must match the "commands" key in manifest.json
  const TAB_URL = "tasks/tasks.html?view=tab";
  const ALARM = "task-timer:";                   // + task id: that timer is due
  const TICK = "task-timer-tick";                // every minute: reminders and the badge
  const NOTE = "task-timer:";                    // notification id + task id
  const BUTTONS = "taskAlertButtons:";           // + task id (chrome.storage.session): the actions of its alert's buttons
  const FOCUS_KEY = "tasksFocusRequest";         // asks open Tasks views to show a task
  const ICON = "tasks/timer-128.png";
  const TIDY_KEY = "tasksTidyAt";                // when old closed tasks were last archived and histories trimmed
  const TIDY_EVERY_MS = 60 * 60 * 1000;          // how often that runs (on the minute tick)

  // getURL("") + path: getURL(path) gives the one-session address made for web pages (use_dynamic_url in
  // manifest.json, for the auto-hide panel), which Chrome refuses to open in a tab.
  const openInTab = (hash = "") => chrome.tabs.create({ url: chrome.runtime.getURL("") + TAB_URL + hash });

  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== OPEN_COMMAND) return;
    // Settings can make it open the pop-up over the page instead (modal-background.js); where the page has
    // no pop-up (chrome:// pages, the Web Store, PDFs, sites not allowed) it falls back to the side panel or a tab.
    const popup = tab && globalThis.TasksModalBg && TasksModalBg.settings().on && TasksModalBg.settings().command === "popup";
    if (popup) {
      chrome.tabs.sendMessage(tab.id, { type: TasksModal.MSG.TOGGLE }, { frameId: 0 })
        .catch(() => chrome.sidePanel ? chrome.sidePanel.open({ windowId: tab.windowId }) : Promise.reject())
        .catch(() => openInTab());
      return;
    }
    if (!tab || !chrome.sidePanel) { openInTab(); return; }
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => openInTab());
  });

  // ---------------- alarms ----------------
  let busy = Promise.resolve();
  const serial = fn => (busy = busy.then(fn, fn).catch(err => console.warn("Tasks timers:", err)));

  // One alarm per running timer, at its due time; the minute tick for the rest.
  // doc: the saved list when the caller already has it (a change event brings it), so it isn't read again.
  async function reschedule(given) {
    const doc = given || await TaskStore.load();
    const want = new Map();
    for (const it of TaskTimers.list(doc)) if (it.state === "running") want.set(ALARM + it.node.id, +new Date(it.node.timer.dueAt));
    for (const a of await chrome.alarms.getAll()) {
      if (!a.name.startsWith(ALARM)) continue;
      if (!want.has(a.name)) chrome.alarms.clear(a.name);
      else if (Math.abs(a.scheduledTime - want.get(a.name)) < 1000) want.delete(a.name);
    }
    for (const [name, when] of want) chrome.alarms.create(name, { when: Math.max(when, Date.now() + 1000) });
    if (!(await chrome.alarms.get(TICK))) chrome.alarms.create(TICK, { periodInMinutes: 1 });
    await check(doc);
  }

  // Alerts for overdue timers, the badge, and notifications of timers that ended.
  async function check(doc) {
    doc = doc || await TaskStore.load();
    const settings = await TaskTimers.loadSettings();
    const remind = Math.max(0, parseFloat(settings.remind) || 0);
    const due = TaskTimers.dueAlerts(doc, new Date(), remind);
    for (const it of due) await notify(it, settings);
    if (due.length) await TaskStore.mutate(d => due.forEach(it => TaskTimers.markNotified(d, it.node.id)));
    // close notifications whose timer is gone
    const live = new Set(TaskTimers.list(doc).filter(it => it.state === "overdue").map(it => NOTE + it.node.id));
    const shown = await ExtAlert.getAll();
    Object.keys(shown).forEach(id => { if (id.startsWith(NOTE) && !live.has(id)) ExtAlert.clear(id); });
    await badge(doc);
  }

  async function notify(it, settings) {
    const buttons = TaskTimers.alertButtons(settings);
    const where = it.path.slice(0, -1).map(n => n.title).join(" › ");
    const late = -it.secs >= 60 ? ` (${TaskTimers.durLabel(-it.secs)} overdue)` : "";
    const opts = {
      type: "basic", iconUrl: chrome.runtime.getURL(ICON),
      title: "⏰ " + it.node.title,
      message: (where || "Timer is up") + late,
      contextMessage: settings.alertMode === "snooze" ? "Click to open the task or mark it done" : "Click to open the task",
      buttons: buttons.map(b => ({ title: b.title })),
      requireInteraction: true, priority: 2, silent: false
    };
    // what this alert's buttons do, in case the settings change while it is on screen
    await chrome.storage.session.set({ [BUTTONS + it.node.id]: buttons.map(b => b.action) });
    await ExtAlert.create(NOTE + it.node.id, opts);        // at the corner chosen in Settings (alert/alert-background.js)
  }

  // The overdue count on the extension icon (left alone while the WO checker shows its progress, like "3/10").
  async function badge(doc) {
    const n = TaskTimers.list(doc).filter(it => it.state !== "running").length;
    const cur = await chrome.action.getBadgeText({});
    if (cur.includes("/")) return;
    const text = n ? String(n) : "";
    if (cur !== text) {
      await chrome.action.setBadgeText({ text });
      if (n) chrome.action.setBadgeBackgroundColor({ color: "#c62828" });
    }
    chrome.action.setTitle({ title: n ? `WO Status Checker - ${n} task timer${n > 1 ? "s" : ""} need attention` : "WO Status Checker" });
  }

  chrome.alarms.onAlarm.addListener(a => {
    if (a.name === TICK) serial(() => tidy());
    if (a.name === TICK || a.name.startsWith(ALARM)) serial(() => check());
  });

  // Keeps the list quick after years of use: closed tasks older than the Settings say move to the archive
  // (TaskStore.tidy: backup first, nothing deleted) and each task keeps only its newest timer events.
  async function tidy(now = false) {
    const last = (await chrome.storage.local.get(TIDY_KEY))[TIDY_KEY] || 0;
    if (!now && Date.now() - last < TIDY_EVERY_MS) return;
    await chrome.storage.local.set({ [TIDY_KEY]: Date.now() });
    const s = await TaskTimers.loadSettings();
    await TaskStore.tidy({ days: s.archiveDays, keep: s.historyKeep });
    await TaskStore.backupLatest(s.backupHours);  // a spare copy of the list, apart from IndexedDB (Settings)
  }

  // The window with the snooze lengths, where the alerts show (Windows notifications: the bottom right corner of the browser).
  async function pickSnooze(id) {
    const url = chrome.runtime.getURL("tasks/snooze.html#" + encodeURIComponent(id));
    const size = { width: 360, height: 220 };
    const alerts = await AlertConfig.load();
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
    const at = AlertConfig.usesWindow(alerts) ? await ExtAlert.placeBox(size, alerts)
      : win && win.width ? { left: win.left + win.width - size.width - 20, top: win.top + win.height - size.height - 20 } : {};
    const make = pos => chrome.windows.create({ url, type: "popup", focused: true, ...size, ...pos });
    await make(at).catch(() => make({}));        // Chrome refuses a place that is off the screen
  }

  // ---------------- notification buttons ----------------
  ExtAlert.onButtonClicked.addListener((nid, index) => {
    if (!nid.startsWith(NOTE)) return;
    const id = nid.slice(NOTE.length);
    ExtAlert.clear(nid);
    serial(async () => {
      const s = await TaskTimers.loadSettings();
      const shown = (await chrome.storage.session.get(BUTTONS + id))[BUTTONS + id];
      await chrome.storage.session.remove(BUTTONS + id);
      const action = (shown || TaskTimers.alertButtons(s).map(b => b.action))[index];
      if (action === "done") await TaskStore.mutate(d => TaskTimers.setDone(d, id, true, new Date(), s.foldDone, s.parentDone));
      else if (action === "pick") await pickSnooze(id);
      else if (action > 0) await TaskStore.mutate(d => TaskTimers.snooze(d, id, action));
    });
  });

  // Click: show the task - its page (if it belongs to one) and the Tasks panel on it.
  ExtAlert.onClicked.addListener(nid => {
    if (!nid.startsWith(NOTE)) return;
    const id = nid.slice(NOTE.length);
    ExtAlert.clear(nid);
    chrome.windows.getLastFocused({ windowTypes: ["normal"] }, win => {
      const opened = win && chrome.sidePanel ? chrome.sidePanel.open({ windowId: win.id }) : Promise.reject();
      serial(async () => {
        const doc = await TaskStore.load();
        const path = TaskStore.pathTo(doc, id);
        if (!path.length) return;
        await chrome.storage.local.set({ [FOCUS_KEY]: { id, at: Date.now() } });
        const link = TaskTimers.pageLinkOf(path), url = TaskTimers.pageOf(path);
        if (link) {
          const opts = TaskTimers.linkOpts(await TaskTimers.loadSettings());
          const t = (await chrome.tabs.query({})).find(x => TaskStore.linkMatches(link, x.url, opts));
          if (t) { await chrome.tabs.update(t.id, { active: true }); await chrome.windows.update(t.windowId, { focused: true }); }
          else if (url) await chrome.tabs.create({ url });
        }
        await opened.catch(() => openInTab("#" + encodeURIComponent(path.length > 1 ? path[path.length - 2].id : id)));
      });
    });
  });

  // ---------------- keep in step ----------------
  let soon = 0, changed = null;                  // changed: the list as the last change left it (read no second time)
  const later = () => { clearTimeout(soon); soon = setTimeout(() => serial(() => { const d = changed; changed = null; return reschedule(d); }), 300); };
  TaskStore.onChange(doc => { changed = doc; later(); });   // a change saved anywhere (wakes the background too)
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[TaskTimers.SETTINGS_KEY]) return;
    serial(() => tidy(true));                    // e.g. fewer days: archive now
    later();
  });
  // A view asks for the tasks to be moved into IndexedDB (they are moved here only: see TaskStore.mode).
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (!msg || msg.type !== TaskStore.MSG.MOVE_IN) return;
    serial(() => TaskStore.moveToIndexedDB(!!msg.again)
      .then(count => reply({ ok: true, count }), e => reply({ ok: false, error: String(e && e.message || e) })));
    return true;                                 // answers later
  });
  chrome.runtime.onStartup.addListener(() => { serial(() => tidy(true)); serial(() => reschedule()); });
  chrome.runtime.onInstalled.addListener(() => { serial(() => tidy(true)); serial(() => reschedule()); });
  serial(() => reschedule());
})();
