// "Notifications" view of the settings page: where the extension's alerts pop up (saved as soon as you change it).
(async () => {
  const $ = id => document.getElementById(id);
  const FLASH_MS = 2500;
  const flash = msg => { $("aflash").textContent = msg; setTimeout(() => { if ($("aflash").textContent === msg) $("aflash").textContent = ""; }, FLASH_MS); };
  for (const [v, label] of Object.entries(AlertConfig.POSITIONS)) $("apos").append(new Option(label, v));
  for (const [v, label] of Object.entries(AlertConfig.SCREENS)) $("ascreen").append(new Option(label, v));
  for (const [v, label] of Object.entries(AlertConfig.STYLES)) {
    const l = document.createElement("label"), r = document.createElement("input");
    r.type = "radio"; r.name = "astyle"; r.value = v; r.onchange = () => save();
    l.style.display = "block"; l.style.margin = "4px 0"; l.append(r, " " + label);
    $("astyles").append(l);
  }
  const style = () => (document.querySelector("input[name=astyle]:checked") || {}).value;
  const draw = s => {
    document.querySelectorAll("input[name=astyle]").forEach(r => { r.checked = r.value === s.style; });
    $("apos").value = s.position; $("ascreen").value = s.screen; $("afront").checked = s.front;
    $("awinopts").hidden = !AlertConfig.usesWindow(s);
  };
  draw(await AlertConfig.load());
  const save = async () => {
    const s = AlertConfig.norm({ style: style(), position: $("apos").value, screen: $("ascreen").value, front: $("afront").checked });
    await AlertConfig.save(s);
    draw(s);
    flash("Saved");
  };
  $("apos").onchange = save;
  $("afront").onchange = save;
  $("ascreen").onchange = save;
  $("atest").onclick = () => chrome.runtime.sendMessage({ type: "extAlert", act: "test" }).catch(() => flash("Couldn't reach the extension, try again"));
  chrome.storage.onChanged.addListener((c, area) => { if (area === "local" && c[AlertConfig.STORAGE_KEY]) draw(AlertConfig.norm(c[AlertConfig.STORAGE_KEY].newValue)); });
})();
