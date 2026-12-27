// The extension's own alert window (opened by alert-background.js at the corner chosen in Settings).
// Shows every alert as a card; buttons and clicks go back to the background, which does what the feature asked.
(() => {
  const LIST = "extAlerts";
  const $ = id => document.getElementById(id);
  const send = (act, id, index) => chrome.runtime.sendMessage({ type: "extAlert", act, id, index }).catch(() => {});
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const APP = "WO Status Checker";
  const ICON = "../tasks/timer-128.png";
  const seen = new Set();
  const timers = new Map();

  function beep() {
    try {
      const ctx = new AudioContext(), o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine"; o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.45);
      o.connect(g).connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + 0.5);
      o.onended = () => ctx.close();
    } catch {}
  }

  function render(list) {
    list = (Array.isArray(list) ? list : []).filter(a => !a.expires || a.expires > Date.now());
    if (!list.length) { window.close(); return; }
    document.title = list.length > 1 ? `${list[0].title} (+${list.length - 1} more)` : list[0].title;   // the title bar Chrome adds
    let ring = false;
    $("cards").replaceChildren(...list.map(a => {
      const key = a.id + "@" + a.at;
      const card = el("div", "card" + (seen.has(key) ? "" : " fresh"));
      if (!seen.has(key)) { seen.add(key); if (!a.silent) ring = true; }
      const app = el("div", "app");
      const icon = document.createElement("img"); icon.src = ICON; icon.alt = "";
      app.append(icon, el("span", "", APP + " · " + new Date(a.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })));
      card.append(app);
      const body = el("div", "body");
      body.title = "Open";
      body.append(el("div", "title", a.title));
      if (a.message) body.append(el("div", "msg", a.message));
      if (a.contextMessage) body.append(el("div", "ctx", a.contextMessage));
      body.onclick = () => send("click", a.id);
      card.append(body);
      if (a.buttons && a.buttons.length) {
        const row = el("div", "btns");
        a.buttons.forEach((b, i) => { const btn = el("button", "", b.title); btn.onclick = () => send("button", a.id, i); row.append(btn); });
        card.append(row);
      }
      const x = el("button", "x", "✕"); x.title = "Close this alert"; x.onclick = () => send("close", a.id);
      card.append(x);
      if (a.expires && !timers.has(key)) timers.set(key, setTimeout(() => send("close", a.id), Math.max(0, a.expires - Date.now())));
      return card;
    }));
    if (ring) beep();
    const btn = document.querySelector(".btns button");
    fit();
    if (btn && document.hasFocus()) btn.focus();
  }

  // Make the window as tall as its cards, staying against its edge of the screen.
  async function fit() {
    const s = await AlertConfig.load();
    const area = { left: screen.availLeft || 0, top: screen.availTop || 0, width: screen.availWidth, height: screen.availHeight };
    const frame = Math.max(0, window.outerHeight - window.innerHeight);
    const want = Math.min(document.body.scrollHeight + frame, area.height - 2 * AlertConfig.MARGIN);
    const win = await chrome.windows.getCurrent().catch(() => null);
    if (!win || Math.abs(win.height - want) < 4) return;
    const top = AlertConfig.keepEdge(s.position, win.top, win.height, want, area);
    chrome.windows.update(win.id, { top, height: want }).catch(() => {});
  }

  chrome.storage.session.get(LIST).then(r => render(r[LIST]));
  chrome.storage.onChanged.addListener((changes, area) => { if (area === "session" && changes[LIST]) render(changes[LIST].newValue); });
  document.addEventListener("keydown", e => { if (e.key === "Escape") window.close(); });
})();
