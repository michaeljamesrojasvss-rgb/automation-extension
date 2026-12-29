// Runs while tasks.html is still loading: hides the search box at once when it was turned off in Settings (tasks.js
// keeps that in this browser's local copy), so it never shows and then disappears, moving the list.
globalThis.TASKS_SEARCH_OFF_KEY = "tasksSearchOff";
try { if (localStorage.getItem(globalThis.TASKS_SEARCH_OFF_KEY) === "1") document.getElementById("searchBar").hidden = true; } catch { /* no copy */ }
