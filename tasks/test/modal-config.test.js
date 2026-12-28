const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../modal-config.js");
const manifest = require("../../manifest.json");

const keyEv = (key, held = {}, extra = {}) => Object.assign({
  key, ctrlKey: !!held.ctrl, altKey: !!held.alt, shiftKey: !!held.shift, metaKey: !!held.meta, repeat: false,
  getModifierState: k => k === "AltGraph" && !!extra.altGr
}, extra);
// Drives a chord through a list of steps: ["d"|"u", key, heldAfterTheEvent, time] or ["tick", time] or ["click"] or ["blur"].
function play(settings, steps) {
  const s = M.normalize(settings);
  const c = M.createChord(() => s);
  const out = [];
  for (const st of steps) {
    let r;
    if (st[0] === "d") r = c.down(keyEv(st[1], st[2]), st[3] || 0);
    else if (st[0] === "u") r = c.up(keyEv(st[1], st[2]), st[3] || 0);
    else if (st[0] === "tick") r = c.tick(st[1]);
    else if (st[0] === "click") r = c.pointer();
    else if (st[0] === "blur") r = c.blur();
    if (r && r.action) out.push(r.action);
  }
  return out;
}
const CA = { ctrl: true, alt: true }, C = { ctrl: true }, A = { alt: true };

test("defaults: on, Ctrl+Alt alone, press to toggle, in the middle; every number from its spec", () => {
  const d = M.normalize(undefined);
  assert.equal(d.on, true);
  assert.equal(d.mode, "toggle");
  assert.deepEqual(d.mods, { ctrl: true, alt: true, shift: false, meta: false });
  assert.equal(d.key, "");
  assert.equal(d.position, "center");
  assert.equal(d.command, "panel");
  assert.equal(d.allSites, false);
  assert.equal(d.syncOpen, false);
  assert.equal(d.syncFocus, false);
  for (const [k, [def]] of Object.entries(M.NUMBERS)) assert.equal(d[k], def, k);
  assert.equal(M.label(d), "Ctrl+Alt");
});
test("repairs bad values, clamps numbers, keeps good ones", () => {
  const s = M.normalize({ mode: "x", position: "under", width: 99999, height: "50", backdrop: -4, opacity: "abc", mods: { shift: true }, key: " ", command: "popup", allSites: 1 });
  assert.equal(s.mode, "toggle");
  assert.equal(s.position, "center");
  assert.equal(s.width, M.NUMBERS.width[2]);
  assert.equal(s.height, 50);
  assert.equal(s.backdrop, 0);
  assert.equal(s.opacity, M.NUMBERS.opacity[0]);
  assert.deepEqual(s.mods, { ctrl: false, alt: false, shift: true, meta: false });
  assert.equal(s.key, "Space");
  assert.equal(s.command, "popup");
  assert.equal(s.allSites, false);
  assert.deepEqual(M.normalize({ mods: {} }).mods, M.DEFAULTS.mods);
  assert.equal(M.normalize({ syncOpen: true, syncFocus: "yes" }).syncOpen, true);
  assert.equal(M.normalize({ syncOpen: true, syncFocus: "yes" }).syncFocus, false);   // no modifier at all: back to the default
});
test("key names", () => {
  assert.equal(M.normKey("K"), "k");
  assert.equal(M.normKey("f2"), "F2");
  assert.equal(M.normKey("Control"), "");
  assert.equal(M.normKey("enter"), "Enter");
  assert.equal(M.label(M.normalize({ mods: { ctrl: true, shift: true }, key: "k" })), "Ctrl+Shift+K");
});

test("toggle: Ctrl+Alt pressed together and let go opens; again closes", () => {
  assert.deepEqual(play({}, [["d", "Control", C, 0], ["d", "Alt", CA, 20], ["u", "Alt", C, 150], ["u", "Control", {}, 160]]), ["toggle"]);
  assert.deepEqual(play({}, [["d", "Alt", A], ["d", "Control", CA], ["u", "Control", A], ["u", "Alt", {}],
    ["d", "Alt", A], ["d", "Control", CA], ["u", "Alt", C], ["u", "Control", {}]]), ["toggle", "toggle"]);
});
test("toggle: Ctrl+Alt+key, Ctrl+Alt+Del, Ctrl+Alt+click, an extra Shift, or a long press never open it", () => {
  assert.deepEqual(play({}, [["d", "Control", C], ["d", "Alt", CA], ["d", "t", CA], ["u", "t", CA], ["u", "Alt", C], ["u", "Control", {}]]), []);
  assert.deepEqual(play({}, [["d", "Control", C], ["d", "Alt", CA], ["d", "Delete", CA], ["blur"]]), []);
  assert.deepEqual(play({}, [["d", "Control", C], ["d", "Alt", CA], ["click"], ["u", "Alt", C], ["u", "Control", {}]]), []);
  assert.deepEqual(play({}, [["d", "Control", C], ["d", "Alt", CA], ["d", "Shift", { ctrl: true, alt: true, shift: true }], ["u", "Shift", CA], ["u", "Alt", C], ["u", "Control", {}]]), []);
  assert.deepEqual(play({}, [["d", "Control", C, 0], ["d", "Alt", CA, 10], ["u", "Alt", C, 5000], ["u", "Control", {}, 5010]]), []);
  assert.deepEqual(play({ tapMaxMs: 0 }, [["d", "Control", C, 0], ["d", "Alt", CA, 10], ["u", "Alt", C, 5000]]), ["toggle"]);
  // Ctrl+C then Alt while Ctrl is still down: still the copy, not the pop-up
  assert.deepEqual(play({}, [["d", "Control", C], ["d", "c", C], ["u", "c", C], ["d", "Alt", CA], ["u", "Alt", C], ["u", "Control", {}]]), []);
  // ...but the next clean press works
  assert.deepEqual(play({}, [["d", "Control", C], ["d", "c", C], ["u", "Control", {}], ["d", "Control", C], ["d", "Alt", CA], ["u", "Alt", C]]), ["toggle"]);
});
test("Ctrl or Alt alone, and AltGr, do nothing", () => {
  assert.deepEqual(play({}, [["d", "Control", C], ["u", "Control", {}], ["d", "Alt", A], ["u", "Alt", {}]]), []);
  const s = M.normalize({}), c = M.createChord(() => s);
  c.down(keyEv("Control", C, { altGr: true }), 0);
  c.down(keyEv("Alt", CA, { altGr: true }), 1);
  assert.equal(c.up(keyEv("Alt", C, { altGr: true }), 50), null);
});
test("a lost key-up (Ctrl+Alt+Del, switching windows) can't stop the next press", () => {
  assert.deepEqual(play({}, [["d", "Control", C], ["d", "Alt", CA], ["d", "Delete", CA],
    ["d", "Control", C], ["d", "Alt", CA], ["u", "Alt", C]]), ["toggle"]);
});
test("off: nothing at all", () => {
  assert.deepEqual(play({ on: false }, [["d", "Control", C], ["d", "Alt", CA], ["u", "Alt", C]]), []);
});

test("hold: shows after the delay while held, hides on letting go", () => {
  assert.deepEqual(play({ mode: "hold" }, [["d", "Control", C, 0], ["d", "Alt", CA, 10], ["tick", 100], ["tick", 260], ["u", "Alt", C, 900], ["u", "Control", {}, 910]]),
    ["arm", "show", "hide"]);
});
test("hold: a quick Ctrl+Alt+key never shows it", () => {
  assert.deepEqual(play({ mode: "hold" }, [["d", "Control", C, 0], ["d", "Alt", CA, 10], ["d", "t", CA, 60], ["tick", 260], ["u", "Alt", C, 300]]), ["arm"]);
  assert.deepEqual(play({ mode: "hold" }, [["d", "Control", C, 0], ["d", "Alt", CA, 10], ["u", "Alt", C, 100], ["tick", 260]]), ["arm"]);
});
test("hold: losing the window while shown hides it", () => {
  assert.deepEqual(play({ mode: "hold" }, [["d", "Control", C, 0], ["d", "Alt", CA, 0], ["tick", 300], ["blur"]]), ["arm", "show", "hide"]);
});

test("with a key: Ctrl+Alt+Space toggles on the key; the modifiers alone don't", () => {
  const s = { key: "Space" };
  assert.deepEqual(play(s, [["d", "Control", C], ["d", "Alt", CA], ["u", "Alt", C], ["u", "Control", {}]]), []);
  assert.deepEqual(play(s, [["d", "Control", C], ["d", "Alt", CA], ["d", " ", CA], ["u", " ", CA]]), ["toggle"]);
  assert.deepEqual(play(s, [["d", "Control", C], ["d", " ", C]]), []);                    // Ctrl+Space is not it
  assert.deepEqual(play({ key: "Space", mode: "hold" }, [["d", "Control", C], ["d", "Alt", CA], ["d", " ", CA, 0], ["tick", 300], ["u", " ", CA, 500]]), ["arm", "show", "hide"]);
});

test("the page script runs in every frame of the work sites; all websites can be asked for", () => {
  const entry = manifest.content_scripts.find(c => c.js.includes("tasks/modal-content.js"));
  assert.ok(entry && entry.all_frames);
  assert.deepEqual(entry.js, M.SCRIPT_FILES);
  assert.ok(manifest.optional_host_permissions.includes(M.ALL_SITES));
  assert.ok(manifest.web_accessible_resources.some(r => r.resources.includes("tasks/tasks.html")));
});
