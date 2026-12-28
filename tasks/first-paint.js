// Runs while tasks.html is still loading, before the other scripts: shows the first screen of tasks as it was last
// drawn (kept in this browser's local copy by tasks.js, saveSnap), so opening Tasks never shows an empty panel while the
// saved tasks are read. It can't be clicked; tasks.js replaces it with the real list a moment later.
globalThis.TASKS_SNAP_KEY = "tasksFirstPaint";   // tasks.js saves it under this name
(() => {
  try {
    const s = JSON.parse(localStorage.getItem(globalThis.TASKS_SNAP_KEY) || "null");
    if (!s || s.v !== 1 || typeof s.html !== "string" || !s.html) return;
    const ul = document.getElementById("open");
    ul.innerHTML = s.html;
    ul.classList.add("snap");
  } catch { /* no copy yet: the Loading line shows */ }
})();
