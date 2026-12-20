// Timestamp text: pure functions, no page or storage access (unit-tested in stamp/test/).
// The clock is converted to the chosen time zone by Intl, so daylight saving is always right.
globalThis.StampFormat = globalThis.StampFormat || (() => {
  const LOCALE = "en-US";
  const PLACEHOLDER = /\{\{\s*([\w ]+?)\s*\}\}/g;
  // Longest first, so "YYYY" wins over "YY". [text] is literal text.
  const DATE_PATTERN = /\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|hh|h|mm|ss|A|a/g;
  const HOURS_PER_HALF_DAY = 12;
  const pad2 = n => String(n).padStart(2, "0");

  // The wall-clock parts of `date` in `timeZone`.
  function zonedParts(date, timeZone) {
    const get = opts => Object.fromEntries(new Intl.DateTimeFormat(LOCALE, Object.assign({ timeZone }, opts))
      .formatToParts(date).map(p => [p.type, p.value]));
    const n = get({ year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" });
    const names = get({ month: "long", weekday: "long", timeZoneName: "short" });
    return {
      year: Number(n.year), month: Number(n.month), day: Number(n.day),
      hour: Number(n.hour), minute: Number(n.minute), second: Number(n.second),
      monthName: names.month, weekdayName: names.weekday, timeZoneName: names.timeZoneName
    };
  }

  function formatParts(parts, pattern) {
    const h12 = parts.hour % HOURS_PER_HALF_DAY || HOURS_PER_HALF_DAY;
    const isPm = parts.hour >= HOURS_PER_HALF_DAY;
    const map = {
      YYYY: String(parts.year), YY: String(parts.year).slice(-2),
      MMMM: parts.monthName, MMM: parts.monthName.slice(0, 3), MM: pad2(parts.month), M: String(parts.month),
      DD: pad2(parts.day), D: String(parts.day),
      dddd: parts.weekdayName, ddd: parts.weekdayName.slice(0, 3),
      HH: pad2(parts.hour), H: String(parts.hour), hh: pad2(h12), h: String(h12),
      mm: pad2(parts.minute), ss: pad2(parts.second),
      A: isPm ? "PM" : "AM", a: isPm ? "pm" : "am"
    };
    return String(pattern || "").replace(DATE_PATTERN, (m, literal) => literal !== undefined ? literal : map[m]);
  }

  // settings: a normalized StampConfig settings object. Unknown placeholders are left as typed.
  function formatStamp(settings, date = new Date(), tokens = globalThis.StampTokens, presetName) {
    const preset = settings.presets[presetName || settings.active];
    const parts = zonedParts(date, settings.timeZone);
    const ctx = { parts, settings, preset, formatDate: pattern => formatParts(parts, pattern) };
    return preset.template.replace(PLACEHOLDER, (whole, key) => {
      const t = tokens[key.trim().toLowerCase()];
      return t ? String(t.value(ctx) ?? "") : whole;
    });
  }

  // Placeholder names the template uses (to warn about e.g. a missing name).
  function usedTokens(template) {
    return [...String(template).matchAll(PLACEHOLDER)].map(m => m[1].trim().toLowerCase());
  }

  // The full text that goes into the box: stamp + what follows it.
  function buildInsertText(settings, date, tokens) {
    return formatStamp(settings, date, tokens) + globalThis.StampConfig.AFTER[settings.after];
  }

  return { zonedParts, formatParts, formatStamp, usedTokens, buildInsertText };
})();
if (typeof module !== "undefined") module.exports = globalThis.StampFormat;
