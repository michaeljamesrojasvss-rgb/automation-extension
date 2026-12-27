// New-mail alerts: the part that runs in Outlook on the web (after inbox-core.js).
// It does nothing until the background says this tab is the watched inbox. Then it reads the email rows of the
// list (read only: it never opens, moves, marks or changes an email), works out which new emails are still not
// categorized (InboxCore.step) and tells the background, which shows or updates the one alert.
(() => {
  if (window.__inboxWatchLoaded) return;
  window.__inboxWatchLoaded = true;

  const ROW_SEL = 'div[role="option"][data-convid]';     // the same email rows the category buttons use (outlook-cat.js)
  const STATE = "inboxWatchState";                       // chrome.storage.local: InboxCore state, so a reload keeps counting
  const MIN_GAP = 500;                                   // look at most twice a second
  const norm = x => (x || "").replace(/\s+/g, " ").trim();
  const send = msg => chrome.runtime.sendMessage(Object.assign({ type: "inboxWatch" }, msg)).catch(() => null);

  let on = false, watch = null, state = null, lastSent = "", lastAway = null, lastStep = 0, timer = 0, saveTimer = 0;

  // ---------- reading the page ----------
  function folderTitle() {
    const h = document.querySelector('[data-app-section="MessageList"] [role="heading"][aria-level="2"]') ||
      document.querySelector('[role="complementary"][aria-label="Message list"] [role="heading"]');
    return h ? norm(h.getAttribute("aria-label") || h.textContent) : "";
  }
  const listShown = () => !!(document.querySelector('[data-app-section="MessageList"]') || document.querySelector(ROW_SEL));

  // Outlook shows categories as small colored tags on the row.
  function categoriesOf(row) {
    return [...row.querySelectorAll(".fui-Tag")].map(t => norm(t.textContent)).filter(t => t && !/^external$/i.test(t));
  }
  function readRow(row) {
    const spans = [...row.querySelectorAll("span[title]")];
    const dateEl = spans.find(x => /\d{1,2}:\d{2}/.test(x.getAttribute("title") || ""));
    const senderEl = spans.find(x => x !== dateEl);
    const subjEl = row.querySelector(".TtcXM");
    const label = row.getAttribute("aria-label") || "";
    return {
      id: row.getAttribute("data-convid"),
      time: dateEl ? norm(dateEl.getAttribute("title")) : "",
      unread: !!row.querySelector('button[title="Mark as read"]') || /^unread\b/i.test(label),
      categories: categoriesOf(row),
      from: senderEl ? norm(senderEl.getAttribute("title")) : "",
      subject: norm(subjEl ? subjEl.textContent : "")
    };
  }
  function scroller(el) {
    for (let e = el && el.parentElement; e && e !== document.body; e = e.parentElement) {
      const oy = getComputedStyle(e).overflowY;
      if ((oy === "auto" || oy === "scroll") && e.scrollHeight > e.clientHeight + 2) return e;
    }
    return null;
  }
  function snapshot() {
    const els = [...document.querySelectorAll(ROW_SEL)];
    const tops = new Map(els.map(e => [e, e.getBoundingClientRect().top]));
    els.sort((a, b) => tops.get(a) - tops.get(b));          // list order, even if Outlook keeps its rows out of order
    const seen = new Set(), rows = [];
    for (const e of els) { const r = readRow(e); if (r.id && !seen.has(r.id)) { seen.add(r.id); rows.push(r); } }
    const sc = scroller(els[0]);
    return { rows, atTop: !sc || sc.scrollTop < 8, rule: watch && watch.rule };
  }
  function isAway() {
    const here = folderTitle();
    if (watch.folder && here && here.toLowerCase() !== watch.folder.toLowerCase()) return true;
    return InboxCore.mailboxOf(InboxCore.mailboxKey(location.href)) !== InboxCore.mailboxOf(watch.key);
  }

  // ---------- the loop ----------
  function run() {
    timer = 0;
    if (!on) return;
    lastStep = Date.now();
    const away = isAway();
    if (away || !listShown()) { showPill(away); if (away !== lastAway) { lastAway = away; send({ act: "report", away, pending: InboxCore.waiting(state), arrived: 0 }); } return; }
    const r = InboxCore.step(state, snapshot());
    state = r.state;
    if (r.changed || r.arrived.length) saveSoon();
    const pending = InboxCore.waiting(state);
    const sig = pending.map(p => p.id + ":" + p.subject).join("|");
    if (r.arrived.length || sig !== lastSent || lastAway !== false) {
      lastSent = sig; lastAway = false;
      send({ act: "report", away: false, pending, arrived: r.arrived.length });
    }
    showPill(false, pending.length);
  }
  // Leading-edge throttle: a change is looked at right away (timers are slowed down in background tabs).
  function kick() {
    if (!on || timer) return;
    const wait = MIN_GAP - (Date.now() - lastStep);
    if (wait <= 0) run(); else timer = setTimeout(run, wait);
  }
  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { if (on && state) chrome.storage.local.set({ [STATE]: state }).catch(() => {}); }, 300);
  }
  const OURS = "#iw-pill";
  const mo = new MutationObserver(muts => {
    if (!on) return;
    if (muts.every(m => m.target.nodeType === 1 && m.target.closest && m.target.closest(OURS))) return;
    kick();
  });
  let tick = 0;

  async function start(w, reset) {
    watch = w; on = true; lastSent = ""; lastAway = null;
    if (reset) { state = InboxCore.fresh(); await chrome.storage.local.remove(STATE).catch(() => {}); }
    else state = (await chrome.storage.local.get(STATE).catch(() => ({})))[STATE] || InboxCore.fresh();
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["data-convid", "aria-label", "title", "aria-selected"] });
    clearInterval(tick); tick = setInterval(kick, 3000);   // safety net
    kick();
  }
  function stop() {
    on = false; watch = null; state = null;
    mo.disconnect(); clearInterval(tick); clearTimeout(timer); timer = 0;
    const p = document.getElementById("iw-pill"); if (p) p.remove();
  }

  // ---------- small "watching" pill on the page ----------
  function showPill(away, n) {
    let p = document.getElementById("iw-pill");
    if (!p) {
      p = document.createElement("div"); p.id = "iw-pill";
      p.style.cssText = "position:fixed;left:72px;bottom:10px;z-index:2147483000;display:flex;gap:6px;align-items:center;padding:3px 4px 3px 10px;" +
        "border-radius:14px;font:600 11px system-ui,Segoe UI,sans-serif;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.35);opacity:.9";
      const t = document.createElement("span"); t.className = "t";
      const b = document.createElement("button"); b.type = "button"; b.textContent = "Stop";
      b.title = "Stop new-mail alerts for this inbox";
      b.style.cssText = "cursor:pointer;border:0;border-radius:10px;padding:2px 8px;font:inherit;background:#fff;color:#0f548c";
      b.onclick = e => { e.preventDefault(); e.stopPropagation(); send({ act: "stop" }); };
      p.append(t, b);
      document.documentElement.appendChild(p);
    }
    const txt = away ? "\u{1F515} New-mail alerts paused: go back to " + (watch.folder || "the watched inbox")
      : "\u{1F514} New-mail alerts on" + (n ? " \u00b7 " + n + " not categorized" : "");
    const t = p.querySelector(".t"); if (t.textContent !== txt) t.textContent = txt;
    const bg = away ? "#8a6d00" : "#0f548c"; if (p.style.background !== bg) p.style.background = bg;
    p.title = away ? "This tab is showing another folder or mailbox, so new mail can't be seen. Open " + (watch.folder || "the inbox") + " again."
      : "This tab is watched for new mail. Keep it open (it can stay in the background).";
  }

  // ---------- talk to the background ----------
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== "inboxWatch") return;
    if (msg.act === "ping") { sendResponse({ ok: true }); return; }
    if (msg.act === "on") {
      const folder = folderTitle();
      start(Object.assign({}, msg.watch, { folder: folder || (msg.watch && msg.watch.folder) || "" }), !!msg.reset);
      sendResponse({ folder, key: InboxCore.mailboxKey(location.href) });
      return;
    }
    if (msg.act === "off") { stop(); sendResponse({ ok: true }); }
  });
  send({ act: "hello" }).then(r => { if (r && r.watched && !on) start(r.watch, false); });
})();
