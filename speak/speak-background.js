// Read aloud: background side (loaded by background.js with importScripts, after speak-text.js).
// Right-click any highlighted text on any page -> "Read aloud" speaks it with Chrome's own voice (chrome.tts).
// * click it again while it is speaking: stops
// * click it again within a minute after it finished: reads the same text again, slower
// Needs only the "tts" and "contextMenus" permissions: the selected text comes with the click,
// so no page access is needed.
(() => {
  const MENU_ID = "speak-selection";
  const MENU_TITLE = "Read aloud “%s”";
  const ICON = "tasks/timer-128.png";

  let last = null;   // { text, speaking, endedAt, rate, run }
  let runs = 0;      // events from an older read are ignored

  function makeMenu() {
    chrome.contextMenus.remove(MENU_ID, () => {
      void chrome.runtime.lastError;
      chrome.contextMenus.create({ id: MENU_ID, title: MENU_TITLE, contexts: ["selection"] }, () => void chrome.runtime.lastError);
    });
  }
  chrome.runtime.onInstalled.addListener(makeMenu);
  chrome.runtime.onStartup.addListener(makeMenu);

  const isSpeaking = () => new Promise(r => chrome.tts.isSpeaking(v => r(!!v)));

  function tell(message) {
    chrome.notifications.create("speak-error", {
      type: "basic", iconUrl: chrome.runtime.getURL(ICON), title: "Read aloud", message, priority: 0
    }, () => void chrome.runtime.lastError);
  }

  function speak(text, rate) {
    const parts = SpeakText.chunks(text);
    if (!parts.length) return;
    const run = ++runs;
    last = { text, speaking: true, endedAt: 0, rate, run };
    const finish = () => { if (last && last.run === run) { last.speaking = false; last.endedAt = Date.now(); } };
    chrome.tts.stop();
    parts.forEach((part, i) => {
      const final = i === parts.length - 1;
      chrome.tts.speak(part, {
        rate, enqueue: i > 0,
        onEvent: ev => {
          if (ev.type === "error") { finish(); if (last && last.run === run) tell("Chrome couldn't read this aloud" + (ev.errorMessage ? ": " + ev.errorMessage : ".")); }
          else if (ev.type === "interrupted" || ev.type === "cancelled") finish();
          else if (ev.type === "end" && final) finish();
        }
      }, () => {
        const err = chrome.runtime.lastError;
        if (err && last && last.run === run) { finish(); tell("Chrome couldn't read this aloud: " + err.message); }
      });
    });
  }

  chrome.contextMenus.onClicked.addListener(async info => {
    if (info.menuItemId !== MENU_ID) return;
    // the worker may have restarted since the last read: ask Chrome whether it is still speaking
    if (last && last.speaking && !(await isSpeaking())) { last.speaking = false; last.endedAt = last.endedAt || Date.now(); }
    const step = SpeakText.decide(last, info.selectionText);
    if (step.action === "stop") { runs++; chrome.tts.stop(); last.speaking = false; last.endedAt = 0; return; }
    if (step.action === "speak") speak(step.text, step.rate);
  });
})();
