// "Notifications" view of the settings page: where the extension's alerts pop up (saved as soon as you change it).
(async () => {
  const $ = id => document.getElementById(id);
  const FLASH_MS = 2500;
  const flash = msg => { $("aflash").textContent = msg; setTimeout(() => { if ($("aflash").textContent === msg) $("aflash").textContent = ""; }, FLASH_MS); };
  for (const [v, label] of Object.entries(AlertConfig.POSITIONS)) $("apos").append(new Option(label, v));
  for (const [v, label] of Object.entries(AlertConfig.SCREENS)) $("ascreen").append(new Option(label, v));
  const draw = s => {
    $("apos").value = s.position; $("ascreen").value = s.screen; $("afront").checked = s.front;
    $("afront").disabled = $("ascreen").disabled = !AlertConfig.usesWindow(s);
  };
  draw(await AlertConfig.load());
  const save = async () => {
    const s = AlertConfig.norm({ position: $("apos").value, screen: $("ascreen").value, front: $("afront").checked });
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
