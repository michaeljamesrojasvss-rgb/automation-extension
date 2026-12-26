// Circle to Copilot: page side. Injected into the tab only when you ask for it (shortcut or right-click), never on its own.
// Box mode: dims the page, you drag a box; the box is hidden again before the screenshot, so it isn't in the picture.
// Then a small bar asks what you want to know; Send opens Copilot in its own window beside the box.
(() => {
  if (window.__circleCopilot) return;

  const CHIPS = [
    ["Explain", "Explain what this is and anything I should know."],
    ["Summarize", "Summarize this in a few short points."],
    ["Translate", "Translate this to English."],
    ["Answer it", "Answer the question or solve the problem shown here."]
  ];
  let host = null, root = null, busy = false;

  const css = `
    :host { all: initial; }
    .layer { position: fixed; inset: 0; z-index: 2147483647; cursor: crosshair; background: rgba(15,23,42,.28); }
    .layer.drawing { background: transparent; }
    .box { position: fixed; border: 2px solid #8b5cf6; border-radius: 6px; box-shadow: 0 0 0 99999px rgba(15,23,42,.35); pointer-events: none; }
    .hint { position: fixed; left: 50%; top: 16px; transform: translateX(-50%); background: #1e1b4b; color: #fff; font: 13px/1.4 system-ui, sans-serif;
            padding: 8px 14px; border-radius: 999px; box-shadow: 0 4px 16px rgba(0,0,0,.3); pointer-events: none; white-space: nowrap; }
    .bar { position: fixed; z-index: 2147483647; width: 380px; max-width: calc(100vw - 16px); box-sizing: border-box; background: #fff; color: #111827;
           font: 13px/1.4 system-ui, sans-serif; border-radius: 12px; box-shadow: 0 8px 30px rgba(0,0,0,.28); padding: 10px; border: 1px solid #ddd6fe; }
    .top { display: flex; gap: 8px; align-items: flex-start; }
    .thumb { max-width: 96px; max-height: 64px; border-radius: 6px; border: 1px solid #e5e7eb; object-fit: contain; background: #f9fafb; }
    .quote { flex: 1; max-height: 64px; overflow: hidden; color: #4b5563; font-size: 12px; border-left: 3px solid #ddd6fe; padding-left: 6px; white-space: pre-wrap; }
    textarea { width: 100%; box-sizing: border-box; margin-top: 8px; resize: none; border: 1px solid #d1d5db; border-radius: 8px; padding: 6px 8px;
               font: 13px/1.4 system-ui, sans-serif; color: #111827; background: #fff; outline: none; }
    textarea:focus { border-color: #8b5cf6; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    button { font: 12px system-ui, sans-serif; border-radius: 999px; border: 1px solid #ddd6fe; background: #f5f3ff; color: #4c1d95; padding: 4px 10px; cursor: pointer; }
    button:hover { background: #ede9fe; }
    .row { display: flex; justify-content: space-between; align-items: center; margin-top: 8px; gap: 8px; }
    .send { background: #7c3aed; color: #fff; border-color: #7c3aed; padding: 5px 14px; }
    .send:hover { background: #6d28d9; }
    .msg { color: #6b7280; font-size: 12px; flex: 1; }
    .msg.err { color: #b91c1c; }
  `;

  function mount() {
    host = document.createElement("div");
    host.setAttribute("data-circle-copilot", "");
    root = host.attachShadow({ mode: "closed" });
    const st = document.createElement("style"); st.textContent = css; root.appendChild(st);
    document.documentElement.appendChild(host);
    window.addEventListener("keydown", onKey, true);
  }
  function unmount() {
    window.removeEventListener("keydown", onKey, true);
    if (host) host.remove();
    host = root = null; busy = false;
  }
  function onKey(e) {
    if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); unmount(); }
  }
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const frames = n => new Promise(r => { const step = () => (n-- <= 0 ? setTimeout(r, 40) : requestAnimationFrame(step)); step(); });

  // Visible text whose letters sit inside the box (in reading order, one line break per new line on screen).
  function textIn(rect) {
    const r = { l: rect.x, t: rect.y, rr: rect.x + rect.w, b: rect.y + rect.h };
    const hit = q => q.right > r.l && q.left < r.rr && q.bottom > r.t && q.top < r.b && q.width > 0 && q.height > 0;
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT, {
      acceptNode: n => (n.nodeValue.trim() && !(host && host.contains(n)) && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(n.parentNode && n.parentNode.nodeName))
        ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
    });
    const range = document.createRange();
    let out = "", lastTop = null, seen = 0, n;
    while ((n = walker.nextNode()) && seen++ < 30000 && out.length < 6000) {
      range.selectNodeContents(n);
      const rects = [...range.getClientRects()].filter(hit);
      if (!rects.length) continue;
      const top = rects[0].top;
      if (lastTop != null) out += Math.abs(top - lastTop) > rects[0].height * 0.6 ? "\n" : " ";
      out += n.nodeValue.replace(/\s+/g, " ").trim();
      lastTop = top;
    }
    return out.trim();
  }

  // ---------------------------------------------------------------- box mode
  function drawBox() {
    mount();
    const layer = el("div", "layer"), hint = el("div", "hint", "Drag a box around what to ask Copilot about  ·  Esc to cancel  ·  Alt+Shift+S for another monitor");
    layer.appendChild(hint);
    root.appendChild(layer);
    let start = null, box = null;
    layer.addEventListener("mousedown", e => {
      if (e.button !== 0) return;
      e.preventDefault();
      start = { x: e.clientX, y: e.clientY };
      layer.classList.add("drawing"); hint.remove();
      box = el("div", "box"); layer.appendChild(box);
      move(e);
    });
    const move = e => {
      if (!start) return;
      const r = CircleRect(start, { x: e.clientX, y: e.clientY });
      Object.assign(box.style, { left: r.x + "px", top: r.y + "px", width: r.w + "px", height: r.h + "px" });
    };
    layer.addEventListener("mousemove", move);
    layer.addEventListener("mouseup", async e => {
      if (!start) return;
      const rect = CircleRect(start, { x: e.clientX, y: e.clientY });
      start = null;
      if (rect.w < 8 || rect.h < 8) { box.remove(); layer.classList.remove("drawing"); layer.appendChild(hint); return; }
      const text = textIn(rect);
      const view = { w: innerWidth, h: innerHeight };
      layer.remove();
      await frames(2);                       // let the page repaint without our dimming before the screenshot
      let shot;
      try { shot = await chrome.runtime.sendMessage({ circle: "grab", rect, view }); }
      catch (err) { shot = { ok: false, error: err && err.message }; }
      showBar({ rect, text, dataUrl: shot && shot.ok ? shot.dataUrl : null, note: shot && shot.ok ? "" : "Couldn't take the picture" + (shot && shot.error ? ": " + shot.error : "") + ". The text will still go." });
    });
  }
  const CircleRect = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) });

  // ---------------------------------------------------------------- question bar
  function showBar({ rect, text, dataUrl, note }) {
    if (!root) mount();
    const bar = el("div", "bar");
    const top = el("div", "top");
    if (dataUrl) { const img = el("img", "thumb"); img.alt = "Your capture"; img.src = dataUrl; img.onerror = () => img.remove(); top.appendChild(img); }
    if (text) top.appendChild(el("div", "quote", text.slice(0, 400)));
    if (top.childNodes.length) bar.appendChild(top);
    const ta = el("textarea"); ta.rows = 2; ta.placeholder = "Ask Copilot about this… (Enter to send; empty = explain it)";
    bar.appendChild(ta);
    const chips = el("div", "chips");
    for (const [label, q] of CHIPS) { const b = el("button", "", label); b.addEventListener("click", () => go(q)); chips.appendChild(b); }
    bar.appendChild(chips);
    const row = el("div", "row"), msg = el("div", "msg" + (note ? " err" : ""), note || ""), cancel = el("button", "", "Cancel"), send = el("button", "send", "Send");
    row.append(msg, cancel, send); bar.appendChild(row);
    root.appendChild(bar);

    // under the box, or above it, or inside the screen
    const bw = Math.min(380, innerWidth - 16), bh = bar.offsetHeight || 170;
    let left = Math.max(8, Math.min(innerWidth - bw - 8, rect.x));
    let y = rect.y + rect.h + 10;
    if (y + bh > innerHeight - 8) y = rect.y - bh - 10;
    if (y < 8) y = Math.max(8, Math.min(innerHeight - bh - 8, rect.y + 10));
    Object.assign(bar.style, { left: left + "px", top: y + "px" });
    setTimeout(() => ta.focus(), 0);

    cancel.addEventListener("click", unmount);
    send.addEventListener("click", () => go(ta.value));
    ta.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); go(ta.value); } });

    async function go(question) {
      if (busy) return; busy = true;
      msg.className = "msg"; msg.textContent = "Opening Copilot…";
      const anchor = { left: screenX + rect.x, top: screenY + Math.max(0, outerHeight - innerHeight) + rect.y, width: rect.w, height: rect.h };
      let r;
      try { r = await chrome.runtime.sendMessage({ circle: "send", question, text, dataUrl, anchor }); }
      catch (err) { r = { ok: false, error: err && err.message }; }
      if (r && r.ok) { unmount(); return; }
      busy = false;
      msg.className = "msg err"; msg.textContent = "Couldn't open Copilot" + (r && r.error ? ": " + r.error : "");
    }
  }

  // ---------------------------------------------------------------- text mode (right-click on highlighted text)
  function askAboutText(text) {
    let rect = { x: innerWidth / 2 - 190, y: innerHeight / 3, w: 0, h: 0 };
    try {
      const s = getSelection();
      if (s && s.rangeCount) { const b = s.getRangeAt(0).getBoundingClientRect(); if (b.width || b.height) rect = { x: b.left, y: b.top, w: b.width, h: b.height }; }
    } catch {}
    showBar({ rect, text, dataUrl: null, note: "" });
  }

  window.__circleCopilot = {
    start(mode, text) {
      if (host) unmount();
      if (mode === "text") askAboutText(String(text || "")); else drawBox();
    }
  };
})();
