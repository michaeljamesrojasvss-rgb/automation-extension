// Copilot pool - runs inside a pool Copilot tab. Dormant unless the broker says this tab is a pool tab.
// Per job: (reset chat if needed) -> paste prompt -> send -> wait for answer -> report -> reset to a fresh chat.
// Everything waits on DOM mutations (not timers) because hidden tabs get their timers throttled to ~1/second.
(() => {
  if (window.__cbWorker) return;
  window.__cbWorker = true;

  let port = null, active = false, state = "init", current = null, copilotUrl = "/chat", hb = null;

  const norm = s => (s || "").replace(/\s+/g, " ").trim();
  const log = (m, d) => {
    console.debug("[WO Checker / Copilot pool]", m, d === undefined ? "" : d);
    try { port && port.postMessage({ t: "log", m, d: d === undefined ? undefined : String(d).slice(0, 300) }); } catch {}
  };
  const send = m => { try { port && port.postMessage(m); } catch {} };
  const setState = s => { state = s; send({ t: "state", state: s }); };

  // Resolves as soon as pred() is truthy; re-checks on every DOM mutation (works in hidden tabs).
  function waitUntil(pred, timeout = 5000) {
    return new Promise(resolve => {
      let done = false, queued = false, tm = 0, iv = 0, mo = null;
      const fin = v => { if (done) return; done = true; mo.disconnect(); clearTimeout(tm); clearInterval(iv); resolve(v); };
      const check = () => { queued = false; if (done) return; let v = null; try { v = pred(); } catch {} if (v) fin(v); };
      mo = new MutationObserver(() => { if (!queued) { queued = true; queueMicrotask(check); } });
      mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
      tm = setTimeout(() => fin(null), timeout);
      iv = setInterval(check, 300);
      check();
    });
  }

  // ---------- selectors (from the real Copilot page) ----------
  const getEditor = () =>
    document.querySelector('[data-lexical-editor="true"][contenteditable="true"]') ||
    document.querySelector('span[role="textbox"][contenteditable="true"]');
  const editorText = () => { const e = getEditor(); return e ? norm(e.innerText) : ""; };
  const questionCount = () => document.querySelectorAll('[data-testid="chatQuestion"]').length;
  const isClean = () => !!getEditor() && questionCount() === 0 && editorText() === "";

  function findSendButton() {
    const root = document.querySelector(".fai-BebopLiteChatInput") || document;
    return [...root.querySelectorAll("button")].find(b => {
      const l = (b.getAttribute("aria-label") || "") + " " + (b.getAttribute("data-testid") || "") + " " + (b.title || "");
      return /send|submit/i.test(l) && !/dictat|stop/i.test(l);
    }) || null;
  }
  function pressEnter(el) {
    const init = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
    el.dispatchEvent(new KeyboardEvent("keydown", init));
    el.dispatchEvent(new KeyboardEvent("keypress", init));
    el.dispatchEvent(new KeyboardEvent("keyup", init));
  }

  // ---------- reset to a fresh chat ----------
  async function resetChat() {
    if (isClean()) return true;
    const link = document.querySelector('a[aria-label="New chat"]') ||
      [...document.querySelectorAll("a")].find(a => /new chat/i.test(a.getAttribute("aria-label") || ""));
    if (link) link.click();
    if (await waitUntil(isClean, link ? 4000 : 200)) return true;
    log("New chat didn't clear the page - reloading", link ? "link clicked" : "no link");
    location.href = copilotUrl || "/chat";
    return false; // the page reloads and this script starts over
  }
  async function resetAndReady() {
    setState("resetting");
    if (await resetChat()) setState("ready");
  }

  // ---------- put the prompt in the box ----------
  const attachCount = () => {
    const att = document.querySelector(".fai-BebopLiteChatInput__attachments");
    return att ? att.children.length : 0;
  };
  // attBefore: chips already there (pictures) - only a NEW chip can mean the text turned into an attachment
  const hasPrompt = (text, attBefore = 0) => {
    const have = editorText().length, want = norm(text).length;
    if (have >= Math.min(want, Math.max(1, want * 0.9))) return true;
    return attachCount() > attBefore; // very long pastes can turn into an attachment chip
  };

  // ---------- attach pictures (Circle to Copilot) ----------
  function dataUrlToFile(dataUrl, name) {
    const [head, b64] = dataUrl.split(",");
    const type = (head.match(/^data:([^;]+)/) || [])[1] || "image/png";
    const bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], name, { type, lastModified: Date.now() });
  }
  const fileList = files => { const dt = new DataTransfer(); files.forEach(f => dt.items.add(f)); return dt; };
  // Anything in the chat box area that looks like an attached file: Copilot's chip list, picture previews, file cards.
  // Counted broadly on purpose: v4.11 only counted one class name, missed the real chip, and then sat through every
  // fallback (about 14 seconds) before typing the question.
  function attachSignal(editor) {
    const area = (editor && (editor.closest(".fai-BebopLiteChatInput") || editor.closest("form"))) ||
      document.querySelector(".fai-BebopLiteChatInput") || null;
    if (!area) return attachCount();
    return attachCount() + area.querySelectorAll(
      'img, [class*="ttachment"], [data-testid*="ttachment"], [data-testid*="file" i], [class*="FileCard"], [aria-label*="ttachment" i], [aria-label*="image" i]'
    ).length;
  }
  function caretToEnd(editor) {
    editor.focus();
    const sel = getSelection(); sel.removeAllRanges();
    const r = document.createRange(); r.selectNodeContents(editor); r.collapse(false); sel.addRange(r);
  }
  // Tries the ways a person adds a picture: paste it, then the hidden file input, then drag-and-drop.
  // Copilot's own paste handler cancels the paste event when it takes the file, so a cancelled paste counts as
  // attached at once: no waiting for the chip to draw, and no second copy from a fallback.
  async function attachImages(editor, images) {
    const files = images.map((im, i) => dataUrlToFile(im.dataUrl, im.name || `capture-${i + 1}.png`));
    const before = attachSignal(editor);
    const added = () => attachSignal(editor) > before;
    caretToEnd(editor);                                   // after the question, never over it
    const ev = new ClipboardEvent("paste", { clipboardData: fileList(files), bubbles: true, cancelable: true });
    editor.dispatchEvent(ev);
    if (ev.defaultPrevented || added()) return "paste";
    if (await waitUntil(added, 1500)) return "paste";
    const input = [...document.querySelectorAll('input[type="file"]')]
      .find(i => !i.accept || /image|\*|png|jpe?g/i.test(i.accept));
    if (input) {
      try { input.files = fileList(files).files; } catch {}
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      if (await waitUntil(added, 2500)) return "file input";
    }
    const drop = fileList(files);
    let taken = false;
    for (const type of ["dragenter", "dragover", "drop"]) {
      const d = new DragEvent(type, { dataTransfer: drop, bubbles: true, cancelable: true });
      editor.dispatchEvent(d);
      if (type === "drop" && d.defaultPrevented) taken = true;
    }
    if (taken || await waitUntil(added, 1500)) return "drop";
    throw new Error("Copilot didn't take the picture");
  }
  // A picture may still be uploading when everything is in the box: send the moment Copilot enables its send button.
  // Waits on page changes, not a fixed delay; gives up after 15s and tries to send anyway.
  const sendReady = () => { const b = findSendButton(); return !b || (!b.disabled && b.getAttribute("aria-disabled") !== "true"); };
  async function waitUploads(ms = 15000) {
    if (sendReady()) return 0;
    const t = performance.now();
    await waitUntil(sendReady, ms);
    return Math.round(performance.now() - t);
  }

  async function insertText(editor, text, attBefore = 0) {
    editor.focus();
    const sel = getSelection(); sel.removeAllRanges();
    const r = document.createRange(); r.selectNodeContents(editor); sel.addRange(r);
    const dt = new DataTransfer(); dt.setData("text/plain", text);
    editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    if (await waitUntil(() => hasPrompt(text, attBefore), 800)) return "paste";
    log("paste didn't take - using insertText");
    editor.focus(); document.execCommand("selectAll"); document.execCommand("insertText", false, text);
    if (await waitUntil(() => hasPrompt(text, attBefore), 800)) return "insertText";
    throw new Error("Couldn't type the prompt into Copilot");
  }
  async function submit(editor, before) {
    const sent = () => questionCount() > before || editorText() === "";
    const btn = findSendButton();
    if (btn && !btn.disabled) btn.click(); else pressEnter(editor);
    if (await waitUntil(sent, 1500)) return;
    log("first send attempt didn't register", btn ? "button" : "enter");
    const b2 = findSendButton();
    if (btn) pressEnter(editor); else if (b2) b2.click(); else pressEnter(editor);
    if (!(await waitUntil(sent, 3000))) throw new Error("Couldn't send the message");
  }

  // ---------- read the answer ----------
  function answerState() {
    const msgs = document.querySelectorAll('[data-testid="copilot-message-div"]');
    const last = msgs[msgs.length - 1];
    if (!last) return null;
    const art = last.querySelector(".fai-CopilotMessage");
    return {
      last,
      busy: art ? art.getAttribute("aria-busy") === "true" : true,
      hasCopy: !!last.querySelector('[data-testid="CopyButtonTestId"]')
    };
  }
  const answerNodes = last => [...last.querySelectorAll('[data-testid="markdown-reply"]')];
  const answerText = last => answerNodes(last).map(n => n.innerText.trim()).filter(Boolean).join("\n\n");

  function toMd(root) {
    const walk = n => {
      if (n.nodeType === 3) return n.nodeValue.replace(/\s+/g, " ");
      if (n.nodeType !== 1) return "";
      const tag = n.tagName.toLowerCase();
      const kids = () => [...n.childNodes].map(walk).join("");
      // Copilot renders "- [ ] item" as a real checkbox inside the list item: keep it as "[ ]" / "[x]" text so the helper can redraw it
      if ((tag === "input" && (n.getAttribute("type") || "").toLowerCase() === "checkbox") || n.getAttribute("role") === "checkbox")
        return n.checked || n.getAttribute("aria-checked") === "true" ? "[x] " : "[ ] ";
      switch (tag) {
        case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": return "\n\n" + "#".repeat(+tag[1]) + " " + kids().trim() + "\n\n";
        case "p": return "\n\n" + kids().trim() + "\n\n";
        case "br": return "\n";
        case "strong": case "b": return "**" + kids().trim() + "**";
        case "em": case "i": return "*" + kids().trim() + "*";
        case "code": return n.parentElement && n.parentElement.tagName === "PRE" ? n.textContent : "`" + n.textContent + "`";
        case "pre": {
          const c = n.querySelector("code"), m = c && (c.className || "").match(/language-([\w-]+)/);
          return "\n\n```" + (m ? m[1] : "") + "\n" + n.textContent.replace(/\n$/, "") + "\n```\n\n";
        }
        case "a": { const t = kids().trim(), h = n.getAttribute("href"); return h && /^https?:/i.test(h) ? `[${t}](${h})` : t; }
        case "ul": case "ol": {
          let i = 0;
          const items = [...n.children].filter(c => c.tagName === "LI").map(li => {
            i++; const body = walk(li).trim().replace(/\n/g, "\n  ");
            return (tag === "ol" ? i + ". " : "- ") + body;
          });
          return "\n\n" + items.join("\n") + "\n\n";
        }
        case "table": {
          const rows = [...n.querySelectorAll("tr")].map(tr => [...tr.children].map(c => c.textContent.trim().replace(/\s+/g, " ").replace(/\|/g, "\\|")));
          if (!rows.length) return "";
          const head = rows[0];
          return "\n\n" + ["| " + head.join(" | ") + " |", "| " + head.map(() => "---").join(" | ") + " |", ...rows.slice(1).map(r => "| " + r.join(" | ") + " |")].join("\n") + "\n\n";
        }
        case "blockquote": return "\n\n" + kids().trim().split("\n").map(l => "> " + l).join("\n") + "\n\n";
        case "hr": return "\n\n---\n\n";
        case "style": case "script": case "button": case "svg": return "";
        default: return kids();
      }
    };
    return walk(root).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  async function waitForAnswer(job, before) {
    let lastSent = "", lastAt = 0;
    const check = () => {
      if (job.aborted) return "ABORT";
      const a = answerState();
      if (!a) return null;
      if (job.stream && a.busy) {
        const now = performance.now();
        if (now - lastAt > 80) {
          const t = answerText(a.last);
          if (t && t !== lastSent) { lastSent = t; lastAt = now; send({ t: "chunk", jobId: job.id, text: t }); }
        }
      }
      return !a.busy && a.hasCopy && answerText(a.last) ? a : null; // done = Copilot cleared its "busy" flag and the toolbar showed up
    };
    const a = await waitUntil(check, 10 * 60 * 1000);
    if (job.aborted || a === "ABORT") throw new Error("aborted");
    if (!a) throw new Error("No answer from Copilot");
    const nodes = answerNodes(a.last);
    return { text: answerText(a.last), markdown: nodes.map(toMd).filter(Boolean).join("\n\n") };
  }

  // ---------- one job ----------
  async function runJob(m) {
    const job = { id: m.jobId, stream: !!m.stream, aborted: false, keep: !!m.keep };
    current = job;
    setState("busy");
    const t0 = performance.now();
    try {
      if (!isClean()) { if (!(await resetChat())) return; }
      const editor = await waitUntil(getEditor, 8000);
      if (!editor) throw new Error("Copilot's input box wasn't found (signed out?)");
      const before = questionCount();
      let imageDropped = false, how = "";
      const images = Array.isArray(m.images) ? m.images : [];
      const prompt = String(m.prompt || "");
      const mark = () => Math.round(performance.now() - t0) + "ms";
      // the question goes in first (one paste, instant), then the picture after it: nothing waits on the other
      if (prompt.trim()) how += await insertText(editor, prompt, attachCount()) + " @" + mark();
      const typed = editorText().length;
      if (images.length) {
        try { how += ", picture by " + await attachImages(editor, images) + " @" + mark(); }
        catch (e) { imageDropped = true; log("picture not attached - sending text only", e && e.message); }
        if (typed && !editorText()) {                       // a picture handler that replaced the text: put it back
          log("question was cleared by the picture - typing it again");
          caretToEnd(editor); document.execCommand("insertText", false, prompt);
        }
        if (!imageDropped) how += ", upload " + (await waitUploads()) + "ms";
      }
      await submit(editor, before);
      const res = await waitForAnswer(job, before);
      send({ t: "result", jobId: job.id, ok: true, text: res.text, markdown: res.markdown, imageDropped });
      log("job done", `${Math.round(performance.now() - t0)}ms via ${how}, ${res.text.length} chars`);
    } catch (e) {
      if (!job.aborted) send({ t: "result", jobId: job.id, ok: false, error: e && e.message || String(e) });
      log("job failed", e && e.message);
    } finally {
      current = null;
      // a lent tab (its own window, Circle to Copilot) keeps the chat on screen and leaves the pool for good
      if (job.keep) retire(); else await resetAndReady();
    }
  }

  // ---------- connection to the broker ----------
  function onMsg(m) {
    if (!m) return;
    if (m.t === "job") { if (current) send({ t: "result", jobId: m.jobId, ok: false, error: "tab busy" }); else runJob(m); }
    else if (m.t === "abort") { if (current && current.id === m.jobId) current.aborted = true; }
  }
  async function connect() {
    if (port) return;
    try { port = chrome.runtime.connect({ name: "cb-worker" }); } catch { return; }
    port.onMessage.addListener(onMsg);
    port.onDisconnect.addListener(() => { port = null; if (active) setTimeout(connect, 400); });
    if (!hb) hb = setInterval(() => send({ t: "ping" }), 20000);
    if (current) setState("busy");
    else if (await waitUntil(getEditor, 30000)) await resetAndReady();
    else log("no input box after 30s (signed out or a different page?)", location.href);
  }
  function activate() { if (active) return; active = true; connect(); }
  function retire() {
    active = false; clearInterval(hb); hb = null;
    const p = port; port = null;
    try { p && p.disconnect(); } catch {}
  }

  try {
    chrome.runtime.onMessage.addListener(m => { if (m && m.cb === "activate") activate(); });
    chrome.runtime.sendMessage({ cb: "whoami" }).then(r => { if (r && r.pool) { copilotUrl = r.url || copilotUrl; activate(); } }).catch(() => {});
  } catch {}
})();
