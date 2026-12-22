// Tasks: the keyboard shortcut opens the Tasks side panel.
// sidePanel.open must be called straight from the shortcut (no await before it), or Chrome refuses it.
(() => {
  const OPEN_COMMAND = "open-tasks";             // must match the "commands" key in manifest.json
  const TAB_URL = "tasks/tasks.html?view=tab";

  const openInTab = () => chrome.tabs.create({ url: chrome.runtime.getURL(TAB_URL) });

  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== OPEN_COMMAND) return;
    if (!tab || !chrome.sidePanel) { openInTab(); return; }
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(openInTab);
  });
})();
