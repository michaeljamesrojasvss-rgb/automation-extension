// The extension's alerts, background side (loaded by background.js with importScripts, after alert-config.js).
// ExtAlert works like chrome.notifications (create, update, clear, getAll, onButtonClicked, onClicked), so features
// call it instead. With the position set to "Windows notification" it is chrome.notifications; otherwise every
// alert is a card in one small window (alert/alert.html) at the chosen corner of the main monitor (or the
// monitor you last used Chrome on). The cards live in chrome.storage.session, so the window and the worker agree after a restart.
const ExtAlert = (() => {
  const LIST = "extAlerts";          // chrome.storage.session: [{ id, title, message, contextMessage, buttons, sticky, silent, expires, at }]
  const WIN = "extAlertWin";         // chrome.storage.session: id of the alert window
  const PAGE = "alert/alert.html";
  const SHORT_MS = 10000;            // alerts without requireInteraction go away after this, like Chrome's
  const buttonListeners = [], clickListeners = [];

  let busy = Promise.resolve();
  const serial = fn => (busy = busy.then(fn, fn).catch(err => console.warn("Alerts:", err)));

  const getList = async () => {
    const list = (await chrome.storage.session.get(LIST))[LIST];
    return (Array.isArray(list) ? list : []).filter(a => !a.expires || a.expires > Date.now());
  };
  const setList = list => chrome.storage.session.set({ [LIST]: list });
  const getWin = async () => {
    const id = (await chrome.storage.session.get(WIN))[WIN];
    return id == null ? null : chrome.windows.get(id).catch(() => null);
  };
  let replacing = -1;                // the window we close ourselves (to bring a new one in front)

  const displays = () => new Promise(r => {
    try { chrome.system.display.getInfo(d => { void chrome.runtime.lastError; r(d || []); }); } catch { r([]); }
  });

  // The work area of the main monitor, or of the one with the Chrome window you last used (Settings > Notifications).
  async function workArea(settings) {
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
    const d = AlertConfig.displayFor(await displays(), win && win.width ? win : null, settings.screen);
    if (d) return d.workArea;
    return win && win.width ? { left: win.left, top: win.top, width: win.width, height: win.height } : null;
  }

  // Where a window of `size` goes for the current setting (the snooze window uses it too). {} = let Chrome pick.
  async function placeBox(size, settings) {
    const s = settings || await AlertConfig.load();
    const area = await workArea(s);
    return area ? AlertConfig.place(area, s.position, size) : { width: size.width, height: size.height };
  }

  async function showWindow(list, bringToFront) {
    const s = await AlertConfig.load();
    const size = { width: AlertConfig.WIDTH, height: AlertConfig.estimateHeight(list.length) };
    let win = await getWin();
    if (win && !bringToFront) return;                         // the page fits itself to the cards
    if (win && s.front) { await chrome.windows.update(win.id, { focused: true, state: "normal" }).catch(() => {}); return; }
    const box = await placeBox(size, s);
    if (win) { replacing = win.id; await chrome.windows.remove(win.id).catch(() => {}); }
    const make = pos => chrome.windows.create({ url: chrome.runtime.getURL(PAGE), type: "popup", focused: s.front, ...pos });
    win = await make(box).catch(() => make({ width: size.width, height: size.height }));   // Chrome refuses a place off the screen
    await chrome.storage.session.set({ [WIN]: win.id });
    if (!s.front) chrome.windows.update(win.id, { drawAttention: true }).catch(() => {});
  }

  async function closeWindow() {
    const win = await getWin();
    await chrome.storage.session.remove(WIN);
    if (win) { replacing = win.id; await chrome.windows.remove(win.id).catch(() => {}); }
  }

  function create(id, opts) {
    return serial(async () => {
      const s = await AlertConfig.load();
      if (!AlertConfig.usesWindow(s)) {
        await removeCard(id);
        await chrome.notifications.clear(id).catch(() => {});
        await chrome.notifications.create(id, opts);
        return;
      }
      await chrome.notifications.clear(id).catch(() => {});     // shown before the setting changed
      const card = {
        id, title: String(opts.title || ""), message: String(opts.message || ""), contextMessage: String(opts.contextMessage || ""),
        buttons: (opts.buttons || []).map(b => ({ title: String(b.title || "") })),
        sticky: !!opts.requireInteraction, silent: !opts.requireInteraction || opts.silent === true,   // a sound for alerts that wait for you
        expires: opts.requireInteraction ? 0 : Date.now() + SHORT_MS, at: Date.now()
      };
      const list = (await getList()).filter(a => a.id !== id);
      list.unshift(card);                                       // newest on top
      await setList(list);
      await showWindow(list, true);
    });
  }

  // Change an alert that is still on screen, quietly: no sound, not brought to the front, same place in the list.
  // Resolves true if it was on screen (and is now changed), false if it was gone (closed, clicked or never shown).
  function update(id, opts) {
    return serial(async () => {
      const s = await AlertConfig.load();
      if (!AlertConfig.usesWindow(s)) {
        return new Promise(r => chrome.notifications.update(id, opts, ok => { void chrome.runtime.lastError; r(!!ok); }));
      }
      const list = await getList(), i = list.findIndex(a => a.id === id);
      if (i < 0) return false;
      const old = list[i];
      list[i] = Object.assign({}, old, {
        title: String(opts.title != null ? opts.title : old.title), message: String(opts.message != null ? opts.message : old.message),
        contextMessage: String(opts.contextMessage != null ? opts.contextMessage : old.contextMessage),
        buttons: opts.buttons ? opts.buttons.map(b => ({ title: String(b.title || "") })) : old.buttons
      });                                                       // same "at": the window doesn't flash or beep for it
      await setList(list);
      await showWindow(list, false);
      return true;
    }).then(v => v === true);
  }

  async function removeCard(id) {
    const list = await getList();
    const left = list.filter(a => a.id !== id);
    if (left.length !== list.length) await setList(left);
    if (!left.length) await closeWindow();
    return left;
  }

  const clear = id => serial(async () => {
    await chrome.notifications.clear(id).catch(() => {});
    await removeCard(id);
  });

  // { id: true } of every alert on screen, either kind
  async function getAll() {
    await busy;
    const out = Object.assign({}, await chrome.notifications.getAll());
    for (const a of await getList()) out[a.id] = true;
    return out;
  }

  const fire = (list, ...args) => list.forEach(fn => { try { fn(...args); } catch (e) { console.warn("Alerts:", e); } });
  chrome.notifications.onButtonClicked.addListener((id, index) => { if (id === "ext-test") clear(id); else fire(buttonListeners, id, index); });
  chrome.notifications.onClicked.addListener(id => { if (id === "ext-test") clear(id); else fire(clickListeners, id); });

  // From the alert window (and the "Show a test alert" button in Settings).
  chrome.runtime.onMessage.addListener(msg => {
    if (!msg || msg.type !== "extAlert") return;
    if (msg.act === "test") {
      create("ext-test", { type: "basic", title: "⏰ Test alert", message: "This is where the extension's alerts will show.",
        contextMessage: "Click a button or ✕ to close it", buttons: [{ title: "OK" }, { title: "Close" }], requireInteraction: true, silent: false });
      return;
    }
    if (msg.id === "ext-test") { clear("ext-test"); return; }
    if (msg.act === "close") clear(msg.id);
    else if (msg.act === "button") { clear(msg.id); fire(buttonListeners, msg.id, msg.index); }
    else if (msg.act === "click") { clear(msg.id); fire(clickListeners, msg.id); }
  });

  // You closed the alert window: that dismisses its alerts (reminders bring them back, like Chrome's).
  chrome.windows.onRemoved.addListener(winId => serial(async () => {
    if (winId === replacing) { replacing = -1; return; }
    const id = (await chrome.storage.session.get(WIN))[WIN];
    if (id !== winId) return;
    await chrome.storage.session.remove(WIN);
    await setList([]);
  }));

  return {
    create, update, clear, getAll, placeBox,
    onButtonClicked: { addListener: fn => buttonListeners.push(fn) },
    onClicked: { addListener: fn => clickListeners.push(fn) }
  };
})();
