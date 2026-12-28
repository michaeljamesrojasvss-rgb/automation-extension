// "Speed" view of the settings page: the fields come from speed-config.js (saved as soon as one changes).
(async () => {
  const $ = id => document.getElementById(id);
  const FLASH_MS = 2500;
  const flash = msg => { $("sflash").textContent = msg; setTimeout(() => { if ($("sflash").textContent === msg) $("sflash").textContent = ""; }, FLASH_MS); };
  const box = $("speedFields");
  for (const [k, [, min, max, label, unit, help]] of Object.entries(SpeedConfig.FIELDS)) {
    const row = document.createElement("div"), l = document.createElement("label"), i = document.createElement("input"), h = document.createElement("p");
    row.className = "row";
    i.type = "number"; i.id = "speed_" + k; i.min = min; i.max = max; i.style.width = "80px";
    l.append(label + " ", i, " " + unit);
    h.className = "help"; h.textContent = help;
    row.append(l);
    box.append(row, h);
    i.onchange = save;
  }
  const draw = s => { for (const k of Object.keys(SpeedConfig.FIELDS)) $("speed_" + k).value = s[k]; };
  async function save() {
    const raw = Object.fromEntries(Object.keys(SpeedConfig.FIELDS).map(k => [k, $("speed_" + k).value]));
    const s = SpeedConfig.normalize(raw);
    await SpeedConfig.save(s);
    draw(s);
    flash("Saved");
  }
  draw(await SpeedConfig.load());
  $("speedReset").onclick = async () => { await SpeedConfig.save(SpeedConfig.DEFAULTS); draw(SpeedConfig.DEFAULTS); flash("Back to the usual"); };
  SpeedConfig.onChange(draw);
})();
