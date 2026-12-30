// Tasks page: the same page runs in the side panel, in a full tab (?view=tab), in the auto-hide
// panel at the edge of a web page (?view=edge, see edge-content.js) and in the pop-up over a web page
// (?view=modal, see modal-content.js).
// All changes go through TaskStore.mutate; every open view redraws from storage changes.
// Tasks nest without limit. Every action has a mouse way (buttons, drag and drop, right-click)
// and a keyboard way (on a selected row, see the ? help).
//
// Views:
//   All        every task; you can focus on one task (its sub-tasks only, with a path back up).
//   This page  side panel only: follows the browser tab. When the tab's address is connected to a
//              task, the panel switches to This page, focused on that task; otherwise it shows All.
//   Up next    every timer: waiting for a length, overdue, then soonest first (see timers.js).
//   In a full tab the focused task is in the address (#id), so Back/Forward and bookmarks work.
(() => {
  const $ = id => document.getElementById(id);
  const OPEN_COMMAND = "open-tasks";             // must match the "commands" key in manifest.json
  const UNDO_MS = 6000;
  const view = new URLSearchParams(location.search).get("view");
  const inTab = view === "tab";
  const inEdge = view === TasksEdge.VIEW;        // drawn over a web page: must not take the keyboard from it
  const inModal = view === TasksModal.VIEW;      // the pop-up over a web page (it gives this the keyboard when opened)
  const onPage = inEdge || inModal;              // drawn inside a web page: follows that tab
  let showDone = true;
  let doc = TaskStore.newDoc();                  // the last copy drawn
  let editingId = "";                            // don't redraw under the user while they rename
  let editDone = null;                           // the save of the last rename (a promise), so a change can wait for it
  const foldsPending = new Map();                // task id -> { want: folded or not }: shown, not saved yet (see toggleCollapsed)
  let foldChain = Promise.resolve();
  let pendingDoc = null;
  let composer = null;                           // inline "new task" box: { mode: "after" | "child", anchorId }
  let focusId = "";                              // the selected row, kept across redraws
  let dragId = "";
  let undoTimer = 0;

  let mode = "all";                              // "all" | "page"
  let allZoom = inTab ? decodeURIComponent(location.hash.slice(1)) : "";   // focused task in All ("" = everything)
  let pageZoom = "";                             // focused task in This page (the connected task or one under it)
  let page = { url: "", title: "" };             // the browser tab the side panel follows
  let pageNodeId = "";                           // the task connected to that page
  let winId = null;
  let ownTabId = null;                           // auto-hide panel and pop-up only: the browser tab it is drawn in

  if (inModal) document.body.classList.add("modal");
  if (inTab) { document.body.classList.add("tab"); $("openTab").hidden = true; $("tabPage").hidden = true; }
  let settings = TaskTimers.normSettings();
  let pvars = PageVars.normalize();              // page variables: {{name}} in a title shows its value
  let vconfirm = { at: 0, ids: {} };             // what the last read confirmed on the tab you're working in (see vars-background.js)
  // the variables with what is confirmed now: a value counts as current only while confirmed
  const vstore = () => Object.assign({}, pvars, { confirm: vconfirm });
  let goPending = null;                          // { id, until }: show this task once the page switch settles

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  // A title, with each {{name}} drawn as its page variable's value (see vars/vars-core.js).
  function titleInto(t, text) {
    t.replaceChildren();
    if (!PageVars.hasTokens(text)) { t.textContent = text; return t; }
    for (const seg of PageVars.segments(text, vstore())) {
      if (seg.text !== undefined) { t.append(seg.text); continue; }
      const shown = seg.state === "live" || seg.state === "old" || seg.state === "clock" ? seg.value : seg.raw;
      const c = el("span", "pv " + seg.state, shown);
      c.title = seg.clock || (seg.state === "bad" && !seg.var) ? PageVars.describeClock(seg, pvars.clock) : PageVars.describeSeg(seg);
      t.append(c);
    }
    return t;
  }
  const rowOf = id => document.querySelector(`.row[data-id="${CSS.escape(id)}"]`);
  const visibleRows = () => [...document.querySelectorAll("#lists .row")].filter(r => r.offsetParent);
  const save = fn => TaskStore.mutate(fn);
  // A change shown here at once, on this view's copy, and then saved (Settings: showAtOnce). The saved copy then
  // redraws every view as usual, this one too, so what shows is always what was saved in the end.
  // Only for changes that name their tasks by id: one that puts a ready-made task object in would share it.
  // While such changes are still being saved, a saved copy from before them would undo them on screen for a moment,
  // so it waits (savedDoc) and is drawn once this view's saves are all done.
  let saving = 0, savedDoc = null;
  const saveNow = fn => {
    if (!settings.showAtOnce) return save(fn);
    // on a copy: a change reads the task it was made on (like !n.done) again when it is saved, so that task must not
    // have changed by then
    try { const copy = structuredClone(doc); fn(copy); render(copy); } catch (e) { console.warn("Tasks: shown once saved instead", e); }
    saving++;
    return save(fn)
      .catch(async e => { savedDoc = await TaskStore.load(); throw e; })         // not saved: show what is
      .finally(() => { if (--saving === 0 && savedDoc) { const d = savedDoc; savedDoc = null; render(d); } });
  };
  const takeSaved = d => { if (saving) savedDoc = d; else render(d); };
  // A text box that grows with its lines.
  const autoGrow = ta => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + 2 + "px"; };
  // Types a real Tab character where the cursor is (works in text boxes and while editing a title; Ctrl+Z undoes it).
  const plainTab = e => e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
  const typeTab = () => document.execCommand("insertText", false, "\t");
  const zoomId = () => mode === "page" ? pageZoom : mode === "all" ? allZoom : "";
  const pageIsWeb = () => !!TaskStore.cleanUrl(page.url);
  const linkOpts = () => TaskTimers.linkOpts(settings);      // the page-link matching settings

  // ---------------- search (like Workflowy's, see search.js) ----------------
  // While something is typed in the box, the view shows only the tasks that match and the tasks they sit in.
  // filt: what the last drawing showed ({ hit, path, show, count }), null when not searching.
  // searchOpen / searchFold: ▸/▾ pressed during this search (shown in full / folded away); the tasks themselves don't change.
  let query = "", parsedQ = null, filt = null, searchSig = "", searchTimer = 0;
  const searchOpen = new Set(), searchFold = new Set();
  const searchText = n => {
    if (!settings.searchLinks) return n.title;
    const lk = TaskStore.linkOf(n);
    return lk ? n.title + "\n" + lk.id + (lk.label ? " " + lk.label : "") : n.title;
  };
  const searchKeep = n => settings.searchClosed || !(n.done || n.cancelled);
  const searchWith = () => ({ words: settings.searchWords, kids: settings.searchKids, keep: searchKeep });
  // Are this task's sub-tasks shown? free: drawn in full under a task opened with ▸ during the search.
  function kidsOpen(n, free) {
    if (!filt || free) return !n.collapsed;
    if (searchFold.has(n.id)) return false;
    if (searchOpen.has(n.id) || filt.path.has(n.id)) return true;
    return settings.searchKids === "all" && !n.collapsed;
  }
  // ▸/▾: during a search it only changes what this search shows; otherwise it folds the task as always.
  function toggleKids(n, free) {
    if (!filt || free) return toggleCollapsed(n);
    if (kidsOpen(n, false)) { searchFold.add(n.id); searchOpen.delete(n.id); }
    else { searchOpen.add(n.id); searchFold.delete(n.id); }
    redraw();
  }
  // Highlights what matched in a drawn title (each piece of text on its own, so page-variable values keep their colour).
  function markInto(t) {
    if (!parsedQ || !settings.searchMark) return t;
    const walker = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    for (const tn of texts) {
      const rs = TaskSearch.ranges(tn.data, parsedQ, settings.searchWords);
      if (!rs.length) continue;
      const frag = document.createDocumentFragment();
      let at = 0;
      for (const [a, b] of rs) {
        if (a > at) frag.append(tn.data.slice(at, a));
        frag.append(el("mark", "", tn.data.slice(a, b)));
        at = b;
      }
      if (at < tn.data.length) frag.append(tn.data.slice(at));
      tn.replaceWith(frag);
    }
    return t;
  }
  function searchPlaceholder(node) {
    const key = settings.searchKey ? ` (${settings.searchKey})` : "";
    const where = mode === "next" ? "Up next" : node ? `in "${short(node.title.split("\n")[0])}"` : mode === "page" ? "this page's task" : "all tasks";
    return `Search ${where}${key}`;
  }
  function drawSearch(node, count) {
    const bar = $("searchBar"), on = settings.searchOn;
    bar.hidden = !on;
    try { localStorage.setItem(globalThis.TASKS_SEARCH_OFF_KEY || "tasksSearchOff", on ? "0" : "1"); } catch { /* full or off */ }
    $("search").placeholder = searchPlaceholder(node);
    bar.classList.toggle("on", !!parsedQ);
    const c = $("searchCount");
    c.textContent = parsedQ ? (count ? `${count} found` : "none here") : "";
    c.classList.toggle("none", !!parsedQ && !count);
    $("helpSearchKey").textContent = settings.searchKey || "no shortcut set";
    $("helpFoldKey").textContent = settings.foldKey || "no shortcut set";
  }
  // Runs the search on what is typed now (right away, not after the pause).
  function applySearch() {
    clearTimeout(searchTimer);
    const v = settings.searchOn ? $("search").value : "";
    if (v === query) return;
    const was = !!parsedQ;
    query = v;
    parsedQ = TaskSearch.parse(v);
    searchSig = parsedQ ? JSON.stringify([v, settings.searchWords, settings.searchMark]) : "";
    searchOpen.clear(); searchFold.clear();
    openLimit = FIRST_PAINT.tasks;               // like at opening: the first results at once, the rest over the next frames
    redraw();
    if (was && !parsedQ && focusId) {             // back to the full view: keep the task you were on in sight
      const r = rowOf(focusId);
      if (r) r.scrollIntoView({ block: "center" });
    }
  }
  const noMatch = node => {
    const li = el("li", "empty", `No task here matches "${query.trim()}".`);
    if (node || mode === "page") {
      const b = el("button", "searchAll", "Search all tasks");
      b.title = "Keep this search and look in every task";
      b.onclick = () => { mode = "all"; zoomTo(""); };
      li.append(b);
    }
    return li;
  };

  // ---------------- views and focus ----------------
  // Keeps the view state valid after the tasks or the page changed.
  function reconcile() {
    const linked = page.url ? TaskStore.findByUrl(doc, page.url, linkOpts()) : null;
    const id = linked ? linked.id : "";
    if (id !== pageNodeId) {                     // the page got (dis)connected, or another task took it
      pageNodeId = id;
      if (id) { if (mode !== "next") mode = "page"; pageZoom = id; } else if (mode === "page") mode = "all";
    }
    if (pageZoom && (!pageNodeId || !TaskStore.isInside(doc, pageNodeId, pageZoom))) pageZoom = pageNodeId;
    if (allZoom && !TaskStore.find(doc, allZoom)) setAllZoom("");
  }

  function setAllZoom(id, push) {
    allZoom = id;
    if (!inTab) return;
    const want = id ? "#" + encodeURIComponent(id) : "";
    if (location.hash !== want) history[push ? "pushState" : "replaceState"](null, "", location.pathname + location.search + want);
  }

  // Focus the view on a task ("" = back to everything), selecting selectId (or the first row).
  function zoomTo(id, selectId = "") {
    if (mode === "page" && id && pageNodeId && TaskStore.isInside(doc, pageNodeId, id)) pageZoom = id;
    else { mode = "all"; setAllZoom(id, true); }
    focusId = selectId;
    composer = null;
    redraw();
    const r = (selectId && rowOf(selectId)) || visibleRows()[0];
    (r || $("newTitle")).focus();
  }

  // One level up from the focused task (out of the page's task goes to All).
  function zoomOut() {
    const z = zoomId();
    if (!z) return;
    const p = TaskStore.parentOf(doc, z);
    if (mode === "page" && z === pageNodeId) mode = "all";
    zoomTo(p ? p.id : "", z);
  }
  const focusSelected = () => { const r = focusId && rowOf(focusId); if (r) r.focus(); };

  function setMode(m) {
    mode = m;
    if (m === "page") pageZoom = pageNodeId;
    focusId = ""; composer = null;
    redraw();
  }

  // ---------------- the page the side panel follows ----------------
  async function refreshPage() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, windowId: winId });
      setPage(tab);
    } catch { /* window closing */ }
  }
  function setPage(tab) {
    const url = (tab && tab.url) || "", title = (tab && tab.title) || "";
    if (url === page.url && title === page.title) return;
    const hashOf = u => { try { return new URL(u).hash; } catch { return ""; } };
    const moved = !TaskStore.sameUrl(url, page.url) || !TaskStore.cleanUrl(url) || (!linkOpts().ignoreHash && hashOf(url) !== hashOf(page.url));
    page = { url, title };
    if (moved) {                                 // a different page: its task, or All
      pageNodeId = "";
      const linked = TaskStore.findByUrl(doc, url, linkOpts());
      if (linked) { pageNodeId = linked.id; if (mode !== "next") mode = "page"; pageZoom = linked.id; }
      else if (mode === "page") mode = "all";
      if (goPending && Date.now() < goPending.until) { const id = goPending.id; setTimeout(() => goToTask(id), 0); }
      composer = null;
    }
    redraw();
  }
  async function watchPage() {
    if (inTab) return;
    if (onPage) {                                // its own tab, even while another one is in front
      const own = await chrome.tabs.getCurrent();
      ownTabId = own.id; winId = own.windowId;
      chrome.tabs.onUpdated.addListener((id, change, tab) => { if (id === ownTabId && (change.url || change.title)) setPage(tab); });
      chrome.tabs.onAttached.addListener((id, info) => { if (id === ownTabId) winId = info.newWindowId; });
      setPage(own);
      return;
    }
    winId = (await chrome.windows.getCurrent()).id;
    chrome.tabs.onActivated.addListener(info => { if (info.windowId === winId) refreshPage(); });
    chrome.tabs.onUpdated.addListener((id, change, tab) => {
      if (tab.active && tab.windowId === winId && (change.url || change.title)) setPage(tab);
    });
    await refreshPage();
  }

  // Shows a task's connected page: switches to an open tab its link matches, else opens its address.
  async function openLink(link) {
    if (!link) return;
    const tabs = await chrome.tabs.query({});
    const t = tabs.find(x => TaskStore.linkMatches(link, x.url, linkOpts()));
    const url = TaskStore.openUrlOf(link);
    if (t) { chrome.tabs.update(t.id, { active: true }); chrome.windows.update(t.windowId, { focused: true }); }
    else if (url) chrome.tabs.create({ url });
    else toast("This pattern has no address to open. Edit page address… to give it one.");
  }
  // What a link matches, in words (for tooltips).
  function linkWords(link) {
    const m = TaskStore.matchOf(link);
    const h = link.hash ? " " + link.hash : "";
    return m === "under" ? `Connected to ${link.id}${h} and every page under it`
      : m === "pattern" ? `Connected to pages like ${link.id} (* = any text)` : `Connected to ${link.id}${h}`;
  }

  // Shows a page by its address: switches to its tab if it is open, else opens it.
  async function openUrl(url) {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find(x => TaskStore.sameUrl(x.url, url));
    if (t) { chrome.tabs.update(t.id, { active: true }); chrome.windows.update(t.windowId, { focused: true }); }
    else chrome.tabs.create({ url });
  }

  // ---------------- drawing ----------------
  // The tick box, or ⊘ for an N/A task, or Yes / N/A buttons for an unanswered condition.
  function stateControl(n) {
    if (n.note) {
      const b = el("span", "bullet", "•");
      b.title = "A note (not a task). Right-click → Turn into a task";
      return b;
    }
    if (n.cancelled) {
      const b = el("button", "nabox", "⊘");
      b.tabIndex = -1; b.title = "N/A (not needed). Click to open it again (Shift+Space)";
      b.onclick = () => toggleNA(live(n));
      return b;
    }
    if (n.condition && !n.answer) {
      const wrap = el("span", "condbtns");
      const yes = el("button", "cyes", "✓ Yes");
      yes.tabIndex = -1; yes.title = "Yes, this applies: show its steps (Space)";
      yes.onclick = () => act(live(n), d => TaskStore.answer(d, n.id, "yes"));
      const no = el("button", "cno", "N/A");
      no.tabIndex = -1; no.title = "Doesn't apply: mark it and its steps N/A (Shift+Space)";
      no.onclick = () => toggleNA(live(n));
      wrap.append(yes, no);
      return wrap;
    }
    const cb = el("input");
    cb.type = "checkbox"; cb.checked = n.done; cb.tabIndex = -1;
    cb.title = n.done ? "Mark as not done" : TaskTimers.isRepeating(n)
      ? `Done for this round: the task stays open and its timer starts again (repeats ${TaskTimers.repeatLabel(n)})`
      : "Mark as done";
    // a click turns the task the other way from how it is now (the newest copy), read at the click: a box redrawn
    // or reused just before can show a state the task no longer has, and the save must do what was clicked
    cb.onchange = () => { const cur = live(n), want = !cur.done; cb.checked = want; act(cur, d => TaskTimers.setDone(d, n.id, want, new Date(), settings.foldDone, settings.parentDone)); };
    return cb;
  }

  // Small tags after the title: N/A, and for conditions "if" / "Yes".
  function tags(n) {
    const out = [];
    if (n.condition) {
      if (n.answer) {
        const t = el("button", "tag yes", "Yes ↺");
        t.tabIndex = -1; t.title = "Answered Yes. Click to undo the answer";
        t.onclick = () => act(live(n), d => TaskStore.answer(d, n.id, ""));
        out.push(t);
      } else out.push(Object.assign(el("span", "tag cond", "if"), { title: "A condition: answer Yes or N/A" }));
    }
    if (n.cancelled) out.push(el("span", "tag na", "N/A"));
    if (TaskTimers.isRepeating(n)) {
      const t = el("button", "tag rep", "↻");
      t.tabIndex = -1;
      t.title = `Recurring: repeats ${TaskTimers.repeatLabel(n)}. Ticking it starts the timer again.` +
        (n.lastRoundAt ? `\nLast done at ${new Date(n.lastRoundAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.` : "") +
        "\nClick for timer options (stop repeating, done for good)";
      t.onclick = () => { const r = t.getBoundingClientRect(); showTimerMenu(r.left, r.bottom + 2, live(n)); };
      out.push(t);
    }
    return out;
  }

  // N/A on or off, with Undo.
  async function toggleNA(n) {
    const before = TaskStore.stateOf(doc, n.id);
    focusId = n.id;
    const r = await saveNow(d => TaskTimers.setCancelled(d, n.id, !n.cancelled, new Date(), settings.foldDone, settings.parentDone));
    handleAsk(r);
    if (!n.cancelled) toast(`"${n.title}" marked N/A` + (r.parents.length ? `, and ${parentNames(r.parents)} done` : ""),
      () => save(d => { TaskTimers.undoParents(d, r.parents); return TaskStore.restoreState(d, n.id, before); }));
  }

  // ---- drawing only what changed ----
  // Every change used to rebuild every row, and the browser then laid out thousands of rows again (the lag, and the
  // white screen at start). Now each task's row is kept with a signature of everything it shows; a redraw rebuilds
  // only the rows whose signature changed and leaves the others where they are in the page (see syncList).
  const rowCache = new Map();                    // task id -> { sig, li, row, ul, gen }
  let drawGen = 0, cacheEpoch = "", varsSig = "";
  let byId = new Map();                          // task id -> the node in the copy drawn
  const live = n => byId.get(n.id) || n;         // the newest copy of a task (rows are kept across redraws)
  function indexDoc() {
    byId = new Map();
    const walk = list => { for (const n of list) { byId.set(n.id, n); walk(n.children); } };
    walk(doc.tasks);
  }
  // Everything a row shows, as text: its own fields, its sub-task counts, and the variable values when its title uses them.
  function rowSig(n, underNA) {
    const { children, history, ...own } = n;
    const c = TaskStore.childCount(n);
    return JSON.stringify(own) + "|" + children.length + "|" + c.done + "," + c.na + "," + c.total + "|" + (underNA ? 1 : 0) +
      (PageVars.hasTokens(n.title) ? "|" + varsSig : "");
  }
  // Makes parent's children exactly want, in order, moving only what has to move (unchanged rows are never touched).
  function syncList(parent, want) {
    const keep = new Set(want);
    for (let c = parent.firstChild; c;) { const next = c.nextSibling; if (!keep.has(c)) c.remove(); c = next; }
    let cur = parent.firstChild;
    for (const w of want) {
      if (cur === w) { cur = cur.nextSibling; continue; }
      parent.insertBefore(w, cur);
    }
    while (cur) { const next = cur.nextSibling; cur.remove(); cur = next; }
  }
  // A task's sub-tasks (and the new-task box among them) as list items.
  // free: under a task opened with ▸ during a search (shown in full, not filtered).
  function itemsOf(list, underNA = false, free = false) {
    const out = [];
    for (const n of list) {
      if (filt && !free && !filt.show.has(n.id)) continue;
      out.push(nodeEl(n, underNA, free));
      if (composer && composer.mode === "after" && composer.anchorId === n.id) out.push(composerEl());
    }
    return out;
  }

  function nodeEl(n, underNA = false, free = false) {
    const open = kidsOpen(n, free);
    // ▸/▾ as shown (a search can show sub-tasks of a folded task); the same as before when not searching, so
    // starting or ending a search doesn't rebuild rows. The highlight is put in the kept row below, not rebuilt.
    const sig = rowSig(n, underNA) + "|" + (free ? "f" : "") + (open ? "o" : "c");
    let e = rowCache.get(n.id);
    if (!e || e.sig !== sig) {
      const li = e ? e.li : el("li");
      li.className = "node" + (n.done ? " done" : "") + (n.cancelled ? " na" : "") + (n.note ? " note" : "") + (underNA ? " under-na" : "");
      const row = rowEl(n, free, open);
      if (e) li.replaceChild(row, e.row); else li.append(row);
      e = { sig, li, row, ul: e ? e.ul : null, mark: "" };
      rowCache.set(n.id, e);
    }
    const mark = filt && settings.searchMark && filt.hit.has(n.id) ? searchSig : "";
    if (e.mark !== mark) {                       // highlight what matched (or take it off) in the kept row's title
      const t = e.row.querySelector(":scope > .title");
      if (t && !t.isContentEditable) { titleInto(t, n.title); if (mark) markInto(t); }
      e.mark = mark;
    }
    e.gen = drawGen;
    const showKids = n.children.length && open;
    const composeHere = composer && composer.mode === "child" && composer.anchorId === n.id;
    if (showKids || composeHere) {
      if (!e.ul) { e.ul = el("ul", "kids"); e.li.append(e.ul); }
      const want = showKids ? itemsOf(n.children, underNA || n.cancelled, free || (!!filt && searchOpen.has(n.id))) : [];
      if (composeHere) want.push(composerEl());
      syncList(e.ul, want);
    } else if (e.ul) { e.ul.remove(); e.ul = null; }
    return e.li;
  }

  // One task's row (not its sub-tasks). Its buttons look the task up again when used, so a kept row acts on the newest copy.
  function rowEl(n, free = false, open = !n.collapsed) {
    const row = el("div", "row");
    row.dataset.id = n.id;
    if (free) row.dataset.free = "1";
    row.tabIndex = 0;
    paintPriority(row, n);

    const handle = el("span", "handle", "⋮⋮");
    handle.title = "Drag to move. Drop on the middle of a task to put it inside.";
    handle.draggable = true;
    handle.ondragstart = e => startDrag(e, live(n), row);
    handle.ondragend = endDrag;

    const kids = n.children.length;
    const tog = el("button", "tog", kids ? (open ? "▾" : "▸") : "");
    tog.tabIndex = -1;
    if (kids) { tog.title = open ? "Hide sub-tasks" : "Show sub-tasks"; tog.onclick = () => toggleKids(live(n), free); }
    else tog.disabled = true;

    const title = titleInto(el("span", "title"), n.title);
    title.ondblclick = () => startEdit(live(n), title);

    const parts = [handle, tog, stateControl(n), title, ...tags(n), ...timerChip(n)];
    const lk = TaskStore.linkOf(n);
    if (lk) {
      const link = el("button", "link", "🔗");
      link.tabIndex = -1; link.title = linkWords(lk) + "\nClick to open it. Right-click the task → Edit page address… to change it.";
      link.onclick = () => openLink(lk);
      parts.push(link);
    }
    const c = TaskStore.childCount(n);
    const need = c.total - c.na;
    const count = el("span", "count" + (c.total && c.done === need ? " finished" : ""), c.total ? `${c.done}/${need}` + (c.na ? ` · ${c.na} N/A` : "") : "");
    if (c.total) count.title = `${c.done} of ${need} sub-tasks done` + (c.na ? `, ${c.na} N/A (not counted)` : "");

    // The row's buttons sit in one small bar that floats over the right end of the row and shows only
    // on hover or when the row is selected, so it never takes width from the text. Everything that used
    // to be its own button (focus, N/A, add sub-task) is in the ⋯ menu, the same menu as a right-click.
    const tim = el("button", "act tim", "⏱");
    tim.tabIndex = -1; tim.title = "Timer: start one, plan one, or stop it";
    tim.onclick = () => { const r = tim.getBoundingClientRect(); showTimerMenu(r.left, r.bottom + 2, live(n)); };
    if (n.note) tim.hidden = true;
    const copy = el("button", "act copy", "⧉");
    copy.tabIndex = -1; copy.title = "Copy this and everything under it (Ctrl+C)";
    copy.onclick = () => copyItem(live(n));
    const del = el("button", "act del", "×");
    del.tabIndex = -1; del.title = "Remove task (Delete)";
    del.onclick = () => remove(n.id);
    const more = el("button", "act more", "⋯");
    more.tabIndex = -1; more.title = "More: focus, add sub-task, N/A, priority, move… (same as right-click)";
    more.onclick = () => { row.focus(); const r = more.getBoundingClientRect(); showMenu(r.right - 210, r.bottom + 2, live(n)); };
    const acts = el("span", "acts");
    acts.append(tim, copy, del);
    const slot = el("span", "moreslot");               // a small fixed slot at the row's end, always there
    slot.append(more);

    row.append(...parts, count, slot, acts);
    row.onmouseenter = () => placeActs(row);
    row.addEventListener("focusin", () => placeActs(row));
    row.onfocus = () => { focusId = n.id; };
    row.onkeydown = e => rowKey(e, live(n));
    row.oncontextmenu = e => { e.preventDefault(); row.focus(); showMenu(e.clientX, e.clientY, live(n)); };
    row.ondragover = e => dragOver(e, live(n), row);
    row.ondragleave = () => row.classList.remove("drop-before", "drop-after", "drop-inside");
    row.ondrop = e => drop(e, live(n), row);
    return row;
  }

  // The floating hover buttons (⏱ ⧉ ×) take no room, so hovering never changes a row's size or
  // moves text. They show only in a free gap of the row where they cover nothing (acts-place.js);
  // with no free gap they stay hidden and the ⋯ button (fixed slot, same actions in its menu) remains.
  // Placed each time they show, and again when the row or the panel changes.
  function placeActs(row) {
    const acts = row.querySelector(":scope > .acts");
    if (!acts || !acts.offsetWidth) return;            // not showing (e.g. while renaming)
    const rr = row.getBoundingClientRect();
    const rel = r => ({ left: r.left - rr.left, top: r.top - rr.top, right: r.right - rr.left, bottom: r.bottom - rr.top });
    const boxes = [];
    let minX = 2;
    for (const c of row.children) {
      if (c === acts || c.hidden) continue;
      if (c.classList.contains("title")) minX = c.getBoundingClientRect().left - rr.left;
      if (c.classList.contains("title")) {             // each line of text, not the whole stretched box
        const range = document.createRange();
        range.selectNodeContents(c);
        for (const r of range.getClientRects()) if (r.width && r.height) boxes.push(rel(r));
      } else {
        const r = c.getBoundingClientRect();
        if (r.width && r.height) boxes.push(rel(r));
      }
    }
    const p = ActsPlace.place({ width: rr.width, height: rr.height }, { w: acts.offsetWidth, h: acts.offsetHeight }, boxes, minX);
    acts.classList.toggle("placed", !!p);
    if (p) { acts.style.left = p.left + "px"; acts.style.top = p.top + "px"; }
  }
  // Rows whose buttons show right now (under the mouse, or selected).
  const placeShown = () => document.querySelectorAll("#lists .row:hover, #lists .row:focus-within").forEach(placeActs);


  function drawTabs() {
    const items = TaskTimers.list(doc), hot = items.filter(i => i.state !== "running").length;
    $("tabNext").textContent = "Up next" + (items.length ? ` (${items.length})` : "");
    $("tabNext").classList.toggle("hot", hot > 0);
    $("tabNext").title = hot ? `${hot} timer${hot > 1 ? "s" : ""} need attention` : "Every running timer, soonest first";
    $("tabNext").classList.toggle("on", mode === "next");
    $("tabAll").classList.toggle("on", mode === "all");
    if (inTab) return;
    $("tabPage").classList.toggle("on", mode === "page");
    $("tabPage").classList.toggle("linked", !!pageNodeId);
    $("tabPage").title = pageNodeId ? "Tasks for this page: " + page.title : "This page isn't connected to a task";
  }

  // The path back up and the focused task's own line.
  function drawFocus(z) {
    const crumbs = $("crumbs"), head = $("focusHead");
    if (!z) { crumbs.hidden = head.hidden = true; return; }
    const path = TaskStore.pathTo(doc, z.id);
    crumbs.replaceChildren();
    const crumb = (label, fn, tip) => {
      const a = el("button", "crumb", label);
      a.onclick = fn; if (tip) a.title = tip;
      crumbs.append(a, el("span", "sep", "›"));
    };
    crumb(mode === "page" ? "All tasks" : "All", () => { mode = "all"; zoomTo(""); }, "Show all tasks");
    path.slice(0, -1).forEach(p => crumb(p.title, () => zoomTo(p.id)));
    crumbs.lastChild.remove();
    crumbs.hidden = false;

    head.replaceChildren();
    const back = el("button", "back", "←");
    back.title = "Up one level (Alt+←)"; back.onclick = zoomOut;
    const t = titleInto(el("h2", z.done ? "done" : z.cancelled ? "na" : ""), z.title);
    t.title = "Double-click to rename. Right-click for more.";
    t.ondblclick = () => startEdit(z, t);
    head.append(back, stateControl(z), t, ...tags(z));
    const lk = TaskStore.linkOf(z);
    if (lk) {
      const link = el("button", "link", "🔗");
      link.title = linkWords(lk) + "\nClick to open it. Right-click → Edit page address… to change it."; link.onclick = () => openLink(lk);
      head.append(link);
    }
    head.oncontextmenu = e => { e.preventDefault(); showMenu(e.clientX, e.clientY, z, true); };
    head.hidden = false;
  }

  // Closed tasks are shown a page at a time (Settings: how many), newest first; "Show more" adds the next page.
  let closedLimit = 0;
  const closedPage = () => Math.max(1, parseInt(settings.closedShown, 10) || TaskTimers.DEFAULT_SETTINGS.closedShown);
  // Opening: the first tasks are drawn at once, the rest a few at a time in the next frames (with thousands of open
  // tasks, drawing them all before showing anything left the panel white for a second).
  // tasks: top-level tasks in the first frame; grow: each next frame draws this many times more;
  // snapTasks / snapSaveMs: the first screen kept for the next opening (see first-paint.js), and how soon after a change
  const FIRST_PAINT = { tasks: 40, grow: 4, snapKey: globalThis.TASKS_SNAP_KEY || "tasksFirstPaint", snapTasks: 30, snapSaveMs: 1000 };
  let openLimit = FIRST_PAINT.tasks;
  function growOpen() {
    requestAnimationFrame(() => setTimeout(() => {
      openLimit = openLimit * FIRST_PAINT.grow;
      if (!editingId) redraw(); else growOpen();
    }, 0));
  }
  // Keeps the first screen of All (as drawn) in this browser's local copy, so the next opening shows it at once.
  let snapTimer = 0, snapLast = "";
  function saveSnap() {
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => {
      const html = [...$("open").children].slice(0, FIRST_PAINT.snapTasks).map(e => e.outerHTML).join("");
      if (html === snapLast) return;
      snapLast = html;
      try { localStorage.setItem(FIRST_PAINT.snapKey, JSON.stringify({ v: 1, html })); } catch { /* full or off: next opening just waits */ }
    }, FIRST_PAINT.snapSaveMs);
  }
  // Drawn over a web page (auto-hide panel, pop-up): tell the page once tasks are on screen (the saved first screen
  // or the real list), so it shows this frame only then and never an empty white box (edge-content.js, modal-content.js).
  let paintedSent = false;
  function tellPainted() {
    if (paintedSent || !onPage) return;
    paintedSent = true;
    requestAnimationFrame(() => setTimeout(() => { try { parent.postMessage({ type: TasksModal.MSG.PAINTED }, "*"); } catch { /* page gone */ } }, 0));
  }
  if ($("open").classList.contains("snap")) tellPainted();
  // A view nobody can see (a tab in the background, a hidden pop-up) redraws only once it is seen again.
  let hiddenDoc = null;
  const unseen = () => document.visibilityState === "hidden";
  document.addEventListener("visibilitychange", () => { if (!unseen() && hiddenDoc) { const d = hiddenDoc; hiddenDoc = null; render(d); } });
  // Seen again: a notice of a change may have been missed (a view asleep, a background that stopped mid-save), so
  // check the saved tasks (a quick look at their number of changes; they are read again only if it moved on).
  document.addEventListener("visibilitychange", async () => {
    if (unseen() || await TaskStore.mode() !== "indexeddb") return;
    const d = await TaskStore.load().catch(() => null);
    if (d && d !== doc && !saving && !hiddenDoc) render(d);
  });

  function render(d) {
    for (const [id, p] of foldsPending) { const f = TaskStore.find(d, id); if (f) f.node.collapsed = p.want; }   // folds not saved yet
    if (editingId) { pendingDoc = d; return; }
    if (unseen() && d !== doc) { hiddenDoc = d; doc = d; indexDoc(); return; }
    hiddenDoc = null;
    doc = d;
    indexDoc();
    reconcile();
    if (composer && !TaskStore.find(doc, composer.anchorId)) composer = null;
    // keep what is typed in the new-task box and where the keyboard was
    const oldBox = document.querySelector(".composer textarea");
    const typed = oldBox ? oldBox.value : "";
    const mayFocus = !onPage || document.hasFocus();   // a change made elsewhere must not pull the keyboard here
    const boxFocused = mayFocus && oldBox && document.activeElement === oldBox;
    const rowFocused = mayFocus && !!(document.activeElement && document.activeElement.closest && document.activeElement.closest(".row"));

    drawTabs();
    if (!settings.searchOn && query) { $("search").value = ""; query = ""; parsedQ = null; searchSig = ""; }
    filt = null;
    const next = mode === "next";
    $("upnext").hidden = !next;
    $("lists").hidden = next;
    if (next) {
      ["crumbs", "focusHead", "pageEmpty", "add"].forEach(id => { $(id).hidden = true; });
      drawSearch(null, drawUpNext());
      tellPainted();
      return;
    }
    const z = zoomId() ? TaskStore.find(doc, zoomId()) : null;
    const node = z && z.node;
    const pageEmpty = mode === "page" && !node;
    drawFocus(node);
    $("pageEmpty").hidden = !pageEmpty;
    if (pageEmpty) {
      $("pageEmptyText").textContent = pageIsWeb()
        ? `"${page.title || page.url}" isn't connected to a task yet.`
        : "Tasks can only be connected to web pages. Open one in this window.";
      $("newPageTask").hidden = !pageIsWeb();
    }
    $("add").hidden = pageEmpty && !pageIsWeb();
    $("newTitle").placeholder = node ? `Add a sub-task to "${node.title}"` : pageEmpty ? "Or type a name for this page's task and press Enter" : "Add a task and press Enter";

    const ulOpen = $("open"), ulDone = $("done");
    // what every row depends on besides its task: when it changes, every row is drawn again
    const epoch = JSON.stringify(settings);
    if (epoch !== cacheEpoch) { cacheEpoch = epoch; rowCache.clear(); }
    if (parsedQ && !pageEmpty) filt = TaskSearch.filter(node ? node.children : doc.tasks, parsedQ, searchText, searchWith());
    drawSearch(node, filt ? filt.count : 0);
    // values count as current only for a while after they were confirmed, and times like "seen 5 min ago" move on
    const confirmLive = !!vconfirm.at && Date.now() - vconfirm.at <= PageVars.normRead(pvars.read).liveForSec * 1000;
    varsSig = JSON.stringify([pvars, vconfirm, confirmLive, Math.floor(Date.now() / 60000)]);
    drawGen++;
    let wantOpen = [], wantDone = [];
    if (node) {
      // focused: its sub-tasks in their own order, done ones in place
      const underNA = TaskStore.pathTo(doc, node.id).some(p => p.cancelled);
      wantOpen = itemsOf(node.children, underNA);
      if (filt && !filt.count) wantOpen.push(noMatch(node));
      else if (!node.children.length && !composer) wantOpen.push(el("li", "empty", "No sub-tasks yet."));
      $("doneHead").hidden = ulDone.hidden = true;
    } else if (pageEmpty) {
      $("doneHead").hidden = ulDone.hidden = true;
    } else {
      const all = TaskStore.split(doc);
      const open = filt ? all.open.filter(n => filt.show.has(n.id)) : all.open;
      const done = filt ? all.done.filter(n => filt.show.has(n.id)) : all.done;
      const partial = openLimit < open.length;
      wantOpen = itemsOf(partial ? open.slice(0, openLimit) : open);
      if (partial) growOpen(); else openLimit = Infinity;
      if (filt && !filt.count) wantOpen.push(noMatch(null));
      else if (filt && !open.length) wantOpen.push(el("li", "empty", "No open task matches. The closed ones below do."));
      else if (!open.length) wantOpen.push(el("li", "empty", done.length ? "All done." : "No tasks yet."));
      $("doneHead").hidden = !done.length;
      $("doneHead").textContent = `${showDone ? "▾" : "▸"} Closed - done or N/A (${done.length}${filt ? " with matches" : ""})`;
      ulDone.hidden = !showDone;
      if (showDone && !partial) {                // a hidden list isn't drawn at all (nor before the open ones are all there)
        closedLimit = Math.max(closedLimit, closedPage());
        wantDone = itemsOf(done.slice(0, closedLimit));
        const left = done.length - closedLimit;
        if (left > 0) {
          const more = el("li", "showmore");
          const b = el("button", "", `Show ${Math.min(left, closedPage())} more (${left} not shown)`);
          b.title = "Closed tasks are shown a page at a time so the list stays quick. Change how many in ⚙ Settings.";
          b.onclick = () => { closedLimit += closedPage(); redraw(); };
          more.append(b);
          wantDone.push(more);
        }
      }
    }
    syncList(ulOpen, wantOpen);
    syncList(ulDone, wantDone);
    ulOpen.classList.remove("snap");
    tellPainted();
    if (mode === "all" && !node && openLimit === Infinity && !editingId && !filt) saveSnap();
    drawArchLine(!node && !pageEmpty && (showDone || !TaskStore.split(doc).done.length));
    for (const [id, e] of rowCache) if (e.gen !== drawGen) rowCache.delete(id);

    const box = document.querySelector(".composer textarea");
    if (box) { box.value = typed; autoGrow(box); if (boxFocused || composer.focus) { box.focus(); composer.focus = false; } }
    else if (rowFocused && focusId) focusSelected();
    requestAnimationFrame(placeShown);
  }
  const redraw = () => render(doc);

  // ---------------- new-task box (inline, below a task or inside it) ----------------
  function composerEl() {
    const li = el("li", "composer");
    const input = el("textarea");
    input.rows = 1; input.autocomplete = "off";
    input.placeholder = composer.mode === "child" ? "New sub-task…" : "New task…";
    input.title = "Enter: add (and start the next one) · Shift+Enter: new line · Tab at the start: make it a sub-task · Tab after text: type a tab · Shift+Tab: move it out · Esc: close";
    input.oninput = () => autoGrow(input);
    input.onkeydown = composerKey;
    input.onblur = () => setTimeout(() => {
      // clicked elsewhere with nothing typed: close it
      const box = document.querySelector(".composer textarea");
      if (box && document.activeElement !== box && !box.value.trim()) { composer = null; redraw(); }
    }, 0);
    const ok = el("button", "", "Add");
    ok.onmousedown = e => e.preventDefault();
    ok.onclick = () => commitComposer(input.value);
    li.append(input, ok);
    return li;
  }

  function openComposer(mode, anchorId) {
    composer = { mode, anchorId, focus: true };
    if (mode === "child") {
      const f = TaskStore.find(doc, anchorId);
      if (f && f.node.collapsed) { save(d => TaskStore.setCollapsed(d, anchorId, false)); return; }
    }
    redraw();
  }

  function closeComposer() {
    const back = composer && composer.anchorId;
    composer = null;
    redraw();
    const r = back && rowOf(back);
    if (r) r.focus();
  }

  async function commitComposer(text) {
    if (!composer) return;
    if (!text.trim()) { closeComposer(); return; }
    const { mode, anchorId } = composer;
    const id = TaskStore.newNode("x").id;
    const box = document.querySelector(".composer textarea");
    if (box) box.value = "";
    composer = { mode: "after", anchorId: id, focus: true };   // the next one goes right below the new task
    const added = await saveNow(d => mode === "child" ? TaskStore.addChild(d, anchorId, text, undefined, id) : TaskStore.addAfter(d, anchorId, text, undefined, id));
    if (!added) { composer = null; redraw(); }
  }

  function composerKey(e) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commitComposer(e.target.value); }
    else if (e.key === "Escape") { e.preventDefault(); closeComposer(); }
    else if (plainTab(e) && e.target.selectionStart > 0) { e.preventDefault(); typeTab(); }   // after text: a real tab
    else if (e.key === "Tab") {
      e.preventDefault();
      const { mode, anchorId } = composer;
      if (!e.shiftKey && mode === "after") composer = { mode: "child", anchorId, focus: true };
      else if (e.shiftKey && mode === "child") composer = { mode: "after", anchorId, focus: true };
      else if (e.shiftKey && mode === "after") {
        const p = TaskStore.parentOf(doc, anchorId);
        if (!p || p.id === zoomId()) return;       // can't leave the focused task
        composer = { mode: "after", anchorId: p.id, focus: true };
      } else return;
      if (composer.mode === "child") { openComposer("child", anchorId); return; }
      redraw();
    }
  }

  // ---------------- actions ----------------
  // The box at the top: adds to the focused task, or a new page task, or a new top-level task.
  async function addTop() {
    const input = $("newTitle"), title = input.value;
    if (!title.trim()) return;
    input.value = "";
    autoGrow(input);
    const z = zoomId();
    const id = TaskStore.newNode("x").id;           // made here, so the task shown at once and the saved one are the same
    if (z && TaskStore.find(doc, z)) await saveNow(d => TaskStore.addChild(d, z, title, undefined, id));
    else if (mode === "page" && pageIsWeb()) await saveNow(d => TaskStore.addPageTask(d, page.url, title, new Date(), id, settings.linkMatch));
    else await saveNow(d => TaskStore.addTask(d, title, undefined, id));
    input.focus();
  }

  const newPageTask = () => save(d => TaskStore.addPageTask(d, page.url, page.title, new Date(), undefined, settings.linkMatch));
  const connect = (n, url, label, match = settings.linkMatch) => act(n, d => TaskStore.setPageLink(d, n.id, url, label, match, linkOpts()));

  // ---- page address editor: change the address a task is connected to, and how it matches ----
  // Exact = that page; Under = that address and every page below it (on / boundaries); Pattern = * for any text.
  let linkFor = "", linkTabs = [];
  const LINK_HELP = {
    exact: "Only this page. An extra ?query on the page still counts, a different one doesn't.",
    under: "This address and every page under it. abc.com/aaa matches abc.com/aaa/bbb, but not abc.com/aaaz.",
    pattern: "* stands for any text, like abc.com/aaa/* or *.abc.com/report/*/view. Leave out https:// to match http and https too."
  };
  const draftLink = () => {
    const m = $("linkMatch").value, t = $("linkUrl").value.trim();
    return t ? TaskStore.makeLink(m === "pattern" ? t : TaskStore.withScheme(t), "", m, !linkOpts().ignoreHash) : null;
  };
  async function openLinkEditor(n) {
    linkFor = n.id;
    const lk = TaskStore.linkOf(n);
    const start = lk ? TaskStore.openUrlOf(lk) : pageIsWeb() ? page.url : "";
    $("linkFor").textContent = `For "${short(n.title.split("\n")[0])}"`;
    $("linkUrl").value = lk ? (TaskStore.matchOf(lk) === "pattern" ? lk.id : lk.id + (lk.hash || "")) : TaskStore.cleanUrl(start) || start;
    $("linkMatch").value = lk ? TaskStore.matchOf(lk) : settings.linkMatch;
    $("linkOff").hidden = !lk;
    $("linkUseTab").hidden = !pageIsWeb();
    linkTabs = await chrome.tabs.query({}).then(t => t || []).catch(() => []);
    drawLinkEditor();
    $("linkDialog").showModal();
    $("linkUrl").focus();
  }
  // Pieces of the address to cut it back to with one click: site, then each /part.
  function drawLinkCuts() {
    const box = $("linkCuts");
    box.replaceChildren();
    const m = $("linkMatch").value, raw = $("linkUrl").value.trim();
    let u;
    try { u = new URL(TaskStore.withScheme(raw.replace(/\*.*$/, ""))); } catch { return; }
    if (!/^https?:$/.test(u.protocol)) return;
    const segs = u.pathname.split("/").filter(Boolean);
    if (!segs.length) return;
    box.append(el("span", "lc-k", "Shorten to:"));
    [u.host, ...segs].forEach((seg, i) => {
      const b = el("button", "lc", i ? "/" + seg : seg);
      const path = segs.slice(0, i).map(x => "/" + x).join("");
      b.title = "Keep the address up to here, and match every page under it";
      b.onclick = () => {
        if (m === "pattern") $("linkUrl").value = u.host + path + "/*";
        else { $("linkUrl").value = u.origin + path; $("linkMatch").value = "under"; }
        drawLinkEditor();
        $("linkUrl").focus();
      };
      box.append(b);
    });
  }
  // The live check: does this tab (and which open tabs) count, and which task this tab would show.
  function drawLinkEditor() {
    const m = $("linkMatch").value;
    $("linkHelp").textContent = LINK_HELP[m];
    const o = linkOpts();
    $("linkRules").textContent = `${o.ignoreQuery ? "The ?query part is ignored" : "?query parts are compared"}; ${o.ignoreHash ? "the #part is ignored" : "the #part is compared"} (change this in ⚙ Settings).`;
    drawLinkCuts();
    const box = $("linkPreview");
    box.replaceChildren();
    const link = draftLink();
    $("linkSave").disabled = !link;
    if (!link) {
      box.className = "lp bad";
      box.append(m === "pattern" ? "That pattern can't be used. Start with the site, like abc.com/aaa/*." : "That isn't a web address, like https://abc.com/aaa.");
      return;
    }
    const line = (ok, text) => { const d = el("div", "lp-line " + (ok ? "yes" : "no"), (ok ? "✓ " : "✗ ") + text); box.append(d); return d; };
    box.className = "lp";
    if (pageIsWeb()) {
      const hit = TaskStore.linkMatches(link, page.url, o);
      const d = line(hit, hit ? "This tab matches" : "This tab doesn't match");
      d.append(el("div", "lp-url", page.url));
      if (hit) {
        const trial = structuredClone(doc);
        TaskStore.setPageLink(trial, linkFor, link.id + (link.hash || ""), "", link.match || "exact", Object.assign({ keepHash: true }, o));
        const wins = TaskStore.findByUrl(trial, page.url, o);
        if (wins && wins.id !== linkFor) d.append(el("div", "lp-note", `But this tab shows "${short(wins.title.split("\n")[0])}" first, because its address is closer to the page.`));
      }
    } else box.append(el("div", "lp-line", "Open a web page in this window to see if it matches."));
    const others = linkTabs.filter(t => t.url && t.url !== page.url && TaskStore.linkMatches(link, t.url, o));
    const web = linkTabs.filter(t => TaskStore.cleanUrl(t.url || "") && t.url !== page.url).length;
    if (web) {
      const d = el("div", "lp-line", others.length ? `Also matches ${others.length} other open tab${others.length > 1 ? "s" : ""}:` : "No other open tab matches.");
      box.append(d);
      others.slice(0, 3).forEach(t => box.append(el("div", "lp-url", t.title ? `${t.title} (${t.url})` : t.url)));
      if (others.length > 3) box.append(el("div", "lp-url", `and ${others.length - 3} more`));
    }
    let taken = null;
    const walk = l => l.forEach(x => { if (!taken && x.id !== linkFor && TaskStore.linkOf(x) && TaskStore.sameLink(x.link, link, o)) taken = x; walk(x.children); });
    walk(doc.tasks);
    if (taken) box.append(el("div", "lp-note", `"${short(taken.title.split("\n")[0])}" has this same address now; saving moves it here.`));
  }
  function linkModeChanged() {
    const m = $("linkMatch").value, t = $("linkUrl").value.trim();
    if (m === "pattern" && t && !t.includes("*")) $("linkUrl").value = t.replace(/^https?:\/\//i, "").replace(/\/+$/, "") + "/*";
    else if (m !== "pattern" && /\/\*$/.test(t)) $("linkUrl").value = t.replace(/\/\*$/, "");
    drawLinkEditor();
  }
  async function saveLinkEditor() {
    const link = draftLink();
    if (!link) return;
    const f = TaskStore.find(doc, linkFor);
    $("linkDialog").close();
    if (!f) return;
    const label = (f.node.link && f.node.link.label) || (pageIsWeb() && TaskStore.linkMatches(link, page.url, linkOpts()) ? page.title : "");
    await act(f.node, d => TaskStore.setPageLink(d, linkFor, link.id + (link.hash || ""), label, link.match || "exact", Object.assign({ keepHash: true }, linkOpts())));
  }

  // Folding shows at once: the view changes first and is saved after (saving a big list takes a moment), one fold after
  // another so quick presses can't overwrite each other. A list that arrives before a fold is saved keeps that fold.
  function toggleCollapsed(n) {
    const f = TaskStore.find(doc, n.id);
    if (!f) return Promise.resolve();
    const want = !f.node.collapsed;
    f.node.collapsed = want;
    const mine = { want };                       // this press (a later press on the same task replaces it)
    foldsPending.set(n.id, mine);
    redraw();
    foldChain = foldChain.then(() => save(d => TaskStore.setCollapsed(d, n.id, want))).catch(() => {})
      .then(() => { if (foldsPending.get(n.id) === mine) foldsPending.delete(n.id); });
    return foldChain;
  }
  const act = (n, fn) => { focusId = n.id; return saveNow(fn).then(r => { tellParents(r); tellRepeats(r); handleAsk(r); return r; }); };

  // Says a recurring task's round is done and its timer started again; Undo puts it back as it was.
  function tellRepeats(r) {
    if (!r || !r.repeated || !r.repeated.length) return;
    const reps = r.repeated, first = TaskStore.find(doc, reps[0].id);
    const when = first && first.node.timer && first.node.timer.state === "running" ? `next reminder in ${TaskTimers.durLabel(first.node.timer.seconds)}` : "its timer starts again";
    toast(`↻ "${short(reps[0].title.split("\n")[0])}" done for this round, ${when}`, () => save(d => { reps.slice().reverse().forEach(x => TaskTimers.undoRound(d, x)); return true; }));
  }

  // Makes a task recurring: asks how often, starts its timer now if none is running.
  async function makeRepeat(n) {
    const a = TaskTimers.normAuto(n.autoTimer);
    const guess = a && !a.ask ? a.seconds : n.timer && n.timer.seconds > 0 ? n.timer.seconds : 900;
    let msg = `Repeat "${short(n.title)}" every how long?\nTicking it then starts this timer again (the task stays open). Like 15, 30s, 1h:`;
    for (;;) {
      const text = prompt(msg, TaskTimers.durLabel(guess));
      if (text === null) return;
      const secs = TaskTimers.parseDuration(text, false);
      if (secs > 0) {
        await act(n, d => TaskTimers.setRepeat(d, n.id, secs));
        toast(`↻ "${short(n.title)}" repeats every ${TaskTimers.durLabel(secs)}: tick it to start the timer again`);
        return;
      }
      msg = `Couldn't read "${text}". Try again - like 15, 30s, 5m or 1h:`;
    }
  }
  const doneForGood = n => act(n, d => TaskTimers.setDone(d, n.id, true, new Date(), settings.foldDone, settings.parentDone, true));

  // Says which parents were marked done because their last sub-task was; Undo opens just the parents again.
  const parentNames = ps => `"${short(ps[0].title.split("\n")[0])}"` + (ps.length > 1 ? ` and ${ps.length - 1} above it` : "");
  function tellParents(r) {
    if (!r || !r.parents || !r.parents.length) return;
    toast(`${parentNames(r.parents)} marked done too: all sub-tasks are finished`, () => save(d => TaskTimers.undoParents(d, r.parents)));
  }

  function startEdit(n, t) {
    if (!t) return;
    editingId = n.id;
    t.textContent = n.title;                           // the text as written: {{name}}, not the values
    t.contentEditable = "plaintext-only";              // Shift+Enter = new line, Enter = save
    t.focus();
    document.getSelection().selectAllChildren(t);
    let cancelled = false;
    const finish = async () => {
      t.contentEditable = "false";
      t.onblur = t.onkeydown = null;
      const text = t.textContent;
      editingId = "";
      focusId = n.id;
      if (!cancelled && text.trim() && TaskStore.cleanTitle(text) !== n.title) await saveNow(d => TaskStore.setTitle(d, n.id, text));
      else titleInto(t, n.title);
      if (pendingDoc) { const d = pendingDoc; pendingDoc = null; render(d); }
      focusSelected();
    };
    t.onblur = () => { editDone = finish(); };
    t.onkeydown = e => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); t.blur(); }
      if (e.key === "Escape") { cancelled = true; t.blur(); }
      if (plainTab(e)) { e.preventDefault(); typeTab(); }   // a real tab in the text, not leaving the box
    };
  }
  const renameRow = n => startEdit(n, rowOf(n.id) && rowOf(n.id).querySelector(".title"));

  // Some sites block the clipboard for anything drawn on their pages (the auto-hide panel); this still works there.
  function copyOldWay(text) {
    const ta = el("textarea");
    ta.value = text; ta.style.cssText = "position:fixed;opacity:0";
    document.body.append(ta); ta.select();
    const ok = document.execCommand("copy");
    ta.remove(); focusSelected();
    return ok;
  }

  // Copies a task and everything under it as plain text (see TaskStore.outlineText).
  // Copies with each {{name}} filled in from the page. The page you're on is read again first, and only values that this
  // new read confirmed are filled in (a value that isn't confirmed stays as {{name}}, unless Settings say to use the last one seen).
  async function copyItem(n) {
    const f = TaskStore.find(doc, n.id);
    if (!f) return;
    let text = TaskStore.outlineText(f.node, settings.copyMarks);
    let filled = null, fresh = vstore();
    if (PageVars.hasTokens(text)) {
      if (PageVars.hasVars(text)) {
        const asked = Date.now();
        await readVars(pvars.read.copyWaitMs);
        pvars = await PageVars.load();
        const c = await PageVars.loadConfirm();
        vconfirm = c;
        fresh = Object.assign({}, pvars, { confirm: c.at >= asked ? c : { at: 0, ids: {} } });   // only a read made after the click counts
      }
      filled = PageVars.fill(text, fresh);
      text = filled.text;
    }
    try {
      await navigator.clipboard.writeText(text).catch(err => { if (!copyOldWay(text)) throw err; });
      const lines = text.split("\n").length;
      const list = a => a.map(x => `{{${x}}}`).join(", ");
      toast(`Copied "${short(PageVars.fill(f.node.title, fresh).text.split("\n")[0])}"` + (lines > 1 ? ` (${lines} lines)` : "") +
        (filled && filled.unconfirmed.length ? `. ${list(filled.unconfirmed)} couldn't be confirmed on the page you're on, so I left ${filled.unconfirmed.length > 1 ? "them" : "it"} as written` : "") +
        (filled && filled.missing.length ? `. No value for ${list(filled.missing)}, left as it is` : "") +
        (filled && filled.old.length ? `. Used the last value seen for ${list(filled.old)} (its page isn't open)` : ""));
    } catch (err) {
      toast("Couldn't copy: " + err.message);
    }
  }

  // A short message at the bottom, with an Undo button when undo is given.
  function toast(text, undo) {
    const bar = $("undo"), btn = bar.querySelector("button");
    bar.querySelector("span").textContent = text;
    btn.hidden = !undo;
    btn.onclick = () => { bar.hidden = true; clearTimeout(undoTimer); if (undo) undo(); };
    bar.hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { bar.hidden = true; }, UNDO_MS);
  }

  async function remove(id) {
    // keep the keyboard on a neighbour
    const rows = visibleRows(), i = rows.findIndex(r => r.dataset.id === id);
    const next = rows[i + 1] && !TaskStore.isInside(doc, id, rows[i + 1].dataset.id) ? rows[i + 1] : rows[i - 1];
    focusId = next ? next.dataset.id : "";
    const removed = await saveNow(d => TaskStore.removeTask(d, id));
    if (!removed) return;
    const under = TaskStore.countUnder(removed.node);
    toast(`Removed "${removed.node.title}"` + (under ? ` and ${under} sub-task${under > 1 ? "s" : ""}` : ""), () => {
      focusId = removed.node.id;
      save(d => TaskStore.restore(d, removed));
    });
  }

  // ---------------- templates ----------------
  let tpls = { templates: [] };

  // Adds a template's checklist: inside parentId if given, else where the view is
  // (inside the focused task / as this page's task / at the top).
  // ---------------- timers ----------------
  // The countdown / waiting / planned chip after a task's title.
  function timerChip(n) {
    if (n.note) return [];
    const t = n.timer;
    if (t && t.state === "running" && !TaskStore.isClosed(n)) {
      const b = el("button", "tchip");
      b.tabIndex = -1; b.dataset.due = t.dueAt;
      b.title = `Timer: due at ${new Date(t.dueAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Click for timer options`;
      b.onclick = () => { const r = b.getBoundingClientRect(); showTimerMenu(r.left, r.bottom + 2, live(n)); };
      return [b];
    }
    if (t && t.state === "ask" && !TaskStore.isClosed(n)) {
      const b = el("button", "tchip ask", "⏲ how long?");
      b.tabIndex = -1; b.title = (t.question ? t.question + " - " : "") + "click to set the timer";
      b.onclick = () => askDuration(n.id);
      return [b];
    }
    if (n.autoTimer && !TaskStore.isClosed(n)) {
      const a = TaskTimers.normAuto(n.autoTimer);
      if (!a) return [];
      const b = el("button", "tchip plan", "⏲ " + (a.ask ? "ask" : TaskTimers.durLabel(a.seconds)));
      b.tabIndex = -1; b.title = "Planned timer: " + TaskTimers.planLabel(a) + ". Click to change it";
      b.onclick = () => openPlan(live(n));
      return [b];
    }
    return [];
  }

  // Updates every countdown each second; Up next redraws when one becomes overdue.
  function tickClocks() {
    let flipped = false;
    document.querySelectorAll("[data-due]").forEach(e => {
      const secs = Math.round((new Date(e.dataset.due) - Date.now()) / 1000);
      const over = secs <= 0;
      e.textContent = over ? "⏰ " + (-secs >= 60 ? TaskTimers.durLabel(-secs) + " over" : "due") : "⏱ " + TaskTimers.clock(secs);
      if (e.classList.contains("overdue") !== over) { e.classList.toggle("overdue", over); flipped = true; }
    });
    if (flipped) drawTabs();
    if (flipped && mode === "next" && !editingId) redraw();
    placeShown();                                      // a countdown's width changes as it ticks
  }

  function handleAsk(r) {
    if (r && Array.isArray(r.ask)) r.ask.forEach(id => askDuration(id));
  }

  // Asks how long (or until what time) and starts the timer. Cancel leaves it waiting.
  async function askDuration(id, question) {
    const f = TaskStore.find(doc, id);
    if (!f) return;
    const q = question ?? (f.node.timer && f.node.timer.question) ?? "";
    let msg = `${q ? q + "\n\n" : ""}Timer for "${f.node.title}"\nHow long? Like 5 (minutes), 30s, 1h 30 - or a time like 3:30 pm:`;
    for (;;) {
      const text = prompt(msg, "");
      if (text === null) return;
      const secs = TaskTimers.parseDuration(text);
      if (secs > 0) {
        await act(f.node, d => TaskTimers.start(d, id, secs));
        toast(`Timer ${TaskTimers.durLabel(secs)} started for "${f.node.title}"`);
        return;
      }
      msg = `Couldn't read "${text}". Try again - like 5, 30s, 1h 30 or 3:30 pm:`;
    }
  }

  function startTimer(n, secs) {
    act(n, d => TaskTimers.start(d, n.id, secs));
    toast(`Timer ${TaskTimers.durLabel(secs)} started for "${n.title}"`);
  }

  function showTimerMenu(x, y, n) {
    const a = TaskTimers.normAuto(n.autoTimer), t = n.timer;
    const quick = TaskTimers.durationList(settings.quick);
    const items = [
      [`Timer for "${short(n.title)}":`, "", false, null],
      ...quick.map(secs => [(t ? "Restart: " : "Start: ") + TaskTimers.durLabel(secs), "", true, () => startTimer(n, secs)]),
      ["Other length or a time…", "", true, () => askDuration(n.id, "")],
      null,
      ...(a ? [[`Start its planned timer (${a.ask ? "asks how long" : TaskTimers.durLabel(a.seconds)})`, "", !TaskStore.isClosed(n), () => act(n, d => { if (d && TaskStore.find(d, n.id)) TaskStore.find(d, n.id).node.timer = null; return TaskTimers.startPlanned(d, n.id) === "ask" ? { ask: [n.id] } : null; })]] : []),
      [a ? "Change the planned timer…" : "Plan a timer (for templates)…", "", true, () => openPlan(n)],
      ...(TaskTimers.isRepeating(n) ? [
        [`Change how often it repeats (${TaskTimers.repeatLabel(n)})…`, "", true, () => makeRepeat(n)],
        ["Stop repeating (keep the task open)", "", true, () => { act(n, d => TaskTimers.stopRepeat(d, n.id)); toast(`"${short(n.title)}" no longer repeats`); }],
        ["Done for good (stop repeating)", "", true, () => doneForGood(n)]
      ] : TaskStore.isClosed(n) ? [] : [["↻ Repeat: ticking it restarts the timer…", "", true, () => makeRepeat(n)]]),
      ...(t ? [["Stop the timer", "", true, () => act(n, d => TaskTimers.stop(d, n.id, "stopped"))]] : [])
    ];
    openMenu(x, y, items);
  }

  // Up next: every timer, the ones that need you first.
  function drawUpNext() {
    const ul = $("nextList");
    ul.replaceChildren();
    const every = TaskTimers.list(doc);
    const items = parsedQ ? every.filter(it => TaskSearch.test(TaskSearch.lower(searchText(it.node)), parsedQ, settings.searchWords)) : every;
    if (!items.length) {
      ul.append(el("li", "empty", every.length ? `No timer's task matches "${query.trim()}".` : "No timers. Start one with a task's ⏱ button, or plan them in a template so they start by themselves."));
      return 0;
    }
    const snoozes = TaskTimers.snoozeList(settings);
    items.forEach(it => {
      const n = it.node;
      const li = el("li", "nrow " + it.state);
      paintPriority(li, n);
      let chip;
      if (it.state === "ask") {
        chip = el("button", "tchip ask", "⏲ how long?");
        chip.title = (n.timer.question ? n.timer.question + " - " : "") + "click to set the timer";
        chip.onclick = () => askDuration(n.id);
      } else {
        chip = el("span", "tchip");
        chip.dataset.due = n.timer.dueAt;
      }
      const main = el("div", "nmain");
      const t = titleInto(el("button", "ntitle"), n.title);
      if (parsedQ) markInto(t);
      t.title = "Show this task";
      t.onclick = () => goToTask(n.id);
      const where = it.path.slice(0, -1).map(p => p.title).join(" › ");
      main.append(t);
      if (where) main.append(el("div", "npath", where));
      const plink = TaskTimers.pageLinkOf(it.path);
      const btns = el("span", "nbtns");
      if (plink) {
        const lk = el("button", "", "🔗"); lk.title = "Open its page"; lk.onclick = () => openLink(plink);
        btns.append(lk);
      }
      const ok = el("button", "", TaskTimers.isRepeating(n) ? "✓↻" : "✓");
      ok.title = TaskTimers.isRepeating(n) ? `Done for this round: the timer starts again (repeats ${TaskTimers.repeatLabel(n)})` : "Done";
      ok.onclick = () => act(n, d => TaskTimers.setDone(d, n.id, true, new Date(), settings.foldDone, settings.parentDone));
      const later = el("div", "nsnooze");
      snoozes.forEach(secs => {
        const b = el("button", "", "+" + TaskTimers.durLabel(secs));
        b.title = `Snooze: restart for ${TaskTimers.durLabel(secs)}`;
        b.onclick = () => { act(n, d => TaskTimers.snooze(d, n.id, secs)); toast(`"${n.title}" snoozed for ${TaskTimers.durLabel(secs)}`); };
        later.append(b);
      });
      main.append(later);
      const st = el("button", "", "■"); st.title = "Stop the timer (the task stays open)";
      st.onclick = () => act(n, d => TaskTimers.stop(d, n.id, "stopped"));
      btns.append(ok, st);
      li.append(chip, main, btns);
      li.oncontextmenu = e => { e.preventDefault(); showTimerMenu(e.clientX, e.clientY, n); };
      ul.append(li);
    });
    tickClocks();
    return items.length;
  }

  // Shows a task in the list: its page's view if it belongs to the open page, else All; selected.
  function goToTask(id) {
    const path = TaskStore.pathTo(doc, id);
    if (!path.length) return;
    goPending = null;
    if (path.length === 1 && TaskStore.isClosed(path[0])) {      // a closed task that may be past the shown page
      showDone = true;
      const at = TaskStore.split(doc).done.indexOf(path[0]);
      if (at >= closedLimit) closedLimit = Math.ceil((at + 1) / closedPage()) * closedPage();
    }
    const parent = path.length > 1 ? path[path.length - 2].id : "";
    mode = pageNodeId && TaskStore.isInside(doc, pageNodeId, id) && id !== pageNodeId ? "page" : "all";
    if (mode === "all") pageZoom = pageNodeId;
    zoomTo(parent, id);
    const r = rowOf(id);
    if (r) r.scrollIntoView({ block: "center" });
  }

  // ---- plan dialog ----
  let planFor = "";
  function openPlan(n) {
    planFor = n.id;
    const a = TaskTimers.normAuto(n.autoTimer) || { seconds: 300, ask: false, question: "", start: "afterPrevious" };
    $("planTitle").textContent = `Planned timer for "${short(n.title)}"`;
    $("planLen").value = a.ask ? "" : TaskTimers.durLabel(a.seconds);
    $("planAsk").checked = a.ask;
    $("planRepeat").checked = !!a.repeat;
    $("planQ").value = a.question;
    document.querySelector(`input[name=planStart][value=${a.start}]`).checked = true;
    $("planRemove").hidden = !n.autoTimer;
    planAskChanged();
    $("planDialog").showModal();
  }
  function planAskChanged() {
    const ask = $("planAsk").checked;
    $("planLen").disabled = ask;
    $("planQRow").hidden = !ask;
  }
  async function savePlan() {
    const ask = $("planAsk").checked;
    const secs = ask ? 0 : TaskTimers.parseDuration($("planLen").value, false);
    if (!ask && !(secs > 0)) { alert("Type a length like 5, 30s, 5m or 1h 30 - or tick \"Ask how long\"."); return; }
    const start = document.querySelector("input[name=planStart]:checked").value;
    const at = { seconds: secs, ask, question: $("planQ").value.trim(), start, repeat: $("planRepeat").checked };
    $("planDialog").close();
    focusId = planFor;
    await save(d => TaskTimers.setPlan(d, planFor, at));
    toast("Planned timer saved: " + TaskTimers.planLabel(at) + ". Save the task as a template to keep it there.");
  }

  // ---------------- priority ----------------
  // A task's priority colour: a tinted background and a coloured bar on the left.
  function paintPriority(elm, n) {
    const lvl = TaskTimers.priorityOf(settings, n.priority);
    if (!lvl) return;
    elm.classList.add("prio");
    elm.style.setProperty("--prio", lvl.color);
    elm.dataset.prio = lvl.name;
  }

  function setPriority(n, level) {
    act(n, d => TaskStore.setPriority(d, n.id, level));
  }

  function showPriorityMenu(x, y, n) {
    const items = [
      [`Priority of "${short(n.title)}":`, "", false, null],
      ...settings.priorities.map((l, i) => [(n.priority === l.id ? "✓ " : "") + l.name, i < 9 ? "Alt+" + (i + 1) : "", true, () => setPriority(n, l.id)]),
      [(n.priority && TaskTimers.priorityOf(settings, n.priority) ? "" : "✓ ") + "None", "Alt+0", true, () => setPriority(n, "")],
      null,
      ["Change the levels and colours…", "", true, openSettings]
    ];
    openMenu(x, y, items);
    // colour swatches next to the names
    [...$("menu").querySelectorAll("button")].slice(0, settings.priorities.length).forEach((b, i) => {
      const dot = el("i", "swatch"); dot.style.background = settings.priorities[i].color;
      b.firstChild.prepend(dot);
    });
  }

  // ---- settings dialog (tasks, priorities, timers) ----
  let editLevels = [];
  function openSettings() {
    $("setFold").checked = settings.foldDone;
    $("setParentDone").checked = settings.parentDone;
    $("setCopyMarks").checked = settings.copyMarks;
    $("setLinkMatch").value = settings.linkMatch;
    $("setLinkQuery").checked = settings.linkIgnoreQuery;
    $("setLinkHash").checked = !settings.linkIgnoreHash;
    $("setClosedShown").value = settings.closedShown;
    $("setArchiveDays").value = settings.archiveDays;
    $("setHistoryKeep").value = settings.historyKeep;
    $("setShowAtOnce").checked = settings.showAtOnce;
    $("setBackupHours").value = settings.backupHours;
    $("setNoticeMax").value = settings.noticeMax;
    drawStoreInfo();
    $("setSearchOn").checked = settings.searchOn;
    $("setSearchKey").value = settings.searchKey;
    $("setFoldKey").value = settings.foldKey;
    $("setSearchWords").value = settings.searchWords;
    $("setSearchKids").value = settings.searchKids;
    $("setSearchClosed").checked = settings.searchClosed;
    $("setSearchLinks").checked = settings.searchLinks;
    $("setSearchMark").checked = settings.searchMark;
    $("setSearchDelay").value = settings.searchDelayMs;
    editLevels = settings.priorities.map(l => Object.assign({}, l));
    drawLevels();
    $("setQuick").value = settings.quick;
    $("setSnooze").value = settings.snoozes;
    $("setAlertMode").value = settings.alertMode;
    $("setAlertSnoozes").value = settings.alertSnoozes;
    alertModeChanged();
    $("setRemind").value = settings.remind;
    const pos = $("setAlertPos");
    if (!pos.options.length) {
      pos.append(new Option("Windows notification (old way)", "system"));
      for (const [v, label] of Object.entries(AlertConfig.POSITIONS)) pos.append(new Option(label, v));
    }
    AlertConfig.load().then(a => { pos.value = AlertConfig.usesWindow(a) ? a.position : "system"; });
    $("setEdgeOn").checked = edge.on;
    $("setEdgeSide").value = edge.side;
    $("setEdgeAll").checked = edge.allSites;
    fillModalSettings(modal);
    $("setDialog").showModal();
  }

  // Pop-up settings: the choices and the limits come from modal-config.js.
  const MODAL_NUMS = [                           // [setting, label, unit]
    ["width", "Width", "px"], ["height", "Height", "% of the page"], ["backdrop", "Dim the page", "%"],
    ["opacity", "See-through: show it at", "%"], ["animMs", "Fade in", "ms (0 = none)"],
    ["holdDelayMs", "Hold mode: show after holding", "ms"], ["leaveHideMs", "Hold mode, kept by the mouse: hide after it leaves", "ms"],
    ["tapMaxMs", "Press mode: ignore a press longer than", "ms (0 = never)"],
    ["readyWaitMs", "First time on a page: wait for the tasks to be drawn at most", "ms (then a Loading line shows)"]
  ];
  function buildModalSettings() {
    if ($("setModalMode").options.length) return;
    for (const [v, t] of Object.entries(TasksModal.MODES)) $("setModalMode").append(new Option(t, v));
    for (const [v, t] of Object.entries(TasksModal.POSITIONS)) $("setModalPos").append(new Option(t, v));
    for (const [v, t] of Object.entries(TasksModal.OPENS)) $("setModalCmd").append(new Option(t, v));
    for (const k of TasksModal.MOD_KEYS) {
      const l = el("label"), c = el("input");
      c.type = "checkbox"; c.id = "setModalMod_" + k;
      l.append(c, " " + TasksModal.MOD_NAMES[k]);
      $("setModalMods").append(l);
    }
    for (const [k, name, unit] of MODAL_NUMS) {
      const [, min, max] = TasksModal.NUMBERS[k];
      const l = el("label", "frow"), i = el("input");
      i.type = "number"; i.id = "setModal_" + k; i.min = min; i.max = max;
      l.append(el("span", "n", name), i, el("span", "u", unit));
      $("setModalNums").append(l);
    }
    $("setModalKey").onkeydown = e => {
      if (e.key === "Tab" || e.key === "Escape") return;          // move on / close the dialog as usual
      e.preventDefault();
      $("setModalKey").value = e.key === "Backspace" || e.key === "Delete" ? "" : TasksModal.normKey(TasksModal.keyOfEvent(e));
    };
    $("setModalSync").onchange = syncChanged;
    $("setModalReset").onclick = () => fillModalSettings(TasksModal.normalize(Object.assign({}, TasksModal.DEFAULTS, { allSites: $("setModalAll").checked })));
  }
  const syncChanged = () => { $("setModalSyncFocusRow").hidden = !$("setModalSync").checked; };
  function fillModalSettings(m) {
    buildModalSettings();
    $("setModalOn").checked = m.on;
    for (const k of TasksModal.MOD_KEYS) $("setModalMod_" + k).checked = m.mods[k];
    $("setModalKey").value = m.key;
    $("setModalMode").value = m.mode;
    $("setModalAll").checked = m.allSites;
    $("setModalSync").checked = m.syncOpen;
    $("setModalSyncFocus").checked = m.syncFocus;
    syncChanged();
    $("setModalCmd").value = m.command;
    $("setModalCmdLabel").textContent = `The Open Tasks shortcut (${$("keys").textContent})`;
    $("setModalPos").value = m.position;
    for (const [k] of MODAL_NUMS) $("setModal_" + k).value = m[k];
    $("setModalEsc").checked = m.closeOnEsc;
    $("setModalOutside").checked = m.closeOnOutside;
    $("setModalStay").checked = m.holdStayOnMouse;
    $("setModalAltGr").checked = m.ignoreAltGr;
  }
  // The pop-up settings as typed; null (after saying why) if they can't be used.
  function readModalSettings() {
    const mods = {};
    for (const k of TasksModal.MOD_KEYS) mods[k] = $("setModalMod_" + k).checked;
    if (!TasksModal.MOD_KEYS.some(k => mods[k])) { alert("Pop-up shortcut: tick at least one of Ctrl, Alt, Shift, Win."); return null; }
    const out = {
      on: $("setModalOn").checked, mods, key: $("setModalKey").value, mode: $("setModalMode").value, allSites: $("setModalAll").checked,
      syncOpen: $("setModalSync").checked, syncFocus: $("setModalSyncFocus").checked,
      command: $("setModalCmd").value, position: $("setModalPos").value, closeOnEsc: $("setModalEsc").checked,
      closeOnOutside: $("setModalOutside").checked, holdStayOnMouse: $("setModalStay").checked, ignoreAltGr: $("setModalAltGr").checked
    };
    for (const [k, name] of MODAL_NUMS) {
      const [, min, max] = TasksModal.NUMBERS[k], v = $("setModal_" + k).value.trim();
      if (!/^\d+$/.test(v) || +v < min || +v > max) { alert(`Pop-up: ${name}: type a whole number from ${min} to ${max}.`); return null; }
      out[k] = +v;
    }
    return out;
  }
  function drawLevels() {
    const ul = $("levelList");
    ul.replaceChildren();
    editLevels.forEach((l, i) => {
      const li = el("li");
      const color = el("input"); color.type = "color"; color.value = l.color; color.title = "Colour";
      color.oninput = () => { l.color = color.value; };
      const name = el("input"); name.type = "text"; name.value = l.name; name.placeholder = "Name";
      name.oninput = () => { l.name = name.value; };
      const key = el("span", "lkey", i < 9 ? "Alt+" + (i + 1) : "");
      const up = el("button", "", "↑"); up.title = "Higher"; up.disabled = i === 0;
      up.onclick = () => { [editLevels[i - 1], editLevels[i]] = [editLevels[i], editLevels[i - 1]]; drawLevels(); };
      const down = el("button", "", "↓"); down.title = "Lower"; down.disabled = i === editLevels.length - 1;
      down.onclick = () => { [editLevels[i + 1], editLevels[i]] = [editLevels[i], editLevels[i + 1]]; drawLevels(); };
      const del = el("button", "", "✕"); del.title = "Remove this level (tasks that have it show no colour)";
      del.onclick = () => { editLevels.splice(i, 1); drawLevels(); };
      li.append(color, name, key, up, down, del);
      ul.append(li);
    });
  }
  // Where the tasks are kept: what Settings say about it, and the button that moves them the other way.
  const when = iso => iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";
  async function drawStoreInfo() {
    const info = await TaskStore.storageInfo().catch(e => ({ mode: "?", note: String(e && e.message || e) }));
    const spare = info.latest ? ` Spare copy saved ${when(info.latest.at)}.` : "";
    $("storeInfo").textContent = info.mode === "indexeddb"
      ? `In IndexedDB, one record per task (${info.count} tasks, moved here ${when(info.movedAt)}). A change saves only the tasks it touched. The list as it was before the move is still kept in the old place, untouched.${spare}`
      : `As one saved list (the way before v4.38): every change saves the whole list.${info.note ? " " + info.note : ""}`;
    $("storeMove").textContent = info.mode === "indexeddb" ? "Move tasks back to one saved list" : "Move tasks to IndexedDB (faster)";
    $("storeMove").hidden = info.mode !== "indexeddb" && !info.available;
    $("storeMove").dataset.to = info.mode === "indexeddb" ? "storage" : "indexeddb";
  }
  $("storeMove").onclick = async () => {
    const to = $("storeMove").dataset.to;
    const ask = to === "storage"
      ? "Move every task back into one saved list (the way before v4.38)? Each change will save the whole list again. You can move them back here any time."
      : "Move every task into IndexedDB, one record per task? The one saved list stays as it is, as a backup.";
    if (!confirm(ask)) return;
    $("storeMove").disabled = true;
    try {
      const n = to === "storage" ? await TaskStore.moveToStorage() : await TaskStore.moveToIndexedDB();
      toast(to === "storage" ? `Moved ${n} tasks back to one saved list.` : `Moved ${n} tasks to IndexedDB.`);
    } catch (e) { alert("Nothing was moved: " + (e && e.message || e)); }
    $("storeMove").disabled = false;
    drawStoreInfo();
  };
  const alertModeChanged = () => { $("alertSnoozeRow").hidden = $("setAlertMode").value !== "snooze"; };
  async function saveSettingsDialog() {
    const quick = $("setQuick").value, snoozes = $("setSnooze").value.trim(), remind = $("setRemind").value.trim();
    if (editLevels.some(l => !l.name.trim())) { alert("Priority levels: every level needs a name (or remove it with ✕)."); return; }
    if (!TaskTimers.durationList(quick).length) { alert("Quick timers: type at least one length, like 2, 5, 10m, 30s."); return; }
    const snoozeParts = snoozes.split(/[,;]/).map(p => p.trim()).filter(Boolean);
    const badSnooze = snoozeParts.find(p => !(TaskTimers.parseDuration(p, false) > 0));
    if (!snoozeParts.length || badSnooze) { alert((badSnooze ? `Snooze buttons: can't read "${badSnooze}". ` : "Snooze buttons: ") + "Type lengths like 1m, 3m, 30s, 1h."); return; }
    const alertMode = $("setAlertMode").value, alertParts = $("setAlertSnoozes").value.split(/[,;]/).map(p => TaskTimers.parseDuration(p, false));
    const alertOk = alertParts.length === 2 && alertParts.every(s => s > 0) && alertParts[0] !== alertParts[1];
    if (alertMode === "snooze" && !alertOk) { alert("Alert snoozes: type two different lengths, like 5m, 10m."); return; }
    const alertSnoozes = alertOk ? $("setAlertSnoozes").value : settings.alertSnoozes;
    if (!/^\d+(\.\d+)?$/.test(remind)) { alert("Remind again: type a number of minutes (0 = alert only once)."); return; }
    const nums = {};
    for (const [key, id, what] of [["closedShown", "setClosedShown", "Show closed tasks"], ["archiveDays", "setArchiveDays", "Archive after"], ["historyKeep", "setHistoryKeep", "Keep timer events"],
      ["backupHours", "setBackupHours", "Spare copy every"], ["noticeMax", "setNoticeMax", "Send other views up to"]]) {
      const v = $(id).value.trim(), lo = +$(id).min, hi = +$(id).max;
      if (!/^\d+$/.test(v) || +v < lo || +v > hi) { alert(`${what}: type a whole number from ${lo} to ${hi}.`); return; }
      nums[key] = +v;
    }
    const delay = $("setSearchDelay").value.trim();
    if (!/^\d+$/.test(delay) || +delay > TaskSearch.DELAY.max) { alert(`Search: type a whole number of ms from ${TaskSearch.DELAY.min} to ${TaskSearch.DELAY.max}.`); return; }
    const search = { searchOn: $("setSearchOn").checked, searchKey: $("setSearchKey").value.trim(), searchWords: $("setSearchWords").value,
      searchKids: $("setSearchKids").value, searchClosed: $("setSearchClosed").checked, searchLinks: $("setSearchLinks").checked,
      searchMark: $("setSearchMark").checked, searchDelayMs: +delay };
    const modalNew = readModalSettings();
    if (!modalNew) return;
    const wantAll = $("setEdgeAll").checked || modalNew.allSites;
    // asks only if Chrome hasn't allowed it yet; must come straight from the click, so before any other await
    const allowed = wantAll && await chrome.permissions.request({ origins: [TasksEdge.ALL_SITES] }).catch(() => false);
    if (wantAll && !allowed) alert("Chrome didn't allow all websites, so the Tasks tab and the pop-up stay on the work sites only.");
    const allSites = $("setEdgeAll").checked && allowed;
    modalNew.allSites = modalNew.allSites && allowed;
    $("setDialog").close();
    await TasksEdge.save({ on: $("setEdgeOn").checked, side: $("setEdgeSide").value, allSites });
    // turned on here: start shared as this view is (open, if this is the pop-up), not from an old value
    if (modalNew.syncOpen && !modal.syncOpen) await TasksModal.saveOpen(inModal);
    await TasksModal.save(modalNew);
    const alertPos = $("setAlertPos").value, alertNow = await AlertConfig.load();
    await AlertConfig.save(alertPos === "system" ? Object.assign(alertNow, { style: "system" }) : Object.assign(alertNow, { style: "window", position: alertPos }));
    await TaskTimers.saveSettings({ quick, snoozes, alertMode, alertSnoozes, remind, foldDone: $("setFold").checked, parentDone: $("setParentDone").checked, copyMarks: $("setCopyMarks").checked, showAtOnce: $("setShowAtOnce").checked, foldKey: $("setFoldKey").value.trim(),
      linkMatch: $("setLinkMatch").value, linkIgnoreQuery: $("setLinkQuery").checked, linkIgnoreHash: !$("setLinkHash").checked, ...nums, ...search, priorities: editLevels.map(l => ({ id: l.id, name: l.name.trim(), color: l.color })) });
  }

  async function applyTemplate(tpl, parentId = "") {
    const z = zoomId();
    const inside = parentId || (z && TaskStore.find(doc, z) ? z : "");
    const forPage = !inside && mode === "page" && !pageNodeId && pageIsWeb();
    const node = TaskTemplates.toNode(tpl, forPage ? page.title : "");
    focusId = node.id;
    handleAsk(await save(d => {
      TaskStore.addNode(d, node, inside);
      if (forPage) TaskStore.setPageLink(d, node.id, page.url, page.title, settings.linkMatch, linkOpts());
      return TaskTimers.startNowIn(d, node.id);                  // planned timers marked "when added"
    }));
    toast(`Added "${tpl.name}"`, () => save(d => TaskStore.removeTask(d, node.id)));
  }

  async function saveAsTemplate(n) {
    if (!n) { toast("Click a task first, then save it as a template."); return; }
    if (!n.children.length && !confirm(`"${n.title}" has no sub-tasks, so the template would be empty. Save it anyway?`)) return;
    const name = prompt("Name for the template:", n.title);
    if (name === null || !name.trim()) return;
    if (TaskTemplates.byName(tpls, name) && !confirm(`A template called "${name.trim()}" already exists. Replace it?`)) return;
    const how = await TaskTemplates.mutate(d => TaskTemplates.put(d, TaskTemplates.fromNode(n, name)));
    toast(`Template "${name.trim()}" ${how === "replaced" ? "replaced" : "saved"}. Use it from Templates ▾.`);
  }

  const tplById = id => (id && tpls.templates.find(t => t.id === id)) || null;

  // The task a row belongs to that remembers its template (the row itself or the nearest one above it), or null.
  function linkedTask(n) {
    for (let cur = n; cur; cur = TaskStore.parentOf(doc, cur.id)) if (tplById(cur.template)) return cur;
    return null;
  }

  // Replaces template t's steps with task n's current steps (after a confirm; Undo puts them back).
  // Only that one template (by id) changes; its name stays. The task then remembers t, so next time it's offered straight away.
  async function updateTemplateFrom(n, t) {
    if (!t || !tplById(t.id)) { toast("That template no longer exists."); return; }
    const f = TaskStore.find(doc, n.id);
    if (!f) return;
    const was = TaskTemplates.countSteps(t.steps), now = TaskStore.countUnder(f.node);
    const plural = k => `${k} step${k === 1 ? "" : "s"}`;
    if (!confirm(`Update the template "${t.name}" with the current steps of "${n.title}"?\n\nThe template now has ${plural(was)}; it will have ${plural(now)}. Its old steps are replaced (Undo is offered for a few seconds).`)) return;
    const before = await TaskTemplates.mutate(d => TaskTemplates.updateFrom(d, t.id, f.node));
    if (!before) { toast("That template no longer exists."); return; }
    if (n.template !== t.id) await save(d => { const g = TaskStore.find(d, n.id); if (g) g.node.template = t.id; });
    toast(`Template "${t.name}" updated`, () => TaskTemplates.mutate(d => TaskTemplates.restore(d, before)));
  }

  // Every template as a menu, to pick which one to update from task n.
  function showUpdatePicker(x, y, n) {
    openMenu(x, y, [
      [`Update which template from "${short(n.title)}"?`, "", false, null],
      ...tpls.templates.map(t => [t.name, "", true, () => updateTemplateFrom(n, t)])
    ]);
  }

  // The templates list as a menu at x, y. parentId: add inside that task.
  function showTemplateMenu(x, y, parentId = "") {
    const sel = focusId && TaskStore.find(doc, focusId), z = zoomId() && TaskStore.find(doc, zoomId());
    const target = sel ? sel.node : z ? z.node : null;
    const where = parentId ? "inside this task" : z ? "inside the focused task" : mode === "page" && !pageNodeId && pageIsWeb() ? "as this page's task" : "at the top";
    const items = [
      ["Add a checklist " + where + ":", "", false, null],
      ...tpls.templates.map(t => [t.name, "", true, () => applyTemplate(t, parentId)]),
      ...(tpls.templates.length ? [] : [["(no templates yet)", "", false, null]]),
      null,
      ...(parentId ? [] : [[target ? `Save "${short(target.title)}" as a template…` : "Save a task as a template… (click one first)", "", !!target, () => saveAsTemplate(target)]]),
      ["Manage templates…", "", true, openTemplateDialog]
    ];
    openMenu(x, y, items);
  }
  const short = t => t.length > 28 ? t.slice(0, 27) + "…" : t;

  function openTemplateDialog() {
    drawTemplateDialog();
    $("tplDialog").showModal();
  }
  function drawTemplateDialog() {
    const ul = $("tplList");
    ul.replaceChildren();
    if (!tpls.templates.length) ul.append(el("li", "empty", "No templates yet. Right-click a task → Save as template."));
    const count = steps => steps.reduce((s, x) => s + 1 + count(x.children || []), 0);
    tpls.templates.forEach(t => {
      const li = el("li");
      const name = el("span", "tplName", t.name);
      const info = el("span", "tplInfo", `${count(t.steps)} steps`);
      const ren = el("button", "", "Rename");
      ren.onclick = async () => {
        const nm = prompt("New name for the template:", t.name);
        if (nm === null) return;
        const ok = await TaskTemplates.mutate(d => TaskTemplates.rename(d, t.id, nm));
        if (!ok) alert("That name is empty or another template already has it.");
      };
      const del = el("button", "", "Delete");
      del.onclick = async () => {
        const gone = await TaskTemplates.mutate(d => TaskTemplates.remove(d, t.id));
        if (gone) toast(`Deleted template "${gone.name}"`, () => TaskTemplates.mutate(d => { d.templates.push(gone); }));
      };
      li.append(name, info, ren, del);
      ul.append(li);
    });
  }
  function exportTemplates() {
    const blob = new Blob([JSON.stringify(tpls, null, 2)], { type: "application/json" });
    const a = el("a");
    a.href = URL.createObjectURL(blob);
    a.download = "task-templates.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  async function importTemplates(file) {
    try {
      const raw = JSON.parse(await file.text());
      const r = await TaskTemplates.mutate(d => TaskTemplates.importInto(d, raw));
      toast(`Imported: ${r.added} new, ${r.replaced} replaced.`);
    } catch (err) {
      alert("Could not read that file as templates: " + err.message);
    }
  }

  // ---------------- keyboard (on a selected row) ----------------
  function rowKey(e, n) {
    if (e.target !== e.currentTarget) return;           // typing in the title, etc.
    const k = e.key;
    const go = r => { if (r) { e.preventDefault(); r.focus(); r.scrollIntoView({ block: "nearest" }); } };
    const rows = visibleRows(), i = rows.indexOf(e.currentTarget);
    if (e.altKey && /^[0-9]$/.test(k)) {                // Alt+1..9: that priority level · Alt+0: none
      const lvl = k === "0" ? null : settings.priorities[+k - 1];
      if (k === "0" || lvl) { e.preventDefault(); setPriority(n, lvl ? lvl.id : ""); }
    }
    else if (k === "ArrowRight" && e.altKey) { e.preventDefault(); zoomTo(n.id); }
    else if (k === "ArrowLeft" && e.altKey) { e.preventDefault(); zoomOut(); }
    else if (k === "ArrowUp" && e.altKey) { e.preventDefault(); act(n, d => TaskStore.move(d, n.id, -1)); }
    else if (k === "ArrowDown" && e.altKey) { e.preventDefault(); act(n, d => TaskStore.move(d, n.id, 1)); }
    else if (k === "ArrowUp") { if (i === 0) { e.preventDefault(); (parsedQ ? $("search") : $("newTitle")).focus(); } else go(rows[i - 1]); }
    else if (k === "ArrowDown") go(rows[i + 1]);
    else if (k === "ArrowLeft") {
      e.preventDefault();
      const free = e.currentTarget.dataset.free === "1";
      if (n.children.length && kidsOpen(n, free)) toggleKids(n, free);
      else { const p = TaskStore.parentOf(doc, n.id); if (p) go(rowOf(p.id)); }
    } else if (k === "ArrowRight") {
      e.preventDefault();
      const free = e.currentTarget.dataset.free === "1";
      if (n.children.length && !kidsOpen(n, free)) toggleKids(n, free);
      else if (n.children.length) go(rows[i + 1]);
    } else if (k === "Tab") {
      e.preventDefault();
      const p = TaskStore.parentOf(doc, n.id);
      if (e.shiftKey && p && p.id === zoomId()) return;  // can't leave the focused task
      act(n, d => e.shiftKey ? TaskStore.outdent(d, n.id) : TaskStore.indent(d, n.id));
    }
    else if (k === "Enter" && e.shiftKey) { e.preventDefault(); openComposer("child", n.id); }
    else if (k === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); act(n, d => TaskTimers.setDone(d, n.id, !n.done, new Date(), settings.foldDone, settings.parentDone)); }
    else if (k === "Enter") { e.preventDefault(); openComposer("after", n.id); }
    else if ((k === "c" || k === "C") && (e.ctrlKey || e.metaKey) && !e.shiftKey && !String(getSelection())) { e.preventDefault(); copyItem(n); }
    else if ((k === "n" || k === "N") && e.altKey) { e.preventDefault(); act(n, d => TaskStore.setNote(d, n.id, !n.note)); }
    else if (n.note && (k === " " || (k === "Enter" && (e.ctrlKey || e.metaKey)))) { e.preventDefault(); }   // notes have no done / N/A
    else if (k === " " && (e.ctrlKey || e.altKey || e.metaKey)) { e.preventDefault(); }   // only Space and Shift+Space mark done / N/A
    else if (k === " " && e.shiftKey) { e.preventDefault(); toggleNA(n); }
    else if (k === " " && n.condition && !n.answer && !n.cancelled) { e.preventDefault(); act(n, d => TaskStore.answer(d, n.id, "yes")); }
    else if (k === " " && !n.cancelled) { e.preventDefault(); act(n, d => TaskTimers.setDone(d, n.id, !n.done, new Date(), settings.foldDone, settings.parentDone)); }
    else if (k === "F2") { e.preventDefault(); renameRow(n); }
    else if (k === "Delete") { e.preventDefault(); remove(n.id); }
    else if (k === "ContextMenu" || (k === "F10" && e.shiftKey)) {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      showMenu(r.left + 30, r.bottom, n);
    }
  }
  // The fold shortcut (Settings, Ctrl+Space at first, like Workflowy): shows or hides the sub-tasks of the selected task,
  // or of the one whose name is being edited (the edit is saved first, as Enter would). Caught before the row's own keys,
  // so it never types a space or marks the task done. During a search it only changes what the search shows, as ▸ does.
  document.addEventListener("keydown", e => {
    if (!settings || !TaskSearch.keyMatches(e, settings.foldKey)) return;
    if (document.querySelector("dialog[open]")) return;
    const row = e.target.closest && e.target.closest("#lists .row");
    if (!row) return;                                   // the search box, the new-task box, Up next: theirs
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    const id = row.dataset.id, free = row.dataset.free === "1";
    const f = TaskStore.find(doc, id);
    if (!f || !f.node.children.length) return;
    focusId = id;
    if (editingId !== id) { toggleKids(f.node, free); return; }
    const t = row.querySelector(".title");
    if (t) t.blur();                                    // saves the name first (startEdit's finish), then folds
    Promise.resolve(editDone).then(() => {
      const g = TaskStore.find(doc, id);
      if (g && g.node.children.length) toggleKids(g.node, free);
    });
  }, true);
  // Alt+← anywhere (not while typing): up one level
  document.addEventListener("keydown", e => {
    if (e.defaultPrevented || !e.altKey || e.key !== "ArrowLeft") return;
    if (e.target.closest && e.target.closest("input,[contenteditable=true]")) return;
    e.preventDefault(); zoomOut();
  });

  // ---------------- right-click menu ----------------
  // Done / N/A / condition items, shared by the row and focus-head menus.
  function stateItems(n) {
    if (n.note) return [["Turn into a task", "Alt+N", true, () => act(n, d => TaskStore.setNote(d, n.id, false))]];
    const out = [];
    if (n.condition && !n.answer && !n.cancelled) out.push(["Yes - this applies (show its steps)", "Space", true, () => act(n, d => TaskStore.answer(d, n.id, "yes"))]);
    else if (TaskTimers.isRepeating(n)) {
      out.push(["Done for this round (timer starts again)", "Space", true, () => act(n, d => TaskTimers.setDone(d, n.id, true, new Date(), settings.foldDone, settings.parentDone))]);
      out.push(["Done for good (stop repeating)", "", true, () => doneForGood(n)]);
    }
    else if (!n.cancelled) out.push([n.done ? "Mark as not done" : "Mark as done", "Space", true, () => act(n, d => TaskTimers.setDone(d, n.id, !n.done, new Date(), settings.foldDone, settings.parentDone))]);
    out.push([n.cancelled ? "Not N/A (open it again)" : "Mark as N/A (not needed)", "Shift+Space", true, () => toggleNA(n)]);
    if (n.condition && n.answer) out.push(["Undo the Yes answer", "", true, () => act(n, d => TaskStore.answer(d, n.id, ""))]);
    out.push([n.condition ? "Not a condition (normal task)" : "Make it a condition (if…)", "", true, () => act(n, d => TaskStore.setCondition(d, n.id, !n.condition))]);
    out.push(["Turn into a note (not a task)", "Alt+N", true, () => act(n, d => TaskStore.setNote(d, n.id, true))]);
    return out;
  }

  // "Update template" items. A row from a template (or under one) offers that template; an older task with no
  // remembered template offers the best match; "Update a template…" always lets the person pick.
  function tplUpdateItems(n, x, y) {
    if (!tpls.templates.length) return [];
    const owner = linkedTask(n);
    const from = owner || n, t = owner ? tplById(owner.template) : TaskTemplates.guess(tpls, n);
    const where = from === n ? "this task" : `"${short(from.title)}"`;
    return [
      ...(t ? [[`Update template "${short(t.name)}" from ${where}…`, "", true, () => updateTemplateFrom(from, t)]] : []),
      [t ? "Update a different template…" : "Update a template from this task…", "", true, () => showUpdatePicker(x, y, n)]
    ];
  }

  function showMenu(x, y, n, isFocusHead = false) {
    const f = TaskStore.find(doc, n.id);
    if (!f) return;
    const p = TaskStore.parentOf(doc, n.id);
    const z = zoomId();
    const can = fn => fn(structuredClone(doc), n.id);
    const lk = TaskStore.linkOf(n);
    const pageItems = lk
      ? [["Open connected page", "", true, () => openLink(lk)], ["Edit page address…", "", true, () => openLinkEditor(n)], ["Disconnect from page", "", true, () => connect(n, "")]]
      : [...(!inTab && pageIsWeb() ? [["Connect to this page", "", true, () => connect(n, page.url, page.title)]] : []),
         ["Connect to a page address…", "", true, () => openLinkEditor(n)]];
    const items = isFocusHead ? [
      ...stateItems(n),
      ["Rename", "", true, () => startEdit(n, document.querySelector("#focusHead h2"))],
      ["Up one level", "Alt+←", true, zoomOut],
      ["Copy (with everything under it)", "", true, () => copyItem(n)],
      ["Priority…", "", true, () => showPriorityMenu(x, y, n)],
      ...(n.note ? [] : [["Timer…", "", true, () => showTimerMenu(x, y, n)]]),
      null, ...pageItems,
      null,
      ...tplUpdateItems(n, x, y),
      ["Save as template…", "", true, () => saveAsTemplate(n)]
    ] : [
      ["Focus on this task", "Alt+→", true, () => zoomTo(n.id)],
      null,
      ["Add task below", "Enter", true, () => openComposer("after", n.id)],
      ["Add sub-task", "Shift+Enter", true, () => openComposer("child", n.id)],
      null,
      ...stateItems(n),
      ["Rename", "F2", true, () => renameRow(n)],
      ["Copy (with everything under it)", "Ctrl+C", true, () => copyItem(n)],
      ["Priority…", "Alt+1…", true, () => showPriorityMenu(x, y, n)],
      ...(n.note ? [] : [["Timer…", "", true, () => showTimerMenu(x, y, n)]]),
      null,
      ["Indent (make sub-task)", "Tab", can(TaskStore.indent), () => act(n, d => TaskStore.indent(d, n.id))],
      ["Outdent (move out)", "Shift+Tab", !!p && p.id !== z, () => act(n, d => TaskStore.outdent(d, n.id))],
      ["Move up", "Alt+↑", can((d, id) => TaskStore.move(d, id, -1)), () => act(n, d => TaskStore.move(d, n.id, -1))],
      ["Move down", "Alt+↓", can((d, id) => TaskStore.move(d, id, 1)), () => act(n, d => TaskStore.move(d, n.id, 1))],
      null, ...pageItems,
      null,
      ...tplUpdateItems(n, x, y),
      ["Save as template…", "", true, () => saveAsTemplate(n)],
      ["Add a template inside…", "", true, () => showTemplateMenu(x, y, n.id)],
      null,
      ...(n.children.length ? [[n.collapsed ? "Show sub-tasks" : "Hide sub-tasks", n.collapsed ? "→" : "←", true, () => toggleCollapsed(n)]] : []),
      ["Remove", "Delete", true, () => remove(n.id)]
    ];
    openMenu(x, y, items);
  }

  // items: [label, keys, enabled, fn] or null (a line). A disabled item without fn is a heading.
  function openMenu(x, y, items) {
    const menu = $("menu");
    menu.replaceChildren(...items.map(it => {
      if (!it) return el("div", "sep");
      const [label, keys, enabled, fn] = it;
      if (!fn) return el("div", "mhead", label);
      const b = el("button");
      b.append(el("span", "", label), el("kbd", "", keys));
      b.disabled = !enabled;
      b.onclick = () => { hideMenu(); fn(); };
      return b;
    }));
    menu.hidden = false;
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = Math.max(4, Math.min(x, innerWidth - w - 4)) + "px";
    menu.style.top = Math.max(4, Math.min(y, innerHeight - h - 4)) + "px";
    const firstOn = menu.querySelector("button:not(:disabled)");
    if (firstOn) firstOn.focus();
  }
  function hideMenu() { $("menu").hidden = true; }
  $("menu").onkeydown = e => {
    const btns = [...$("menu").querySelectorAll("button:not(:disabled)")], i = btns.indexOf(document.activeElement);
    if (e.key === "Escape") { hideMenu(); focusSelected(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); btns[(i + 1) % btns.length].focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus(); }
  };
  document.addEventListener("mousedown", e => { if (!$("menu").hidden && !e.target.closest("#menu")) hideMenu(); });
  addEventListener("blur", hideMenu);
  addEventListener("resize", hideMenu);
  addEventListener("resize", placeShown);

  // ---------------- drag and drop ----------------
  function startDrag(e, n, row) {
    dragId = n.id;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", n.title);
    e.dataTransfer.setDragImage(row, 12, 12);
    setTimeout(() => row.classList.add("dragging"), 0);
  }
  function endDrag() {
    dragId = "";
    document.querySelectorAll(".dragging,.drop-before,.drop-after,.drop-inside")
      .forEach(r => r.classList.remove("dragging", "drop-before", "drop-after", "drop-inside"));
  }
  // top 30% of a row: before it · bottom 30%: after it · middle: inside it
  function dropZone(e, row) {
    const r = row.getBoundingClientRect(), y = (e.clientY - r.top) / r.height;
    return y < 0.3 ? "before" : y > 0.7 ? "after" : "inside";
  }
  function dragOver(e, n, row) {
    if (!dragId || TaskStore.isInside(doc, dragId, n.id)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const z = dropZone(e, row);
    row.classList.toggle("drop-before", z === "before");
    row.classList.toggle("drop-after", z === "after");
    row.classList.toggle("drop-inside", z === "inside");
  }
  function drop(e, n, row) {
    if (!dragId) return;
    e.preventDefault();
    const id = dragId, where = dropZone(e, row);
    endDrag();
    focusId = id;
    saveNow(d => TaskStore.moveTo(d, id, n.id, where));
  }

  // ---------------- page ----------------
  async function showShortcut() {
    const cmd = (await chrome.commands.getAll()).find(c => c.name === OPEN_COMMAND);
    if (cmd && cmd.shortcut) $("keys").textContent = cmd.shortcut;
  }

  $("addBtn").onclick = addTop;
  $("newTitle").onkeydown = e => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); addTop(); }
    if (plainTab(e)) { e.preventDefault(); typeTab(); }   // a real tab in the text
    if (e.key === "ArrowDown" && !e.target.value.includes("\n")) { const r = visibleRows()[0]; if (r) { e.preventDefault(); r.focus(); } }
  };
  $("newTitle").oninput = () => autoGrow($("newTitle"));
  $("doneHead").onclick = () => { showDone = !showDone; chrome.storage.local.set({ tasksShowDone: showDone }); redraw(); };
  $("openTab").onclick = () => {
    const z = zoomId();
    // getURL("") + path, not getURL(path): see openInTab in tasks-background.js
    chrome.tabs.create({ url: chrome.runtime.getURL("") + "tasks/tasks.html?view=tab" + (z ? "#" + encodeURIComponent(z) : "") });
  };
  $("helpBtn").onclick = () => { $("help").hidden = !$("help").hidden; };
  $("tabPage").onclick = () => setMode("page");
  $("tabAll").onclick = () => setMode("all");
  $("newPageTask").onclick = newPageTask;
  const menuBelow = (btn, parentId) => { const r = btn.getBoundingClientRect(); showTemplateMenu(r.left, r.bottom + 2, parentId); };
  $("tplBtn").onclick = () => menuBelow($("tplBtn"));
  $("pageTpl").onclick = () => menuBelow($("pageTpl"));
  $("tplClose").onclick = () => $("tplDialog").close();
  $("tplExport").onclick = exportTemplates;
  $("tplImport").onclick = () => $("tplFile").click();
  $("tplFile").onchange = () => { const f = $("tplFile").files[0]; $("tplFile").value = ""; if (f) importTemplates(f); };
  TaskTemplates.onChange(d => { tpls = d; if ($("tplDialog").open) drawTemplateDialog(); });
  TaskTemplates.load().then(d => { tpls = d; }).catch(() => {});
  if (inTab) addEventListener("popstate", () => { allZoom = decodeURIComponent(location.hash.slice(1)); focusId = ""; redraw(); });

  $("tabNext").onclick = () => setMode("next");
  $("setBtn").onclick = openSettings;
  $("gearBtn").onclick = openSettings;
  $("levelAdd").onclick = () => { editLevels.push({ id: "p" + Date.now().toString(36), name: "New level", color: "#8e24aa" }); drawLevels(); };
  $("setAlertMode").onchange = alertModeChanged;
  $("setSave").onclick = saveSettingsDialog;
  $("setCancel").onclick = () => $("setDialog").close();
  $("linkUrl").oninput = drawLinkEditor;
  $("linkUrl").onkeydown = e => { if (e.key === "Enter" && !$("linkSave").disabled) { e.preventDefault(); saveLinkEditor(); } };
  $("linkMatch").onchange = linkModeChanged;
  $("linkSave").onclick = saveLinkEditor;
  $("linkCancel").onclick = () => $("linkDialog").close();
  $("linkUseTab").onclick = () => { $("linkUrl").value = TaskStore.cleanUrl(page.url) || page.url; drawLinkEditor(); };
  $("linkOff").onclick = () => { const f = TaskStore.find(doc, linkFor); $("linkDialog").close(); if (f) connect(f.node, ""); };
  $("planAsk").onchange = planAskChanged;
  $("planSave").onclick = savePlan;
  $("planCancel").onclick = () => $("planDialog").close();
  $("planRemove").onclick = async () => { $("planDialog").close(); await save(d => TaskTimers.setPlan(d, planFor, null)); toast("Planned timer removed."); };
  setInterval(tickClocks, 1000);

  // A notification was clicked: show that task (after the page switch it may cause).
  const FOCUS_KEY = "tasksFocusRequest";
  const takeFocusRequest = req => {
    if (onPage || !req || Date.now() - req.at > 15000) return;
    goPending = { id: req.id, until: Date.now() + 4000 };
    goToTask(req.id);
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[FOCUS_KEY]) takeFocusRequest(changes[FOCUS_KEY].newValue);
    if (changes[TaskTimers.SETTINGS_KEY]) {
      settings = TaskTimers.normSettings(changes[TaskTimers.SETTINGS_KEY].newValue);
      if (parsedQ) searchSig = JSON.stringify([query, settings.searchWords, settings.searchMark]);
      redraw();
    }
  });

  // ---------------- auto-hide / pinned ----------------
  let edge = TasksEdge.normalize();
  function drawDockBtn() {
    const b = $("dockBtn");
    b.hidden = inTab || (!onPage && !edge.on);
    b.textContent = onPage ? "📌 Pin" : "Unpin";
    b.title = onPage ? "Keep Tasks open, in the side panel" : "Close the side panel and use the auto-hide tab at the edge of the page";
  }
  $("dockBtn").onclick = () => {
    if (!onPage) { window.close(); return; }
    chrome.sidePanel.open({ windowId: winId })   // straight from the click, or Chrome refuses it
      .then(() => tellPage({ type: inModal ? TasksModal.MSG.CLOSE : TasksEdge.MSG.HIDE }), err => toast("Couldn't pin: " + err.message));
  };
  const tellPage = msg => { if (ownTabId !== null) chrome.tabs.sendMessage(ownTabId, msg, { frameId: 0 }).catch(() => {}); };

  // Tells the page when hiding would interrupt something: a drag, an open menu or dialog, or typing.
  // An empty box you clicked only counts for a moment, so the panel doesn't stay open after adding a task.
  const TYPING_GRACE_MS = 2500;
  function watchBusy() {
    let last = false, usedAt = 0;
    for (const ev of ["keydown", "pointerdown"]) document.addEventListener(ev, () => { usedAt = Date.now(); }, true);
    const isBusy = () => {
      if (dragId) return true;
      if (!document.hasFocus()) return false;    // clicked back on the page: free to hide, what was typed is kept
      if (!$("menu").hidden || document.querySelector("dialog[open]")) return true;
      const a = document.activeElement;
      if (a && a.isContentEditable) return true;
      return !!a && a.tagName === "TEXTAREA" && (!!a.value.trim() || Date.now() - usedAt < TYPING_GRACE_MS);
    };
    setInterval(() => { const b = isBusy(); if (b !== last) { last = b; tellPage({ type: TasksEdge.MSG.BUSY, busy: b }); } }, 150);
  }

  // The docked side panel: pages in this window take their tab away while it is open (while this stays connected).
  function announceDock() {
    const ports = new Map();                     // tab id -> port
    const connect = id => {
      if (ports.has(id)) return;
      const port = chrome.tabs.connect(id, { name: TasksEdge.DOCK_PORT, frameId: 0 });
      ports.set(id, port);
      port.onDisconnect.addListener(() => { void chrome.runtime.lastError; ports.delete(id); });   // left the page, or no tab script there
    };
    chrome.tabs.onActivated.addListener(info => { if (info.windowId === winId) connect(info.tabId); });
    chrome.tabs.onUpdated.addListener((id, change, tab) => { if (change.status === "complete" && tab.active && tab.windowId === winId) connect(id); });
    chrome.tabs.query({ active: true, windowId: winId }).then(([tab]) => tab && connect(tab.id));
  }
  TasksEdge.onChange(s => { edge = s; drawDockBtn(); });

  // ---------------- pop-up over the page ----------------
  let modal = TasksModal.normalize();
  const closeModal = () => tellPage({ type: TasksModal.MSG.CLOSE });
  function drawModalKeys() {
    $("helpModalKeys").textContent = TasksModal.label(modal);
    $("closeBtn").title = `Close (Esc, or ${TasksModal.label(modal)})`;
  }
  // In the pop-up the keys come here, not to the page: the same shortcut and Esc close it.
  function watchModal() {
    $("closeBtn").hidden = false;
    $("closeBtn").onclick = closeModal;
    const chord = TasksModal.createChord(() => modal);
    let holdTimer = 0;
    const run = (r, e) => {
      if (!r) return;
      if (r.consume && e) e.preventDefault();
      if (r.action === "arm") { clearTimeout(holdTimer); holdTimer = setTimeout(() => run(chord.tick(performance.now())), modal.holdDelayMs); }
      else if (r.action === "toggle" || r.action === "show") closeModal();
    };
    // Esc closes it unless it first closes a menu or a dialog, or leaves a text box that has text in it
    let escOwned = false;
    document.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        const a = document.activeElement;
        const typing = !!a && ((a.tagName === "TEXTAREA" || a.tagName === "INPUT") && !!a.value.trim() || a.isContentEditable);
        escOwned = typing || !$("menu").hidden || !!document.querySelector("dialog[open]");
        return;
      }
      run(chord.down(e, performance.now()), e);
    }, true);
    document.addEventListener("keydown", e => {
      if (e.key !== "Escape" || e.repeat) return;
      if (e.defaultPrevented) return;            // the new-task box or a menu used it
      if (escOwned) {
        const a = document.activeElement;
        if ($("menu").hidden && !document.querySelector("dialog[open]") && a && (a.tagName === "TEXTAREA" || a.tagName === "INPUT")) a.blur();
        return;
      }
      if (modal.closeOnEsc) { e.preventDefault(); closeModal(); }
    });
    document.addEventListener("keyup", e => run(chord.up(e, performance.now()), e), true);
    document.addEventListener("pointerdown", () => chord.pointer(), true);
    addEventListener("blur", () => { clearTimeout(holdTimer); chord.blur(); });
  }
  // The page says it opened the pop-up for typing: take the keyboard (the selected task, else the add box).
  // Listening from the start: the page says so as soon as this frame has loaded, before the tasks are read.
  if (inModal) addEventListener("message", e => {
    if (e.source !== parent || !e.data || e.data.type !== TasksModal.MSG.OPENED || !e.data.focus) return;
    const row = focusId && rowOf(focusId);
    if (row) row.focus(); else $("newTitle").focus();
  });
  TasksModal.onChange(s => { modal = s; drawModalKeys(); });

  // ---------------- page variables ----------------
  // Asks the background to read the open tabs again; resolves when done, or after ms.
  function readVars(ms = 4000) {
    return Promise.race([
      chrome.runtime.sendMessage({ type: PageVars.MSG.REFRESH }).catch(() => {}),
      new Promise(r => setTimeout(r, ms))
    ]);
  }
  // Does any task use a page variable / a date-time variable? Asked every few seconds, so worked out once per copy of the tasks.
  const perDoc = fn => { let seen = null, val = false; return () => { if (seen !== doc) { seen = doc; val = fn(); } return val; }; };
  const usesVars = perDoc(() => {
    const look = list => list.some(n => PageVars.hasVars(n.title) || look(n.children));
    return look(doc.tasks);
  });
  // While this view is on screen and a task uses a variable, keep the values fresh (pages change without reloading).
  let pollTimer = 0;
  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => { if (document.visibilityState === "visible" && pvars.vars.length && usesVars()) readVars(); }, pvars.read.pollSec * 1000);
  }
  startPolling();
  // A confirmed value goes back to unconfirmed when it gets too old: redraw then.
  let expiryTimer = 0, confirmSig = "";
  function takeConfirm(c) {
    vconfirm = c || { at: 0, ids: {} };
    const live = vconfirm.at && Date.now() - vconfirm.at <= pvars.read.liveForSec * 1000;
    const sig = JSON.stringify([live ? vconfirm.ids : {}, pvars.vars.map(v => v.value)]);
    if (sig !== confirmSig) { confirmSig = sig; redraw(); if ($("varDialog").open && !(document.activeElement && document.activeElement.closest && document.activeElement.closest(".pe"))) drawVarDialog(); }
    clearTimeout(expiryTimer);
    if (live) expiryTimer = setTimeout(() => takeConfirm(vconfirm), vconfirm.at + pvars.read.liveForSec * 1000 - Date.now() + 1);
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes[PageVars.CONFIRM_KEY]) takeConfirm(changes[PageVars.CONFIRM_KEY].newValue);
  });
  addEventListener("focus", () => { if (pvars.vars.length && usesVars()) readVars(); });
  // Built-in date / time variables: redraw when the minute changes, if a task uses one.
  let shownMinute = Math.floor(Date.now() / 60000);
  const usesClock = perDoc(() => { const look = list => list.some(n => PageVars.usesClock(n.title) || look(n.children)); return look(doc.tasks); });
  setInterval(() => {
    const m = Math.floor(Date.now() / 60000);
    if (m === shownMinute) return;
    shownMinute = m;
    if (usesClock()) redraw();
    if ($("varDialog").open) drawClock();
  }, 2000);
  PageVars.onChange(s => {
    const pollWas = pvars.read.pollSec;
    pvars = s; redraw();
    confirmSig = JSON.stringify([vconfirm.ids, pvars.vars.map(v => v.value)]);
    if (s.read.pollSec !== pollWas) startPolling();
    // don't rebuild the dialog under someone typing in a part editor
    if ($("varDialog").open && !(document.activeElement && document.activeElement.closest && document.activeElement.closest(".pe"))) drawVarDialog();
  });

  // The built-in ones, with today's values, and their default formats and time zone.
  const CLOCK_EXAMPLES = ["DATE", "TIME", "NOW", "NOW:YYYY-MM-DD hh:mm A", "DATE:YYYY-MM-DD", "DATE:dddd, MMMM D", "DATE+1", "NOW @PH"];
  function drawClock() {
    const ul = $("clockList");
    ul.replaceChildren();
    for (const ex of CLOCK_EXAMPLES) {
      const seg = PageVars.segments(`{{${ex}}}`, pvars)[0];
      const li = el("li");
      const nm = el("button", "vname", `{{${ex}}}`);
      nm.title = PageVars.describeClock(seg, pvars.clock) + "\nClick to copy it, to paste into a task";
      nm.onclick = async () => {
        await navigator.clipboard.writeText(`{{${ex}}}`).catch(() => copyOldWay(`{{${ex}}}`));
        toast(`Copied {{${ex}}}: paste it into a task`);
      };
      li.append(nm, el("span", "cval", seg.value || ""));
      ul.append(li);
    }
  }
  function drawClockSettings() {
    const c = pvars.clock, zs = $("clockZone");
    zs.replaceChildren(...PageVars.ZONES.map(z => Object.assign(el("option", "", z.label), { value: z.id })));
    if (!PageVars.ZONES.some(z => z.id === c.zone)) zs.append(Object.assign(el("option", "", c.zone), { value: c.zone }));
    zs.value = c.zone;
    for (const k of ["date", "time", "now"]) $("clockFmt_" + k).value = c[k];
  }
  async function saveClock() {
    const clock = { zone: $("clockZone").value };
    for (const k of ["date", "time", "now"]) clock[k] = $("clockFmt_" + k).value.trim() || PageVars.CLOCK_DEFAULTS[k];
    await PageVars.mutate(s => { s.clock = PageVars.normClock(clock); });
    toast("Saved the date and time settings.");
  }
  // Reading the page: every timing and rule is a setting (PageVars.READ_DEFAULTS has the defaults).
  const READ_NUMS = ["liveForSec", "pollSec", "settleMs", "settleMaxMs", "copyWaitMs"];
  function drawReadSettings() {
    const r = pvars.read;
    $("readSource").value = r.source;
    $("readVisible").checked = r.visibleOnly;
    $("readShowOld").checked = r.showOld;
    for (const k of READ_NUMS) {
      const i = $("read_" + k);
      i.value = r[k];
      [i.min, i.max] = PageVars.READ_LIMITS[k];
    }
  }
  async function saveRead() {
    const read = { source: $("readSource").value, visibleOnly: $("readVisible").checked, showOld: $("readShowOld").checked };
    for (const k of READ_NUMS) read[k] = Number($("read_" + k).value);
    await PageVars.mutate(s => { s.read = PageVars.normRead(read); });
    drawReadSettings();
    toast("Saved how pages are read.");
  }
  ["readSource", "readVisible", "readShowOld", ...READ_NUMS.map(k => "read_" + k)].forEach(id => { $(id).onchange = saveRead; });
  $("readReset").onclick = async () => { await PageVars.mutate(s => { s.read = PageVars.normRead(); }); drawReadSettings(); toast("Back to the safe settings for reading pages."); };
  $("clockZone").onchange = saveClock;
  ["date", "time", "now"].forEach(k => { $("clockFmt_" + k).onchange = saveClock; });
  $("clockReset").onclick = async () => { await PageVars.mutate(s => { s.clock = PageVars.normClock(); }); drawClockSettings(); toast("Back to the usual formats, US Eastern time."); };

  let openPart = "", partTimer = 0;               // the variable whose part editor is open in {{ }}
  function drawVarDialog() {
    drawClock();
    const ul = $("varList");
    ul.replaceChildren();
    if (!pvars.vars.length) {
      ul.append(el("li", "empty", "None yet. On any web page, right-click the value you want (a WO number, a name, a status) → Save as a {{variable}} for Tasks…"));
      return;
    }
    const now = new Date();
    for (const v of pvars.vars) {
      let st = PageVars.state(v, vstore());
      if (st === "old" && !pvars.read.showOld) st = "unconfirmed";
      const li = el("li");
      const main = el("div", "vmain");
      const nm = el("button", "vname", `{{${v.name}}}`);
      nm.title = "Copy {{" + v.name + "}} to paste into a task";
      nm.onclick = async () => {
        await navigator.clipboard.writeText(`{{${v.name}}}`).catch(() => copyOldWay(`{{${v.name}}}`));
        toast(`Copied {{${v.name}}}: paste it into a task`);
      };
      const shownPart = v.part && v.value ? PageVars.applyPart(v.value, v.part) : null;
      const val = el("div", "vval " + st, st === "none" ? "No value yet" : st === "unconfirmed" ? `Not confirmed on the page you're on (last seen: ${v.value})`
        : shownPart ? (shownPart.text || "(the part isn't in the value now)") : v.value);
      if (shownPart) val.title = `Part: ${v.part}\nWhole value: ${v.value}`;
      const where = v.seenTitle || v.title || v.host;
      const info = el("div", "vinfo", st === "live" ? `Live from ${where}` :
        st === "old" || st === "unconfirmed" ? `Last seen ${PageVars.ago(v.seenAt, now)} on ${where}` + (v.blocked ? ` · Chrome doesn't let me read ${v.host}` : " · page not open") :
        `From ${v.title || v.host}` + (v.blocked ? ` · Chrome doesn't let me read ${v.host}` : ""));
      info.title = v.url;
      main.append(nm, val, info);
      if (v.part) main.append(el("div", "vinfo", "Takes only: " + v.part));
      if (openPart === v.id) {
        const ed = PageVars.partEditor(document, v.value, v.part, spec => {
          clearTimeout(partTimer);
          partTimer = setTimeout(() => PageVars.mutate(s => { const x = PageVars.byId(s, v.id); if (!x || x.part === spec) return false; x.part = spec; }), 500);
        });
        main.append(ed.el);
      }
      const btns = el("div", "vbtns");
      const b = (label, tip, fn, cls = "small") => { const x = el("button", cls, label); x.title = tip; x.onclick = fn; btns.append(x); };
      if (v.blocked) b("Allow", `Let the extension read ${v.host} so this stays up to date`, () => allowSite(v), "small allow");
      b(openPart === v.id ? "Done" : "Part…", "Keep only part of the value: text between two words, word number N, characters, or a pattern", () => { openPart = openPart === v.id ? "" : v.id; drawVarDialog(); });
      b("Open page", "Open the page it was saved from: " + v.url, () => openUrl(v.url));
      b("Rename", "Rename it; tasks and templates that use it are updated too", () => renameVar(v));
      b("Delete", "Delete it; tasks that use it show {{" + v.name + "}} again", () => deleteVar(v));
      li.append(main, btns);
      ul.append(li);
    }
  }
  async function openVarDialog() {
    pvars = await PageVars.load();
    drawVarDialog();
    drawClockSettings();
    drawReadSettings();
    $("varDialog").showModal();
    readVars();
  }
  async function allowSite(v) {
    const ok = await chrome.permissions.request({ origins: [PageVars.sitePattern(v.url)] }).catch(() => false);
    toast(ok ? `Allowed ${v.host}. Reading it now.` : `Not allowed: {{${v.name}}} keeps its last value.`);
    if (ok) readVars();
  }
  async function renameVar(v) {
    const name = prompt(`New name for {{${v.name}}}`, v.name);
    if (name === null || PageVars.same(name, v.name) && PageVars.cleanName(name) === v.name) return;
    let out = null;
    await PageVars.mutate(s => { out = PageVars.rename(s, v.id, name); return out.ok; });
    if (!out || !out.ok) { alert((out && out.error) || "Couldn't rename it."); return; }
    const r = out;
    let tasks = 0, steps = 0;
    await save(d => { tasks = PageVars.renameInTree(d.tasks, r.old, r.name); });
    await TaskTemplates.mutate(d => { steps = PageVars.renameInTree(d.templates, r.old, r.name); });
    if (archInfo.count) await TaskStore.mutateArchive(a => { tasks += PageVars.renameInTree(a.tasks, r.old, r.name); });
    toast(`Renamed to {{${r.name}}}` + (tasks || steps ? `; updated ${tasks} task${tasks === 1 ? "" : "s"}` + (steps ? ` and ${steps} template step${steps === 1 ? "" : "s"}` : "") : ""));
  }
  async function deleteVar(v) {
    if (!confirm(`Delete {{${v.name}}}? Tasks that use it will show {{${v.name}}} again until you save one with that name.`)) return;
    await PageVars.mutate(s => !!PageVars.remove(s, v.id));
    toast(`Deleted {{${v.name}}}`);
  }
  $("varBtn").onclick = openVarDialog;
  $("varClose").onclick = () => $("varDialog").close();
  $("varRefresh").onclick = async () => { await readVars(); toast("Read the open tabs again."); };

  // ---------------- archive: closed tasks from long ago ----------------
  // Only its size is known up front (a small key); the tasks themselves are read when you open it.
  let archInfo = { count: 0 };
  let arch = null, archLimit = 0;
  const ARCH_PAGE = 100;                         // archived tasks listed at a time in the dialog
  function drawArchLine(show) {
    $("archLine").hidden = !show || !archInfo.count;
    const days = settings.archiveDays;
    $("archCount").textContent = `${archInfo.count} archived` + (days ? ` (closed more than ${days} day${days === 1 ? "" : "s"} ago)` : "");
  }
  const flat = n => [n.title, ...n.children.map(flat)].join("\n").toLowerCase();
  function drawArchive() {
    const ul = $("archList"), q = $("archSearch").value.trim().toLowerCase();
    ul.replaceChildren();
    if (!arch) { ul.append(el("li", "empty", "Reading the archive…")); return; }
    const hits = q ? arch.tasks.filter(n => flat(n).includes(q)) : arch.tasks;
    for (const n of hits.slice(0, archLimit)) {
      const li = el("li", n.cancelled ? "na" : "done"), main = el("div", "amain");
      main.append(titleInto(el("div", "atitle"), n.title));
      const when = TaskStore.closedAt(n), under = TaskStore.countUnder(n);
      main.append(el("div", "ainfo", (n.cancelled ? "N/A" : "Done") + (when ? " " + new Date(when).toLocaleDateString() : "") + (under ? ` · ${under} sub-task${under > 1 ? "s" : ""}` : "")));
      const copyB = el("button", "", "Copy");
      copyB.title = "Copy it and everything under it";
      copyB.onclick = async () => {
        const text = TaskStore.outlineText(n, settings.copyMarks);
        await navigator.clipboard.writeText(text).catch(() => copyOldWay(text));
        toast(`Copied "${short(n.title.split("\n")[0])}"`);
      };
      const back = el("button", "", "Put back");
      back.title = "Back into the Closed list (open it again from there)";
      back.onclick = async () => {
        let node = null;
        await TaskStore.mutateArchive(a => { node = TaskStore.unarchive({ tasks: [] }, a, n.id); });
        if (node) await save(d => { if (!TaskStore.find(d, node.id)) d.tasks.push(node); });
        arch = await TaskStore.loadArchive();
        drawArchive();
        if (node) toast(`Put "${short(node.title.split("\n")[0])}" back in Closed`);
      };
      li.append(main, copyB, back);
      ul.append(li);
    }
    if (!hits.length) ul.append(el("li", "empty", q ? "Nothing archived matches." : "The archive is empty."));
    $("archShown").textContent = hits.length ? `${Math.min(archLimit, hits.length)} of ${hits.length}` : "";
    $("archMore").hidden = hits.length <= archLimit;
  }
  async function openArchive() {
    arch = null; archLimit = ARCH_PAGE;
    $("archSearch").value = parsedQ ? query.trim() : "";      // searching the list: the archive opens with the same words
    $("archHint").textContent = settings.archiveDays
      ? `Closed tasks move here ${settings.archiveDays} day${settings.archiveDays === 1 ? "" : "s"} after they were closed, so the list stays quick. Nothing is deleted. Change it in ⚙ Settings.`
      : "Archiving is off in ⚙ Settings; these were archived before.";
    drawArchive();
    $("archDialog").showModal();
    const a = await TaskStore.loadArchive();
    TaskStore.cleanArchive(doc, a);
    arch = a;
    drawArchive();
    $("archSearch").focus();
  }
  $("archOpen").onclick = openArchive;
  $("archClose").onclick = () => $("archDialog").close();
  $("archMore").onclick = () => { archLimit += ARCH_PAGE; drawArchive(); };
  $("archSearch").oninput = () => { archLimit = ARCH_PAGE; drawArchive(); };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[TaskStore.ARCHIVE_INFO_KEY]) return;
    archInfo = TaskStore.normArchiveInfo(changes[TaskStore.ARCHIVE_INFO_KEY].newValue);
    redraw();
  });

  // ---- the search box ----
  $("search").oninput = () => {
    clearTimeout(searchTimer);
    if (!$("search").value) return applySearch();           // cleared (also the box's own ×): at once
    searchTimer = setTimeout(applySearch, settings.searchDelayMs);
  };
  $("search").onkeydown = e => {
    if (e.key === "Escape" && $("search").value) {           // clears the search (in the pop-up it doesn't close it)
      e.preventDefault();
      $("search").value = "";
      applySearch();
      const r = focusId && rowOf(focusId);
      if (r) r.focus();
    } else if (e.key === "Enter" || e.key === "ArrowDown") {  // to the first match
      e.preventDefault();
      applySearch();
      const first = mode === "next" ? document.querySelector("#nextList .ntitle") : visibleRows()[0];
      if (first) { first.focus(); first.scrollIntoView({ block: "nearest" }); }
    }
  };
  // The shortcut (Settings, Ctrl+F at first) puts the cursor in the box, from anywhere in Tasks.
  document.addEventListener("keydown", e => {
    if (e.defaultPrevented || !settings.searchOn || !TaskSearch.keyMatches(e, settings.searchKey)) return;
    if (document.querySelector("dialog[open]")) return;
    const typing = e.target.closest && e.target.closest("textarea,input,[contenteditable=true]");
    if (typing && typing !== $("search") && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) return;  // a plain key like "/" is just typed
    e.preventDefault();
    hideMenu();
    $("search").focus();
    $("search").select();
  });
  // Settings: a shortcut box takes the keys pressed, like Ctrl+F or Ctrl+Space (Backspace or Delete: no shortcut).
  const keyBox = box => box.onkeydown = e => {
    if (e.key === "Tab") return;
    e.preventDefault();
    if (e.key === "Backspace" || e.key === "Delete") { box.value = ""; return; }
    if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return;
    const named = e.key.length === 1 && e.key !== " " && !/[a-z0-9]/i.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey;
    const key = e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key;
    box.value = named ? e.key : [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Meta", key].filter(Boolean).join("+");
  };
  keyBox($("setSearchKey"));
  keyBox($("setFoldKey"));

  TaskStore.onChange(takeSaved);
  (async () => {
    // everything the first drawing needs, read at once (one after another, the reads added up before anything showed)
    const [pv, vc, st, d, tasks, ai] = await Promise.all([PageVars.load(), PageVars.loadConfirm(), TaskTimers.loadSettings(),
      chrome.storage.local.get("tasksShowDone"), TaskStore.load(), TaskStore.loadArchiveInfo()]);
    pvars = pv; vconfirm = vc; settings = st; archInfo = ai;
    startPolling();
    if (d.tasksShowDone === false) showDone = false;
    render(tasks);
    edge = await TasksEdge.load();
    modal = await TasksModal.load();
    drawDockBtn();
    drawModalKeys();
    showShortcut();
    if (!onPage) $("newTitle").focus();
    await watchPage();
    if (inEdge) watchBusy(); else if (inModal) watchModal(); else if (!inTab) announceDock();
    takeFocusRequest((await chrome.storage.local.get(FOCUS_KEY))[FOCUS_KEY]);
  })();
})();
