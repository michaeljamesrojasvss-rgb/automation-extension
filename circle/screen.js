// Circle to Copilot on any screen (both monitors): Chrome's own screen picker lists every monitor and app window.
// We take ONE still frame of the picked screen, stop sharing at once, then show that frame full-screen on the same
// monitor so you can drag a box on it. The cut-out goes to Copilot, whose window opens beside the box on that monitor.
(() => {
  const $ = id => document.getElementById(id);
  const CHIPS = [
    ["Explain", "Explain what this is and anything I should know."],
    ["Summarize", "Summarize this in a few short points."],
    ["Translate", "Translate this to English."],
    ["Answer it", "Answer the question or solve the problem shown here."]
  ];
  let frame = null;          // full-size canvas of the captured screen
  let display = null;        // the monitor it came from (null when an app window was picked)
  let fitted = null;         // where the frame is drawn in the window
  let busy = false;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const win = () => new Promise(r => chrome.windows.getCurrent(w => r(w)));
  const updateWin = (id, o) => new Promise(r => chrome.windows.update(id, o, w => { void chrome.runtime.lastError; r(w); }));
  const displays = () => new Promise(r => { try { chrome.system.display.getInfo(d => { void chrome.runtime.lastError; r(d || []); }); } catch { r([]); } });
  const fail = text => { const p = $("introText"); p.textContent = text; p.className = "err"; $("pick").textContent = "Try again"; };

  function choose() {
    return new Promise(resolve => {
      try { chrome.desktopCapture.chooseDesktopMedia(["screen", "window"], id => resolve(id || "")); }
      catch (e) { resolve(""); }
    });
  }

  async function grabFrame(track) {
    if (window.ImageCapture) { try { return await new ImageCapture(track).grabFrame(); } catch {} }
    const v = document.createElement("video");
    v.muted = true; v.srcObject = new MediaStream([track]);
    await v.play();
    await new Promise(r => v.requestVideoFrameCallback ? v.requestVideoFrameCallback(() => r()) : setTimeout(r, 300));
    return createImageBitmap(v);
  }

  async function pick() {
    const id = await choose();
    if (!id) return fail("No screen was picked. Pick one to circle something on it, or Cancel.");
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: {
        chromeMediaSource: "desktop", chromeMediaSourceId: id, maxWidth: 10000, maxHeight: 10000, maxFrameRate: 5 } } });
    } catch (e) { return fail("Chrome couldn't share that screen: " + (e && e.message || e)); }
    const track = stream.getVideoTracks()[0];
    const w0 = await win();
    const ds = await displays();
    const prefer = CircleCore.displayFor(ds, w0);
    await updateWin(w0.id, { state: "minimized" });   // so this little window isn't in the picture
    await sleep(600);
    let bmp;
    try { bmp = await grabFrame(track); }
    catch (e) { stream.getTracks().forEach(t => t.stop()); await updateWin(w0.id, { state: "normal", focused: true }); return fail("Couldn't take the picture: " + (e && e.message || e)); }
    stream.getTracks().forEach(t => t.stop());       // sharing ends right away
    frame = document.createElement("canvas");
    frame.width = bmp.width; frame.height = bmp.height;
    frame.getContext("2d").drawImage(bmp, 0, 0);

    // show it full-screen on the monitor it came from (or the one this window was on, for an app window)
    display = CircleCore.displayForFrame(ds, bmp.width, bmp.height, prefer);
    const d = display || prefer;
    if (d) await updateWin(w0.id, { state: "normal", left: d.bounds.left, top: d.bounds.top, width: d.bounds.width, height: d.bounds.height });
    await updateWin(w0.id, { state: "fullscreen", focused: true });
    await sleep(250);
    showStage();
  }

  function layout() {
    const c = $("frame");
    fitted = CircleCore.fitContain(frame.width, frame.height, innerWidth, innerHeight);
    c.width = Math.round(fitted.w * devicePixelRatio); c.height = Math.round(fitted.h * devicePixelRatio);
    Object.assign(c.style, { left: fitted.x + "px", top: fitted.y + "px", width: fitted.w + "px", height: fitted.h + "px" });
    c.getContext("2d").drawImage(frame, 0, 0, c.width, c.height);
  }

  function showStage() {
    $("intro").style.display = "none";
    $("stage").style.display = "block";
    layout();
    addEventListener("resize", () => { if (frame) layout(); });
  }

  // ---------------------------------------------------------------- drawing
  let start = null, rect = null;
  const stage = $("stage"), box = $("box");
  stage.addEventListener("mousedown", e => {
    if (e.button !== 0 || busy || $("bar").contains(e.target)) return;
    e.preventDefault();
    $("bar").style.display = "none"; $("hint").style.display = "none"; $("dim").style.display = "none";
    start = { x: e.clientX, y: e.clientY };
    box.style.display = "block";
    move(e);
  });
  const move = e => {
    if (!start) return;
    rect = CircleCore.normRect(start, { x: e.clientX, y: e.clientY });
    Object.assign(box.style, { left: rect.x + "px", top: rect.y + "px", width: rect.w + "px", height: rect.h + "px" });
  };
  stage.addEventListener("mousemove", move);
  stage.addEventListener("mouseup", () => {
    if (!start) return;
    start = null;
    if (!CircleCore.isBox(rect)) { box.style.display = "none"; $("dim").style.display = "block"; $("hint").style.display = "block"; return; }
    showBar();
  });

  function cut() {
    const src = CircleCore.cropPlan(rect, { w: innerWidth, h: innerHeight }, frame.width, frame.height, false);
    if (src.w < 2 || src.h < 2) return null;
    const out = CircleCore.fitSize(src.w, src.h);
    const c = document.createElement("canvas");
    c.width = out.w; c.height = out.h;
    c.getContext("2d").drawImage(frame, src.x, src.y, src.w, src.h, 0, 0, out.w, out.h);
    let url = c.toDataURL("image/png");
    if (url.length > 4 * 1024 * 1024) url = c.toDataURL("image/jpeg", 0.9);
    return url;
  }

  let dataUrl = null;
  function showBar() {
    dataUrl = cut();
    const bar = $("bar");
    $("thumb").src = dataUrl || "";
    $("thumb").style.display = dataUrl ? "" : "none";
    $("msg").textContent = dataUrl ? "" : "The box is outside the picture. Draw it again.";
    $("msg").className = dataUrl ? "" : "err";
    bar.style.display = "block";
    const bw = 380, bh = bar.offsetHeight || 170;
    let y = rect.y + rect.h + 10;
    if (y + bh > innerHeight - 8) y = rect.y - bh - 10;
    if (y < 8) y = Math.max(8, Math.min(innerHeight - bh - 8, rect.y + 10));
    Object.assign(bar.style, { left: Math.max(8, Math.min(innerWidth - bw - 8, rect.x)) + "px", top: y + "px" });
    setTimeout(() => $("q").focus(), 0);
  }

  async function go(question) {
    if (busy || !dataUrl) return;
    busy = true;
    $("msg").className = ""; $("msg").textContent = "Opening Copilot…";
    // full-screen on that monitor, so window coords + screenX/Y are screen coords
    const sx = rect.x * (display ? display.bounds.width / innerWidth : 1);
    const sy = rect.y * (display ? display.bounds.height / innerHeight : 1);
    const anchor = { left: Math.round(screenX + sx), top: Math.round(screenY + sy), width: Math.round(rect.w), height: Math.round(rect.h) };
    const d = display || CircleCore.displayFor(await displays(), anchor);
    let r;
    try { r = await chrome.runtime.sendMessage({ circle: "send", question, text: "", dataUrl, anchor, displayId: d && d.id }); }
    catch (e) { r = { ok: false, error: e && e.message }; }
    if (r && r.ok) { window.close(); return; }
    busy = false;
    $("msg").className = "err"; $("msg").textContent = "Couldn't open Copilot" + (r && r.error ? ": " + r.error : "");
  }

  for (const [label, q] of CHIPS) {
    const b = document.createElement("button"); b.textContent = label; b.addEventListener("click", () => go(q)); $("chips").appendChild(b);
  }
  $("send").addEventListener("click", () => go($("q").value));
  $("q").addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); go($("q").value); } });
  $("barCancel").addEventListener("click", () => window.close());
  $("cancel").addEventListener("click", () => window.close());
  $("pick").addEventListener("click", pick);
  addEventListener("keydown", e => { if (e.key === "Escape") window.close(); });
  pick();                                            // ask straight away
})();
