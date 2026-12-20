// Timestamp placeholders: {{name}} in a template is replaced by STAMP tokens' value(ctx).
// Adding a placeholder = adding one entry here; the settings page lists them automatically.
// ctx = { parts, settings, preset, formatDate(pattern) } (built in stamp-format.js)
globalThis.StampTokens = globalThis.StampTokens || {
  date:    { help: "the date, in the Date format below",           value: ctx => ctx.formatDate(ctx.preset.dateFormat) },
  time:    { help: "the time, in the Time format below",           value: ctx => ctx.formatDate(ctx.preset.timeFormat) },
  tz:      { help: "time zone label (e.g. CST / CDT)",             value: ctx => ctx.settings.tzLabel.mode === "fixed" ? ctx.settings.tzLabel.text : ctx.parts.timeZoneName },
  name:    { help: "your name from the settings",                  value: ctx => ctx.settings.name },
  weekday: { help: "day of the week (e.g. Monday)",                value: ctx => ctx.formatDate("dddd") }
};
if (typeof module !== "undefined") module.exports = globalThis.StampTokens;
