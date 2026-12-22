// Tasks page: the same page runs in the side panel and in a full tab (?view=tab).
// All changes go through TaskStore.mutate; every open view redraws from storage changes.
(() => {
  const $ = id => document.getElementById(id);
  const OPEN_COMMAND = "open-tasks";             // must match the "commands" key in manifest.json
  const UNDO_MS = 6000;
  const inTab = new URLSearchParams(location.search).get("view") === "tab";
  let showDone = true;
  let editingId = "";                            // don't redraw under the user while they rename
  let pendingDoc = null;
  let undoTimer = 0;

  if (inTab) { document.body.classList.add("tab"); $("openTab").hidden = true; }

  function row(n) {
    const li = document.createElement("li");
    li.dataset.id = n.id;
    if (n.done) li.classList.add("done");
    const cb = document.createElement("input");
    cb.type = "checkbox"; cb.checked = n.done; cb.title = n.done ? "Mark as not done" : "Mark as done";
    cb.onchange = () => TaskStore.mutate(doc => TaskStore.setDone(doc, n.id, cb.checked));
    const title = document.createElement("span");
    title.className = "title"; title.textContent = n.title;
    title.ondblclick = () => startEdit(title, n);
    const del = document.createElement("button");
    del.className = "del"; del.textContent = "×"; del.title = "Remove task";
    del.onclick = () => remove(n.id);
    li.append(cb, title, del);
    return li;
  }

  function render(doc) {
    if (editingId) { pendingDoc = doc; return; }
    const { open, done } = TaskStore.split(doc);
    const ulOpen = $("open"), ulDone = $("done");
    ulOpen.replaceChildren(...open.map(row));
    if (!open.length) {
      const li = document.createElement("li"); li.className = "empty";
      li.textContent = done.length ? "All done." : "No tasks yet.";
      ulOpen.append(li);
    }
    $("doneHead").hidden = !done.length;
    $("doneHead").textContent = `${showDone ? "▾" : "▸"} Completed (${done.length})`;
    ulDone.hidden = !showDone;
    ulDone.replaceChildren(...done.map(row));
  }

  async function add() {
    const input = $("newTitle"), title = input.value;
    if (!title.trim()) return;
    input.value = "";
    await TaskStore.mutate(doc => TaskStore.addTask(doc, title));
    input.focus();
  }

  function startEdit(el, n) {
    editingId = n.id;
    el.contentEditable = "true";
    el.focus();
    document.getSelection().selectAllChildren(el);
    let cancelled = false;
    const finish = async () => {
      el.contentEditable = "false";
      el.onblur = el.onkeydown = null;
      const text = el.textContent;
      editingId = "";
      if (!cancelled && text.trim() && text.trim() !== n.title) await TaskStore.mutate(doc => TaskStore.setTitle(doc, n.id, text));
      else el.textContent = n.title;
      if (pendingDoc) { const d = pendingDoc; pendingDoc = null; render(d); }
    };
    el.onblur = finish;
    el.onkeydown = e => {
      if (e.key === "Enter") { e.preventDefault(); el.blur(); }
      if (e.key === "Escape") { cancelled = true; el.blur(); }
    };
  }

  async function remove(id) {
    const removed = await TaskStore.mutate(doc => TaskStore.removeTask(doc, id));
    if (!removed) return;
    const bar = $("undo");
    bar.querySelector("span").textContent = `Removed "${removed.node.title}"`;
    bar.querySelector("button").onclick = async () => {
      bar.hidden = true; clearTimeout(undoTimer);
      await TaskStore.mutate(doc => TaskStore.restore(doc, removed));
    };
    bar.hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { bar.hidden = true; }, UNDO_MS);
  }

  async function showShortcut() {
    const cmd = (await chrome.commands.getAll()).find(c => c.name === OPEN_COMMAND);
    if (cmd && cmd.shortcut) $("keys").textContent = cmd.shortcut;
  }

  $("addBtn").onclick = add;
  $("newTitle").onkeydown = e => { if (e.key === "Enter") add(); };
  $("doneHead").onclick = async () => { showDone = !showDone; chrome.storage.local.set({ tasksShowDone: showDone }); render(await TaskStore.load()); };
  $("openTab").onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("tasks/tasks.html?view=tab") });

  TaskStore.onChange(render);
  (async () => {
    const d = await chrome.storage.local.get("tasksShowDone");
    if (d.tasksShowDone === false) showDone = false;
    render(await TaskStore.load());
    showShortcut();
    $("newTitle").focus();
  })();
})();
