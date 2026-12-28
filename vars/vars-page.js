// Page variables: the page side. Runs in web pages (isolated world): as a content script on the work sites,
// and injected by vars-background.js elsewhere (after vars-core.js). Defines window.__pageVars:
//   save(names, fromSelection) -> the element you right-clicked (or highlighted, or click now), a way to find it again,
//                                 and the name you give it; null when you cancel.
//   readAll(specs)             -> { [id]: { value, how } } for the variables found on this page.
//   toast(text)                -> a short message at the bottom of the page.
// Finding an element again: a CSS path per document / shadow root (stable ids and attributes first, then
// tag:nth-of-type steps), checked against the caption next to it; the caption alone is the fallback.
(() => {
  // a copy from before an extension update stays in the page: replace it, don't keep it
  const VER = (() => { try { return chrome.runtime.getManifest().version; } catch { return ""; } })();
  if (window.__pageVars && window.__pageVars.v === VER) return;
  try { if (window.__pageVars && window.__pageVars.stop) window.__pageVars.stop(); } catch {}
  const Z = 2147483647;
  let lastRight = null, lastRightAt = 0;
  // remember what was right-clicked, so the menu item knows the element (composedPath reaches into shadow DOM)
  document.addEventListener("contextmenu", e => {
    const p = e.composedPath ? e.composedPath() : [];
    lastRight = p.find(n => n && n.nodeType === 1) || e.target;
    lastRightAt = Date.now();
  }, true);

  const norm = s => String(s ?? "").replace(/[\u00a0\s]+/g, " ").trim();
  const capKey = s => norm(s).replace(/[:：#*]+$/, "").trim().toLowerCase();
  const shadowOf = el => {
    try { if (chrome.dom && chrome.dom.openOrClosedShadowRoot) return chrome.dom.openOrClosedShadowRoot(el); } catch {}
    return el.shadowRoot || null;
  };
  const isRoot = n => n && (n.nodeType === 9 || n.nodeType === 11);

  // ---------------- reading ----------------
  function valueOf(el) {
    if (!el) return "";
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return norm(el.value);
    if (tag === "SELECT") { const o = el.selectedOptions && el.selectedOptions[0]; return norm(o ? o.textContent : el.value); }
    return norm(el.innerText !== undefined && el.innerText !== "" ? el.innerText : el.textContent);
  }

  // ---------------- a way back to an element ----------------
  const unstable = s => !s || s.length > 60 || /\d{4,}/.test(s) || /^(ember|ext-|j_id|react|uid|:r|mui-|radix-|headlessui|yui|gwt)/i.test(s) || /[0-9a-f]{8}-[0-9a-f]{4}/i.test(s);
  const ATTRS = ["data-testid", "data-test-id", "data-test", "data-qa", "data-field", "data-field-name", "data-target-selection-name", "field-label", "name", "aria-label", "itemprop"];
  const unique = (root, sel, el) => { try { const all = root.querySelectorAll(sel); return all.length === 1 && all[0] === el; } catch { return false; } };

  // A selector that names el by itself (a stable id or attribute), or "".
  function anchorOf(el, root) {
    const tag = el.tagName.toLowerCase();
    if (el.id && !unstable(el.id)) { const s = "#" + CSS.escape(el.id); if (unique(root, s, el)) return s; }
    for (const a of ATTRS) {
      const v = el.getAttribute && el.getAttribute(a);
      if (!v || unstable(v) || v.length > 60) continue;
      const s = `${tag}[${a}="${CSS.escape(v)}"]`;
      if (unique(root, s, el)) return s;
    }
    return "";
  }

  // A selector for el inside root (a document or shadow root); strong when it starts at a stable id or attribute.
  function selectorIn(el, root) {
    const own = anchorOf(el, root);
    if (own) return { sel: own, strong: true };
    const steps = [];
    let cur = el, strong = false;
    while (cur && cur.nodeType === 1 && cur !== root) {
      if (cur !== el) {
        const a = anchorOf(cur, root);
        if (a) { steps.unshift(a); strong = true; break; }
      }
      const tag = cur.tagName.toLowerCase();
      const parent = cur.parentNode;
      const same = parent && parent.children ? [...parent.children].filter(c => c.tagName === cur.tagName) : [cur];
      steps.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(cur) + 1})` : tag);
      if (!parent || isRoot(parent)) break;
      cur = parent;
    }
    const sel = steps.join(" > ");
    return { sel, strong: strong && unique(root, sel, el) };
  }

  // One selector per document / shadow root, outermost first.
  function chainOf(el) {
    const chain = [];
    let cur = el, strong = true;
    while (cur) {
      const root = cur.getRootNode ? cur.getRootNode() : document;
      const s = selectorIn(cur, root);
      chain.unshift(s.sel);
      strong = strong && s.strong;
      cur = root && root.nodeType === 11 && root.host ? root.host : null;
    }
    return { chain, strong };
  }
  // Shown on the page (not display:none / visibility:hidden, here or above). Salesforce keeps earlier records on the
  // page, hidden, after you open another one; those must never be read.
  function isShown(el) {
    if (!el || !el.isConnected) return false;
    if (el.checkVisibility) return el.checkVisibility({ visibilityProperty: true });
    return el.getClientRects().length > 0;
  }
  function resolve(chain, visibleOnly = false) {
    let root = document, el = null;
    for (let i = 0; i < chain.length; i++) {
      let all;
      try { all = [...root.querySelectorAll(chain[i])]; } catch { return null; }
      const last = i === chain.length - 1;
      el = all.find(e => (!visibleOnly || isShown(e)) && (last || shadowOf(e))) || null;
      if (!el) return null;
      if (!last) root = shadowOf(el);
    }
    return el;
  }

  // The caption of an element: "WO #" next to "12345". how says where it sits.
  // a caption is a little bit of text, not a whole block of the page
  const shortText = n => { const t = n && n.querySelectorAll("*").length <= 2 ? norm(n.textContent) : ""; return t && t.length <= 40 ? t : ""; };
  function captionOf(el) {
    const own = valueOf(el);
    const ok = t => t && t !== own && !/^\d+$/.test(t);
    const aria = norm(el.getAttribute && el.getAttribute("aria-label"));
    if (ok(aria) && aria.length <= 40) return { label: aria, how: "aria" };
    if (el.id) {
      try {
        const l = el.getRootNode().querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (ok(shortText(l))) return { label: shortText(l), how: "for" };
      } catch {}
    }
    const prev = el.previousElementSibling;
    if (ok(shortText(prev))) return { label: shortText(prev), how: "prev" };
    const up = el.parentElement, upPrev = up && up.previousElementSibling;
    if (up && up.children.length === 1 && ok(shortText(upPrev))) return { label: shortText(upPrev), how: "parentPrev" };
    // a table cell: the column's header
    const td = el.closest && el.closest("td");
    const table = td && td.closest("table");
    if (table) {
      const head = table.querySelector("thead tr") || table.querySelector("tr");
      const cell = head && head.children[td.cellIndex];
      if (cell && cell !== td && ok(shortText(cell))) return { label: shortText(cell), how: "column" };
    }
    return { label: "", how: "" };
  }

  // Finds a value by its caption alone (when the page's layout changed).
  function byCaption(label, how, visibleOnly = false) {
    const want = capKey(label);
    if (!want) return null;
    const ok = e => !visibleOnly || isShown(e);
    if (how === "aria") {
      for (const e of document.querySelectorAll("[aria-label]")) if (capKey(e.getAttribute("aria-label")) === want && valueOf(e) && ok(e)) return e;
      return null;
    }
    const all = document.body ? document.body.querySelectorAll("*") : [];
    let seen = 0;
    for (const e of all) {
      if (++seen > 20000) break;
      if (e.children.length > 2 || capKey(e.textContent) !== want || !ok(e)) continue;
      let target = null;
      if (how === "for" && e.tagName === "LABEL" && e.htmlFor) target = document.getElementById(e.htmlFor);
      else if (how === "prev") target = e.nextElementSibling;
      else if (how === "parentPrev") { const n = e.nextElementSibling; target = n && (n.children.length === 1 ? n.children[0] : n); }
      else if (how === "column") {
        const table = e.closest("table"), i = e.cellIndex;
        const row = table && [...table.querySelectorAll("tbody tr")].find(r => r.children[i] && valueOf(r.children[i]));
        target = row ? row.children[i] : null;
      }
      if (target && valueOf(target) && ok(target)) return target;
    }
    return null;
  }

  function read(spec) {
    const el = resolve(spec.chain || [], spec.visibleOnly);
    if (el) {
      const val = valueOf(el);
      const capOk = !spec.label || capKey(captionOf(el).label) === capKey(spec.label);
      if (val && capOk && (spec.loose || spec.strong || spec.label)) return { value: val, how: "path" };
    }
    if (spec.label) {
      const t = byCaption(spec.label, spec.labelHow, spec.visibleOnly);
      if (t) return { value: valueOf(t), how: "caption" };
    }
    return null;
  }
  function readNow(specs) {
    const out = {};
    for (const s of specs || []) {
      try { const r = read(s); if (r && r.value) out[s.id] = { value: r.value, how: r.how, url: location.href, title: document.title }; } catch {}
    }
    return out;
  }

  // ---------------- noticing changes (single-page apps change records without loading a page) ----------------
  let changedAt = 0, urlAt = 0, lastUrl = location.href;
  let watch = null;                              // { specs, opts, sent } from the last read the background asked for
  let watchTimer = 0;
  const quietFor = () => Date.now() - Math.max(changedAt, urlAt);
  const tell = msg => { try { chrome.runtime.sendMessage(msg).catch(() => {}); } catch { stopWatching(); } };   // extension reloaded: stop
  function urlCheck() {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    urlAt = Date.now();
    if (watch) tell({ type: PageVars.MSG.CHANGED, url: location.href, urlChanged: true });
  }
  function noteChange() {
    changedAt = Date.now();
    urlCheck();
    if (!watch || watchTimer) return;
    watchTimer = setTimeout(checkWatch, watch.opts.settleMs || 0);
  }
  // A while after a change: if what the background watches now reads differently, say so (it then reads again).
  // On a page that never goes quiet, the new reading must come out the same twice in a row first.
  function checkWatch() {
    watchTimer = 0;
    if (!watch) return;
    const now = JSON.stringify(Object.fromEntries(Object.entries(readNow(watch.specs)).map(([k, v]) => [k, v.value])));
    const quiet = quietFor() >= (watch.opts.settleMs || 0);
    if (now !== watch.sent && (quiet || now === watch.pending)) {
      watch.sent = now; watch.pending = "";
      tell({ type: PageVars.MSG.CHANGED, url: location.href, urlChanged: false });
      return;
    }
    watch.pending = now === watch.sent ? "" : now;
    if (!quiet || watch.pending) watchTimer = setTimeout(checkWatch, watch.opts.settleMs || 0);
  }
  const observer = new MutationObserver(noteChange);
  const startWatching = () => {
    try { observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "hidden", "aria-hidden", "value"] }); } catch {}
  };
  function stopWatching() { observer.disconnect(); watch = null; }
  startWatching();
  ["input", "change", "popstate", "hashchange"].forEach(t => addEventListener(t, noteChange, true));
  try { if (window.navigation) window.navigation.addEventListener("currententrychange", noteChange); } catch {}

  // Reads after the page has been quiet for opts.settleMs (at most opts.settleMaxMs), so a record that is still
  // being swapped in is never read half-way. { values, url, title, unsettled }: unsettled = it didn't settle, or the
  // address changed during the read; then nothing it read counts.
  async function readAll(specs, opts = {}) {
    const settle = Math.max(0, opts.settleMs || 0), max = Math.max(settle, opts.settleMaxMs || 0), t0 = Date.now();
    urlCheck();
    const wait = ms => new Promise(r => setTimeout(r, Math.max(1, ms)));
    const same = (a, b) => JSON.stringify(Object.entries(a).map(([k, v]) => [k, v.value])) === JSON.stringify(Object.entries(b).map(([k, v]) => [k, v.value]));
    // quiet for settleMs, or (a page that never goes quiet: a ticking clock, a spinner) two reads settleMs apart agree,
    // with the address unchanged for settleMs; at most settleMaxMs
    let values = null, url = location.href, prev = null, prevUrl = "";
    for (;;) {
      urlCheck();
      url = location.href;
      if (quietFor() >= settle) { values = readNow(specs); break; }
      const cur = readNow(specs);
      if (prev && prevUrl === url && Date.now() - urlAt >= settle && same(prev, cur)) { values = cur; break; }
      prev = cur; prevUrl = url;
      const left = max - (Date.now() - t0);
      if (left <= 0) break;
      await wait(Math.min(settle, left));
    }
    urlCheck();
    if (!values || location.href !== url) return { values: {}, url: location.href, title: document.title, unsettled: true };
    if (opts.watch) watch = { specs, opts, sent: JSON.stringify(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.value]))) };
    return { values, url, title: document.title, unsettled: false };
  }

  // ---------------- on-page UI (in a shadow root, so the page's styles don't touch it) ----------------
  const CSS_UI = `
    :host{all:initial}
    .hl{position:fixed;pointer-events:none;border:2px solid #0f548c;background:rgba(15,84,140,.12);border-radius:3px;z-index:${Z};transition:all .05s}
    .bar,.box,.toast{position:fixed;left:50%;transform:translateX(-50%);font:13px system-ui,sans-serif;color:#222;background:#fff;
      border:1px solid #bbb;border-radius:6px;box-shadow:0 6px 24px rgba(0,0,0,.28);z-index:${Z}}
    .bar{top:12px;padding:7px 12px;background:#0f548c;color:#fff;border-color:#0f548c}
    .box{bottom:24px;padding:12px 14px;width:min(380px,92vw)}
    .box h3{margin:0 0 6px;font-size:14px}
    .val{background:#f3f6f9;border:1px solid #dde4ea;border-radius:4px;padding:5px 7px;margin:4px 0 8px;max-height:60px;overflow:auto;word-break:break-word}
    .val.empty{color:#8a6100;background:#fff8e6;border-color:#f0dca8}
    label{display:block;font-size:12px;color:#555}
    input{box-sizing:border-box;width:100%;font:13px system-ui,sans-serif;padding:5px 7px;border:1px solid #bbb;border-radius:3px;margin-top:3px}
    input:focus{outline:2px solid #0f548c;outline-offset:-1px;border-color:#0f548c}
    .hint{font-size:11.5px;color:#666;margin-top:6px}
    .warn{font-size:11.5px;color:#8a6100;margin-top:4px}
    .err{font-size:11.5px;color:#b71c1c;margin-top:4px}
    .btns{display:flex;gap:6px;margin-top:10px}
    .btns .grow{flex:1}
    button{font:12px system-ui,sans-serif;padding:4px 10px;cursor:pointer;border:1px solid #bbb;background:#f3f3f3;border-radius:3px;color:#222}
    button.primary{background:#0f548c;color:#fff;border-color:#0f548c}
    .toast{bottom:24px;padding:8px 12px;background:#333;color:#fff;border-color:#333}
    .pe{margin-top:8px;padding:6px 8px;border:1px solid #e3e3e3;border-radius:4px;background:#fafbfc}
    .pe-row{display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin:3px 0}
    .pe-row input,.pe-row select{flex:1;min-width:90px;width:auto;margin:0;font:12.5px system-ui,sans-serif;padding:3px 6px;border:1px solid #bbb;border-radius:3px}
    .pe-row input.pe-n{flex:0 0 52px;min-width:0}
    .pe-k{color:#555;font-size:12px}
    .pe-words{color:#666;font-size:11px;word-break:break-word;margin:2px 0}
    .pe-res{margin-top:4px;font-weight:600;color:#1f6b33;word-break:break-word}
    .pe-res.bad{color:#b71c1c;font-weight:400}
    [hidden]{display:none!important}`;
  let host = null, ui = null;
  function mount() {
    if (host && host.isConnected) return ui;
    host = document.createElement("page-vars-ui");
    host.style.cssText = `position:fixed;inset:auto;z-index:${Z}`;
    ui = host.attachShadow({ mode: "closed" });
    const st = document.createElement("style"); st.textContent = CSS_UI;
    ui.append(st);
    (document.body || document.documentElement).append(host);
    return ui;
  }
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const ours = e => host && (e === host || (e.composedPath && e.composedPath().includes(host)));

  function frame(hl, el) {
    const r = el.getBoundingClientRect();
    Object.assign(hl.style, { left: r.left - 2 + "px", top: r.top - 2 + "px", width: r.width + 4 + "px", height: r.height + 4 + "px", display: "block" });
  }

  // Click the element to save; Esc cancels.
  function pick() {
    return new Promise(done => {
      const root = mount();
      const hl = mk("div", "hl"); hl.style.display = "none";
      const bar = mk("div", "bar", "Click the part of the page to save as a {{variable}} · Esc to cancel");
      root.append(hl, bar);
      let over = null;
      const target = e => { const p = e.composedPath ? e.composedPath() : []; return p.find(n => n && n.nodeType === 1) || e.target; };
      const move = e => { if (ours(e)) return; over = target(e); if (over && over.getBoundingClientRect) frame(hl, over); };
      const stop = e => { if (ours(e)) return; e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
      const click = e => { if (ours(e)) return; stop(e); finish(target(e)); };
      const key = e => { if (e.key === "Escape") { stop(e); finish(null); } };
      const evs = [["mousemove", move], ["mouseover", move], ["click", click], ["mousedown", stop], ["mouseup", stop], ["pointerdown", stop], ["pointerup", stop], ["keydown", key]];
      evs.forEach(([t, f]) => window.addEventListener(t, f, true));
      function finish(el) {
        evs.forEach(([t, f]) => window.removeEventListener(t, f, true));
        hl.remove(); bar.remove();
        done(el);
      }
    });
  }

  // The name box. Resolves { name } | { again: true } | null.
  function askName(el, value, suggestion, existing) {
    return new Promise(done => {
      const root = mount();
      const hl = mk("div", "hl"); frame(hl, el);
      const box = mk("div", "box");
      box.append(mk("h3", "", "Save as a {{variable}} for Tasks"));
      box.append(mk("label", "", "Value right now"));
      box.append(mk("div", "val" + (value ? "" : " empty"), value || "(empty right now - it will fill in when the page shows it)"));
      const pe = PageVars.partEditor(document, value, "", () => {});
      const lab = mk("label", "", "Name");
      const input = mk("input"); input.value = suggestion; input.placeholder = "e.g. WO number"; input.maxLength = 40;
      lab.append(input);
      const warn = mk("div", "warn"), err = mk("div", "err");
      const hint = mk("div", "hint");
      const btns = mk("div", "btns");
      const again = mk("button", "", "Pick another"), cancel = mk("button", "", "Cancel"), ok = mk("button", "primary", "Save");
      btns.append(again, mk("span", "grow"), cancel, ok);
      box.append(pe.el, lab, warn, err, hint, btns);
      root.append(hl, box);
      const update = () => {
        const n = PageVars.cleanName(input.value);
        hint.textContent = n ? `Write {{${n}}} in a task to show this value there.` : "";
        const dup = n && existing.find(x => PageVars.same(x, n));
        warn.textContent = dup ? `This replaces the {{${dup}}} you saved before.` : "";
        err.textContent = "";
      };
      input.oninput = update; update();
      const end = r => { window.removeEventListener("scroll", follow, true); hl.remove(); box.remove(); done(r); };
      const follow = () => frame(hl, el);
      window.addEventListener("scroll", follow, true);
      ok.onclick = () => {
        const n = PageVars.cleanName(input.value);
        if (!n) { err.textContent = "Use letters, numbers, spaces, _ . - or # (up to 40)."; input.focus(); return; }
        if (PageVars.isReserved(n)) { err.textContent = `{{${n.toUpperCase()}}} is built in (the date and time). Pick another name.`; input.focus(); return; }
        end({ name: n, part: pe.spec() });
      };
      cancel.onclick = () => end(null);
      again.onclick = () => end({ again: true });
      input.onkeydown = e => {
        e.stopPropagation();
        if (e.key === "Enter") { e.preventDefault(); ok.onclick(); }
        if (e.key === "Escape") { e.preventDefault(); end(null); }
      };
      ["keyup", "keypress"].forEach(t => input.addEventListener(t, e => e.stopPropagation()));
      setTimeout(() => { input.focus(); input.select(); }, 0);
    });
  }

  function toast(text, ms = 4000) {
    const root = mount();
    root.querySelectorAll(".toast").forEach(t => t.remove());
    const t = mk("div", "toast", text);
    root.append(t);
    setTimeout(() => t.remove(), ms);
  }

  function selectionElement() {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const n = sel.getRangeAt(0).commonAncestorContainer;
    return n.nodeType === 1 ? n : n.parentElement;
  }

  async function save(existing = [], fromSelection = false) {
    let el = null;
    const recent = lastRight && lastRight.isConnected && Date.now() - lastRightAt < 20000 ? lastRight : null;
    if (fromSelection) { const s = selectionElement(); if (s && (!recent || recent.contains(s) || s.contains(recent))) el = s; }
    if (!el) el = recent;
    lastRight = null;
    for (;;) {
      if (!el) el = await pick();
      if (!el || el === document.body || el === document.documentElement) { if (el) toast("That's the whole page. Pick a smaller part."); if (!el) return null; el = null; continue; }
      const way = chainOf(el);
      const cap = captionOf(el);
      const value = valueOf(el);
      const suggestion = PageVars.cleanName(cap.label.replace(/[:：*]+$/, "")) || "";
      const ans = await askName(el, value, suggestion, existing);
      if (!ans) return null;
      if (ans.again) { el = null; continue; }
      return { name: ans.name, part: ans.part || "", url: location.href, title: document.title, chain: way.chain, strong: way.strong,
        label: cap.label, labelHow: cap.how, tag: el.tagName.toLowerCase(), value };
    }
  }

  window.__pageVars = { v: VER, stop: stopWatching, save, readAll, readNow, toast, _test: { chainOf, resolve, captionOf, byCaption, read, valueOf, isShown, quietFor } };
})();
