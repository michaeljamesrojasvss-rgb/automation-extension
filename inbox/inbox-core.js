// New-mail alerts for one Outlook inbox: the rules, with no browser parts (node tests require() it).
// inbox-content.js reads the email rows of the watched tab and calls step(); inbox-background.js shows the alert.
//
// What counts:
//  * "new" = an email that came in after you started watching. Emails already there are never counted.
//  * "still waiting" = new and not done yet. What "done" means is decided ONLY by isDone() below (DONE_WHEN):
//    for now an email is done once it has an Outlook category. An email that leaves the inbox (moved, deleted)
//    stops counting too.
(root => {
  // ---- the one place that decides "done" ----
  const DONE_RULES = {
    category: r => r.categories.length > 0,              // has any Outlook category (colored label)
    read: r => !r.unread,                                // opened / marked as read
    "category-or-read": r => r.categories.length > 0 || !r.unread
  };
  const DONE_WHEN = "category";
  const isDone = (row, rule) => !!(DONE_RULES[rule] || DONE_RULES[DONE_WHEN])(row);

  const MAX_SEEN = 3000;
  const EMPTY_MS = 5000;                                 // an empty list must stay empty this long (not just loading)                                 // remembered email ids (the oldest non-waiting ones go first)

  const fresh = () => ({ v: 1, ready: false, seen: {}, emptySince: 0 });

  // state: what fresh() returns, kept in storage between page loads.
  // snap: { rows: [{ id, time, unread, categories, from, subject }] in list order (top first),
  //         atTop: the list is scrolled to the top, rule?: a DONE_RULES name }
  // Returns { state, arrived: [ids that came in now and are waiting], changed: the waiting list changed }
  function step(state, snap, now = Date.now()) {
    const st = state && state.v === 1 ? state : fresh();
    const rows = (snap.rows || []).filter(r => r && r.id);
    const rule = snap.rule;
    const before = waitingIds(st).join("|");
    const arrived = [];

    // First look (or first look at the top of the list): everything shown now is "already there".
    if (!st.ready) {
      if (snap.atTop === false) {                        // started while scrolled down: wait for the top before trusting it
        for (const r of rows) if (!st.seen[r.id]) st.seen[r.id] = mk(r, rule, 0, now);
        return { state: st, arrived, changed: false };
      }
      for (const r of rows) st.seen[r.id] = Object.assign(st.seen[r.id] || {}, mk(r, rule, 0, now), { gone: false });
      st.ready = true; st.emptySince = rows.length ? 0 : now;
      return { state: st, arrived, changed: before !== waitingIds(st).join("|") };
    }

    const knewBefore = new Set(rows.filter(r => st.seen[r.id]).map(r => r.id));
    const anyKnown = knewBefore.size > 0;
    rows.forEach((r, i) => {
      const k = st.seen[r.id];
      if (k) {
        // a reply landing in a conversation you already have: same id, a new time, unread again
        if (r.time && k.t && r.time !== k.t && r.unread && !(k.newAt && !k.done && !k.gone)) {
          k.newAt = now;
          if (!isDone(r, rule)) arrived.push(r.id);
        }
        k.t = r.time || k.t; k.done = isDone(r, rule); k.gone = false;
        k.from = r.from || k.from; k.subject = r.subject || k.subject;
        return;
      }
      // Never seen before. New mail goes in ABOVE emails we know; emails further down that you scroll to are old.
      const aboveKnown = rows.slice(i + 1).some(x => knewBefore.has(x.id));
      const wasEmpty = !!st.emptySince && now - st.emptySince >= EMPTY_MS;
      const isNew = anyKnown ? aboveKnown : wasEmpty;      // a list that was truly empty: whatever shows up is new
      st.seen[r.id] = mk(r, rule, isNew ? now : 0, now);
      if (isNew && !st.seen[r.id].done) arrived.push(r.id);
    });

    // Waiting emails that aren't shown: at the top of the list, with older mail shown, they have left the inbox.
    if (snap.atTop !== false && rows.length && anyKnown) {   // (a whole new list, like Focused -> Other, proves nothing)
      const shown = new Set(rows.map(r => r.id));
      for (const [id, k] of Object.entries(st.seen)) {
        if (!k.newAt || k.done || k.gone || shown.has(id)) continue;
        if (rows.some(r => (st.seen[r.id].first || 0) < k.first || !st.seen[r.id].newAt)) k.gone = true;
      }
    }
    st.emptySince = rows.length ? 0 : st.emptySince || now;
    trim(st);
    return { state: st, arrived, changed: arrived.length > 0 || before !== waitingIds(st).join("|") };
  }

  function mk(r, rule, newAt, now) {
    return { t: r.time || "", done: isDone(r, rule), newAt, first: now, gone: false, from: r.from || "", subject: r.subject || "" };
  }

  // ids still waiting, newest first
  function waitingIds(st) {
    return Object.entries((st && st.seen) || {})
      .filter(([, k]) => k.newAt && !k.done && !k.gone)
      .sort((a, b) => b[1].newAt - a[1].newAt || b[1].first - a[1].first)
      .map(([id]) => id);
  }
  const waiting = st => waitingIds(st).map(id => ({ id, from: st.seen[id].from, subject: st.seen[id].subject }));

  function trim(st) {
    const ids = Object.keys(st.seen);
    if (ids.length <= MAX_SEEN) return;
    const keep = new Set(waitingIds(st));
    ids.filter(id => !keep.has(id)).sort((a, b) => st.seen[a].first - st.seen[b].first)
      .slice(0, ids.length - MAX_SEEN).forEach(id => { delete st.seen[id]; });
  }

  // The alert for the emails still waiting (newest first), or null when there are none.
  function alertText(list) {
    const n = (list || []).length;
    if (!n) return null;
    const line = w => [w.from, w.subject].filter(Boolean).join(" \u2013 ") || "(no subject)";
    const lines = list.slice(0, 3).map(line);
    if (n > 3) lines.push("+" + (n - 3) + " more");
    return {
      title: "\u{1F4EC} " + n + " new email" + (n === 1 ? "" : "s") + " not categorized yet",
      message: lines.join("\n")
    };
  }

  // Same inbox after a reload or a Chrome restart? Host family + the path up to the folder (not the open email).
  function mailboxKey(url) {
    try {
      const u = new URL(url);
      if (!/(^|\.)outlook\.(office|office365|cloud\.microsoft|live)\.com$|^outlook\.cloud\.microsoft$/i.test(u.hostname)) return "";
      const segs = u.pathname.split("/").filter(Boolean).map(s => { try { return decodeURIComponent(s).toLowerCase(); } catch { return s.toLowerCase(); } });
      const out = [];
      for (const s of segs) { if (s === "id" || s === "deeplink") break; out.push(s); }
      return "outlook/" + out.join("/");
    } catch { return ""; }
  }
  const isOutlook = url => mailboxKey(url) !== "";
  // The shared mailbox in a key ("" = your own), so switching mailboxes in the same tab is noticed.
  const mailboxOf = key => (String(key || "").split("/").find(s => s.includes("@")) || "");

  const api = { DONE_RULES, DONE_WHEN, MAX_SEEN, EMPTY_MS, isDone, fresh, step, waitingIds, waiting, alertText, mailboxKey, mailboxOf, isOutlook };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.InboxCore = api;
})(typeof self !== "undefined" ? self : this);
