// The small window behind "Snooze…" on a timer notification (Chrome allows only two buttons on a
// notification, so the choices are here). Opened by tasks-background.js as snooze.html#<task id>.
(async () => {
  const $ = id => document.getElementById(id);
  const id = decodeURIComponent(location.hash.slice(1));
  const settings = await TaskTimers.loadSettings();
  const path = TaskStore.pathTo(await TaskStore.load(), id);
  const task = path[path.length - 1];
  if (!task || !task.timer) { window.close(); return; }     // finished or stopped meanwhile

  $("title").textContent = "⏰ " + task.title;
  $("where").textContent = path.slice(0, -1).map(p => p.title).join(" › ") || "Snooze for how long?";
  const finish = async fn => { await TaskStore.mutate(fn); window.close(); };
  $("snoozes").replaceChildren(...TaskTimers.snoozeList(settings).map(secs => {
    const b = document.createElement("button");
    b.textContent = TaskTimers.durLabel(secs);
    b.title = "Snooze for " + TaskTimers.durLabel(secs);
    b.onclick = () => finish(d => TaskTimers.snooze(d, id, secs));
    return b;
  }));
  $("done").onclick = () => finish(d => TaskTimers.setDone(d, id, true, new Date(), settings.foldDone, settings.parentDone));
  document.addEventListener("keydown", e => { if (e.key === "Escape") window.close(); });
  $("snoozes").firstElementChild.focus();
})();
