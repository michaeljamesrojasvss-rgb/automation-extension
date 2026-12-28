// Top tabs of the settings page. Adding a view = one entry here plus its button and panel in options.html.
const OptionsViews = (() => {
  const VIEWS = {
    status: { button: "topStatus", panel: "viewStatus", hash: "" },
    prompt: { button: "topPrompt", panel: "viewPrompt", hash: "#prompt" },
    stamp:  { button: "topStamp",  panel: "viewStamp",  hash: "#stamp" },
    alerts: { button: "topAlerts", panel: "viewAlerts", hash: "#alerts" },
    speed:  { button: "topSpeed",  panel: "viewSpeed",  hash: "#speed" }
  };
  const DEFAULT_VIEW = "status";
  const el = id => document.getElementById(id);

  function show(name) {
    for (const [k, v] of Object.entries(VIEWS)) {
      el(v.panel).hidden = k !== name;
      el(v.button).classList.toggle("on", k === name);
    }
    history.replaceState(null, "", VIEWS[name].hash || location.pathname);
  }

  for (const [k, v] of Object.entries(VIEWS)) el(v.button).onclick = () => show(k);
  show(Object.keys(VIEWS).find(k => VIEWS[k].hash && VIEWS[k].hash === location.hash) || DEFAULT_VIEW);
  return { show };
})();
