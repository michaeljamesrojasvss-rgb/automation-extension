// Circle to Copilot: background side (loaded by background.js with importScripts, after bridge/broker.js and circle-core.js).
//
// Two ways in, both end with a Copilot chat in its own window beside what you picked:
//  * On a page (Alt+Shift+C, or right-click > "Circle to Copilot"): dims the page, you drag a box, then type a
//    question (or pick a quick one). The box is cut out of a screenshot of the tab and sent with the page text under it.
//  * Any screen or monitor (Alt+Shift+S, or right-click > "...on any screen or monitor"): Chrome's own picker lists each
//    monitor (and each app window); the picked screen is frozen full-screen on that monitor and you drag a box on it.
// Right-click on highlighted text > "Ask Copilot about ..." sends the text (with your question) the same way.
//
// The chat runs in one of the Copilot pool's warm tabs, moved into its own window (see lend() in bridge/broker.js).
(() => {
  const MENU_BOX = "circle-box", MENU_SCREEN = "circle-screen", MENU_ASK = "circle-ask";
  const CMD_BOX = "circle-copilot", CMD_SCREEN = "circle-screen";
  const ICON = "tasks/timer-128.png";
  const SCREEN_PAGE = "circle/screen.html";
  const PAGE_CONTEXTS = ["page", "image", "link", "video", "frame"];

  function makeMenus() {
    for (const id of [MENU_BOX, MENU_SCREEN, MENU_ASK]) chrome.contextMenus.remove(id, () => void chrome.runtime.lastError);
    const add = o => chrome.contextMenus.create(o, () => void chrome.runtime.lastError);
    add({ id: MENU_BOX, title: "Circle to Copilot (draw a box on this page)", contexts: PAGE_CONTEXTS });
    add({ id: MENU_SCREEN, title: "Circle to Copilot on any screen or monitor…", contexts: PAGE_CONTEXTS });
    add({ id: MENU_ASK, title: "Ask Copilot about “%s”", contexts: ["selection"] });
  }
  chrome.runtime.onInstalled.addListener(makeMenus);
  chrome.runtime.onStartup.addListener(makeMenus);

  function tell(message) {
    chrome.notifications.create("circle-" + Date.now(), {
      type: "basic", iconUrl: chrome.runtime.getURL(ICON), title: "Circle to Copilot", message, priority: 0
    }, () => void chrome.runtime.lastError);
  }

  const displays = () => new Promise(r => {
    try { chrome.system.display.getInfo(d => { void chrome.runtime.lastError; r(d || []); }); } catch { r([]); }
  });

  // ---------------------------------------------------------------- start
  // mode "box": draw a box; mode "text": the text you highlighted, with a question box
  async function startOnPage(tab, mode, text) {
    if (!tab || tab.id == null) return openScreen();
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["circle/overlay.js"] });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (m, t) => window.__circleCopilot && window.__circleCopilot.start(m, t),
        args: [mode, text || ""]
      });
    } catch (e) {
      // Chrome pages, the Web Store and PDFs don't let extensions draw on them
      if (mode === "text" && text) return send({ question: "", text, images: [], anchor: null, windowId: tab.windowId });
      tell("Chrome doesn't let me draw on this page, so pick the screen to circle instead.");
      openScreen(tab.windowId);
    }
  }

  async function openScreen(windowId) {
    const ds = await displays();
    let box = null;
    if (windowId != null) { try { const w = await chrome.windows.get(windowId); box = w; } catch {} }
    const d = CircleCore.displayFor(ds, box);
    const size = { width: 460, height: 300 };
    const pos = d ? { left: Math.round(d.workArea.left + (d.workArea.width - size.width) / 2),
                      top: Math.round(d.workArea.top + (d.workArea.height - size.height) / 3) } : {};
    await chrome.windows.create({ url: chrome.runtime.getURL(SCREEN_PAGE), type: "popup", focused: true, ...size, ...pos });
  }

  chrome.commands.onCommand.addListener(async (command, tab) => {
    if (command !== CMD_BOX && command !== CMD_SCREEN) return;
    const t = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    if (command === CMD_BOX) startOnPage(t, "box");
    else openScreen(t && t.windowId);
  });

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === MENU_BOX) startOnPage(tab, "box");
    else if (info.menuItemId === MENU_SCREEN) openScreen(tab && tab.windowId);
    else if (info.menuItemId === MENU_ASK) startOnPage(tab, "text", info.selectionText);
  });

  // ---------------------------------------------------------------- capture (page mode)
  async function blobToDataUrl(blob) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = "";
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return `data:${blob.type};base64,${btoa(s)}`;
  }

  // Screenshot of the visible tab, cut to the box. rect and view are in the page's CSS pixels.
  async function grab(tab, rect, view) {
    const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    const bmp = await createImageBitmap(await (await fetch(shot)).blob());
    const src = CircleCore.cropPlan(rect, view, bmp.width, bmp.height, true);
    if (src.w < 2 || src.h < 2) throw new Error("The box is empty");
    const out = CircleCore.fitSize(src.w, src.h);
    const canvas = new OffscreenCanvas(out.w, out.h);
    canvas.getContext("2d").drawImage(bmp, src.x, src.y, src.w, src.h, 0, 0, out.w, out.h);
    let blob = await canvas.convertToBlob({ type: "image/png" });
    if (blob.size > 3 * 1024 * 1024) blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
    return { dataUrl: await blobToDataUrl(blob), w: out.w, h: out.h };
  }

  // ---------------------------------------------------------------- send to Copilot
  //   anchor: the picked area in screen coords (any monitor), or null; windowId: the window it came from
  async function send({ question, text, images, anchor, windowId, displayId }) {
    const ds = await displays();
    let d = displayId ? ds.find(x => x.id === displayId) : null;
    if (!d && anchor) d = CircleCore.displayFor(ds, anchor);
    if (!d && windowId != null) { try { d = CircleCore.displayFor(ds, await chrome.windows.get(windowId)); } catch {} }
    const place = d ? CircleCore.placeWindow(d.workArea, anchor) : null;
    const prompt = CircleCore.buildPrompt(question, text, !!(images && images.length));
    const { windowId: copilotWindow, borrowed, result } = await self.CopilotPool.lend({ prompt, images, place });
    result.then(r => {
      if (r && r.imageDropped) tell("Copilot didn't take the picture, so I sent your question and the text only.");
    }, e => tell("Copilot didn't answer: " + (e && e.message || e)));
    return { ok: copilotWindow != null, borrowed };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg.circle !== "string" || sender.id !== chrome.runtime.id) return;
    (async () => {
      switch (msg.circle) {
        case "grab":
          if (!sender.tab) throw new Error("no tab");
          return { ok: true, ...(await grab(sender.tab, msg.rect, msg.view)) };
        case "send": {
          const fromScreen = !sender.tab;              // circle/screen.html is an extension page, not a tab's content script
          return await send({
            question: msg.question, text: msg.text,
            images: msg.dataUrl ? [{ dataUrl: msg.dataUrl, name: "circle-capture.png" }] : [],
            anchor: msg.anchor || null,
            windowId: sender.tab ? sender.tab.windowId : null,
            displayId: fromScreen ? msg.displayId : null
          });
        }
        case "displays": return { displays: await displays() };
        case "open-screen": return openScreen(sender.tab && sender.tab.windowId).then(() => ({ ok: true }));
      }
      return { error: "unknown" };
    })().then(sendResponse, e => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  });
})();
