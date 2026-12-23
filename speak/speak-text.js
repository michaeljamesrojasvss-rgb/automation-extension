// Read aloud: text helpers (no Chrome APIs, so node can test them).
// Loaded by background.js with importScripts; node tests require() it.
(function (root) {
  const MAX_CHUNK = 200;          // characters per piece; some voices stop after ~15 seconds of speech
  const NORMAL_RATE = 1;
  const SLOW_RATE = 0.6;          // second read of the same text, to hear each sound
  const REPEAT_WINDOW_MS = 60000; // a click within this long after it finished counts as "again"

  // One line of plain text: runs of spaces, tabs and line breaks become one space.
  function clean(text) {
    return String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  }

  // Splits text into pieces of at most `max` characters: at sentence ends first,
  // then at a comma or space, and only cuts a word when it has no space at all.
  function chunks(text, max = MAX_CHUNK) {
    const t = clean(text);
    if (!t) return [];
    const sentences = t.match(/[^.!?…。！？]+(?:[.!?…。！？]+["'”’)\]]*|$)\s*/g) || [t];
    const out = [];
    let cur = "";
    const push = s => { s = s.trim(); if (s) out.push(s); };
    for (const s of sentences) {
      if ((cur + s).trim().length <= max) { cur += s; continue; }
      push(cur); cur = "";
      let rest = s.trim();
      while (rest.length > max) {
        const head = rest.slice(0, max + 1);
        let cut = Math.max(head.lastIndexOf(", "), head.lastIndexOf("; "));
        if (cut > 0) cut += 1;                      // keep the comma with the first part
        else cut = head.lastIndexOf(" ");
        if (cut <= 0) cut = max;                    // one very long word
        push(rest.slice(0, cut));
        rest = rest.slice(cut).trim();
      }
      cur = rest + " ";
    }
    push(cur);
    return out;
  }

  // What a click on "Read aloud" should do, given the last thing read.
  //   last: { text, speaking, endedAt, rate } or null
  // Returns { action: "stop" } or { action: "speak", text, rate }.
  function decide(last, text, now = Date.now()) {
    const t = clean(text);
    if (!t) return { action: "none" };
    const same = !!last && last.text === t;
    if (same && last.speaking) return { action: "stop" };
    const again = same && !last.speaking && now - (last.endedAt || 0) <= REPEAT_WINDOW_MS;
    return { action: "speak", text: t, rate: again ? SLOW_RATE : NORMAL_RATE };
  }

  const api = { MAX_CHUNK, NORMAL_RATE, SLOW_RATE, REPEAT_WINDOW_MS, clean, chunks, decide };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SpeakText = api;
})(typeof self !== "undefined" ? self : this);
