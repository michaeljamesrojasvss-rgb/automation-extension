// "Timestamp" view of the settings page. The form edits a working copy; Save writes it.
// The preview and the test box use the working copy, so you can try things before saving.
(() => {
  const $ = id => document.getElementById(id);
  const PREVIEW_REFRESH_MS = 1000;
  const FLASH_MS = 2500;
  const SHORTCUTS_PAGE = "chrome://extensions/shortcuts";
  const DATE_FORMAT_EXAMPLES = ["YYYY-MM-DD", "MM/DD/YYYY", "M/D/YYYY", "DD-MMM-YYYY", "MMM D, YYYY", "ddd MM/DD"];
  const TIME_FORMAT_EXAMPLES = ["hh:mm A", "h:mm A", "HH:mm", "hh:mm:ss A", "h:mma"];

  let S = null, dirty = false;

  function flash(msg) { $("sflash").textContent = msg; setTimeout(() => { if ($("sflash").textContent === msg) $("sflash").textContent = ""; }, FLASH_MS); }
  function setDirty(v) { dirty = v; $("sdirty").textContent = v ? "Unsaved changes" : ""; }
  const fillOptions = (sel, entries) => { sel.innerHTML = ""; for (const [v, label] of entries) { const o = document.createElement("option"); o.value = v; o.textContent = label; sel.appendChild(o); } };
  const fillDatalist = (id, values) => { $(id).innerHTML = ""; for (const v of values) { const o = document.createElement("option"); o.value = v; $(id).appendChild(o); } };

  // ----- static parts of the form -----
  fillOptions($("stzmode"), Object.entries(StampConfig.TZ_LABEL_MODES));
  fillOptions($("spos"), Object.entries(StampConfig.POSITIONS));
  fillOptions($("safter"), Object.entries(StampConfig.AFTER_LABELS));
  fillDatalist("stzlist", Intl.supportedValuesOf ? Intl.supportedValuesOf("timeZone") : []);
  fillDatalist("sdatelist", DATE_FORMAT_EXAMPLES);
  fillDatalist("stimelist", TIME_FORMAT_EXAMPLES);

  for (const [k, t] of Object.entries(StampConfig.TRIGGERS)) {
    const l = document.createElement("label"), c = document.createElement("input"), help = document.createElement("div");
    c.type = "checkbox"; c.dataset.trigger = k; c.onchange = () => { setDirty(true); renderShortcut(); };
    const b = document.createElement("b"); b.textContent = t.label;
    help.className = "help"; help.style.margin = "0 0 6px 22px"; help.textContent = t.help;
    l.append(c, " ", b); $("striggers").append(l, help);
  }
  for (const [name, t] of Object.entries(StampTokens)) {
    const b = document.createElement("button"); b.type = "button"; b.textContent = `{{${name}}}`; b.title = t.help;
    b.onclick = () => {
      const i = $("stemplate"), a = i.selectionStart, z = i.selectionEnd;
      i.value = i.value.slice(0, a) + b.textContent + i.value.slice(z);
      i.focus(); i.selectionStart = i.selectionEnd = a + b.textContent.length; changed();
    };
    $("schips").appendChild(b);
  }

  // ----- settings <-> form -----
  function toForm() {
    const p = S.presets[S.active];
    $("sname").value = S.name; $("stz").value = S.timeZone;
    $("stzmode").value = S.tzLabel.mode; $("stztext").value = S.tzLabel.text;
    $("stemplate").value = p.template; $("sdate").value = p.dateFormat; $("stime").value = p.timeFormat;
    $("spos").value = S.position; $("safter").value = S.after; $("strig").value = S.typedTrigger;
    for (const c of document.querySelectorAll("#striggers input")) c.checked = !!S.triggers[c.dataset.trigger];
    $("ssites").value = S.sites.join("\n");
    renderPresets(); setDirty(false); changed(false);
  }
  function fromForm() {
    const s = StampConfig.clone(S);
    s.name = $("sname").value.trim(); s.timeZone = $("stz").value.trim();
    s.tzLabel = { mode: $("stzmode").value, text: $("stztext").value };
    s.presets[s.active] = { template: $("stemplate").value, dateFormat: $("sdate").value, timeFormat: $("stime").value };
    s.position = $("spos").value; s.after = $("safter").value; s.typedTrigger = $("strig").value;
    s.triggers = Object.fromEntries([...document.querySelectorAll("#striggers input")].map(c => [c.dataset.trigger, c.checked]));
    s.sites = $("ssites").value.split("\n").map(x => x.trim()).filter(Boolean);
    return s;
  }
  function renderPresets() {
    fillOptions($("spreset"), Object.keys(S.presets).map(n => [n, n]));
    $("spreset").value = S.active;
  }

  // ----- preview + checks -----
  function problems(s) {
    const out = [];
    if (!StampConfig.isValidTimeZone(s.timeZone)) out.push(`"${s.timeZone}" is not a time zone Chrome knows (pick one from the list).`);
    if (!s.name && StampFormat.usedTokens(s.presets[s.active].template).includes("name")) out.push("Your name is empty, so nothing is inserted until you add it.");
    if (s.triggers.typed && !s.typedTrigger.trim()) out.push("Type-to-expand is on but the trigger text is empty.");
    const bad = s.sites.filter(x => !StampConfig.toMatchPattern(x));
    if (bad.length) out.push("Not a site: " + bad.join(", "));
    return out;
  }
  function renderPreview() {
    if (!S) return;
    const raw = fromForm(), issues = problems(raw), s = StampConfig.normalize(raw);
    s.presets[s.active] = StampConfig.normalizePreset(raw.presets[raw.active]);
    try { $("spreview").textContent = StampFormat.formatStamp(s, new Date()); } catch (e) { $("spreview").textContent = "(can't build the stamp: " + e.message + ")"; }
    $("sproblems").textContent = issues.join("  ");
    $("strigshow").textContent = s.typedTrigger;
  }
  function changed(markDirty = true) { if (markDirty) setDirty(true); renderPreview(); }
  for (const id of ["sname", "stz", "stzmode", "stztext", "stemplate", "sdate", "stime", "spos", "safter", "strig", "ssites"]) $(id).addEventListener("input", () => changed());
  setInterval(renderPreview, PREVIEW_REFRESH_MS);

  // ----- keyboard shortcut (Chrome owns the key) -----
  async function renderShortcut() {
    const cmd = (await chrome.commands.getAll()).find(c => c.name === StampConfig.COMMAND);
    const key = cmd && cmd.shortcut;
    const on = $("striggers").querySelector('[data-trigger="shortcut"]').checked;
    $("sshortcut").textContent = key ? `Current key: ${key}` : "No key set yet.";
    $("sshortcut").style.color = on && !key ? "#a4262c" : "";
  }
  $("sshortcutset").onclick = () => chrome.tabs.create({ url: SHORTCUTS_PAGE });
  window.addEventListener("focus", renderShortcut);   // coming back from the shortcuts page

  // ----- save / presets -----
  // Chrome must allow each new site; it asks once (needs the click of the Save button).
  async function requestSites(sites) {
    const origins = sites.map(StampConfig.toMatchPattern).filter(Boolean);
    const missing = [];
    for (const o of origins) if (!(await chrome.permissions.contains({ origins: [o] }))) missing.push(o);
    if (!missing.length) return true;
    try { return await chrome.permissions.request({ origins: missing }); } catch (e) { return false; }
  }
  $("ssave").onclick = async () => {
    const raw = fromForm(), issues = problems(raw);
    if (!StampConfig.isValidTimeZone(raw.timeZone)) { alert(issues[0]); return; }
    const granted = await requestSites(raw.sites);
    S = StampConfig.normalize(raw); await StampConfig.save(S); toForm();
    flash(granted ? "Saved. Refresh open Salesforce tabs once." : "Saved, but Chrome did not allow some sites, so the timestamp won't work there.");
  };
  $("spreset").onchange = async () => {
    if (dirty && !confirm("Discard unsaved changes?")) { $("spreset").value = S.active; return; }
    S.active = $("spreset").value; await StampConfig.save(S); toForm();
  };
  $("ssaveNew").onclick = async () => {
    const name = (prompt("Name for the new timestamp format:") || "").trim();
    if (!name) return;
    if (S.presets[name] && !confirm(`A format named "${name}" already exists. Overwrite it?`)) return;
    const raw = fromForm();
    raw.presets[name] = raw.presets[raw.active]; raw.presets[raw.active] = S.presets[S.active];   // the old preset keeps its saved text
    raw.active = name; S = StampConfig.normalize(raw); await StampConfig.save(S); toForm(); flash("Saved as " + name);
  };
  $("sdel").onclick = async () => {
    if (Object.keys(S.presets).length <= 1) { alert("You need at least one format."); return; }
    if (!confirm(`Delete format "${S.active}"?`)) return;
    delete S.presets[S.active]; S.active = Object.keys(S.presets)[0]; await StampConfig.save(S); toForm(); flash("Deleted");
  };
  $("sreset").onclick = async () => {
    if (!confirm("Restore all timestamp settings to the defaults? Your name and saved formats will be cleared.")) return;
    S = StampConfig.clone(StampConfig.DEFAULTS); await StampConfig.save(S); toForm(); renderShortcut(); flash("Defaults restored");
  };
  window.addEventListener("beforeunload", e => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });

  // ----- test box: same insert code the pages use, with the unsaved settings -----
  const testSettings = () => { const raw = fromForm(), s = StampConfig.normalize(raw); s.presets[s.active] = StampConfig.normalizePreset(raw.presets[raw.active]); return s; };
  $("stestbtn").addEventListener("mousedown", e => e.preventDefault());
  $("stestbtn").onclick = () => { const s = testSettings(); $("stest").focus(); StampInsert.insert($("stest"), StampFormat.buildInsertText(s, new Date()), s.position); };
  let testBusy = false;
  $("stest").addEventListener("input", e => {
    if (testBusy || e.isComposing || !e.inputType || !e.inputType.startsWith("insert")) return;
    const s = testSettings();
    if (!StampInsert.selectTypedTrigger($("stest"), s.typedTrigger)) return;
    testBusy = true;
    try { StampInsert.insert($("stest"), StampFormat.buildInsertText(s, new Date()), "cursor"); } finally { testBusy = false; }
  });

  StampConfig.load().then(s => { S = s; toForm(); renderShortcut(); });
})();
