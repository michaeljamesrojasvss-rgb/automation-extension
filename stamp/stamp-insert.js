// Timestamp: putting text into the box being typed in. Works for <textarea>, text <input> and
// rich-text (contenteditable) boxes, including ones inside Salesforce Lightning's shadow DOM.
// Uses the browser's own "insertText" first, so Ctrl+Z works and the page notices the change.
globalThis.StampInsert = globalThis.StampInsert || (() => {
  const TEXT_INPUT_TYPES = new Set(["text", "search", ""]);
  const NEWLINE = "\n";

  // The focused element, looking inside open shadow roots.
  function deepActiveElement(doc = document) {
    let el = doc.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    return el;
  }

  const isTextField = el => !!el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && TEXT_INPUT_TYPES.has((el.getAttribute("type") || "").toLowerCase())));
  const isRich = el => !!el && el.isContentEditable;
  const isEditable = el => !!el && !el.disabled && !el.readOnly && (isTextField(el) || isRich(el));
  const isMultiLine = el => !!el && (el.tagName === "TEXTAREA" || isRich(el));

  // The editable element an event happened in (through shadow DOM).
  function editableFromEvent(e) {
    for (const n of e.composedPath()) if (n.nodeType === 1 && isEditable(n)) return n;
    return null;
  }

  // The selection object that sees inside el's shadow root (Chrome).
  function selectionFor(el) {
    const root = el.getRootNode();
    return (root && root !== document && typeof root.getSelection === "function") ? root.getSelection() : window.getSelection();
  }

  const isEmpty = el => (isTextField(el) ? el.value : el.innerText).trim() === "";
  const fire = (el, data) => {
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data }));
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  };

  function caretToStart(el) {
    el.focus();
    if (isTextField(el)) { el.setSelectionRange(0, 0); return; }
    const sel = selectionFor(el), r = document.createRange();
    r.selectNodeContents(el); r.collapse(true);
    sel.removeAllRanges(); sel.addRange(r);
  }

  // Replace the current selection (or caret) with text.
  function insertAtSelection(el, text) {
    el.focus();
    const before = isTextField(el) ? el.value : el.innerHTML;
    let ok = false;
    try { ok = document.execCommand("insertText", false, text); } catch (e) { ok = false; }
    const changed = (isTextField(el) ? el.value : el.innerHTML) !== before;
    if (ok && changed) return;
    if (isTextField(el)) {                       // fallback: set the value ourselves and tell the page
      el.setRangeText(text, el.selectionStart, el.selectionEnd, "end");
      fire(el, text);
      return;
    }
    const sel = selectionFor(el);
    if (!sel.rangeCount) return;
    const r = sel.getRangeAt(0);
    r.deleteContents();
    const frag = document.createDocumentFragment();
    text.split(NEWLINE).forEach((line, i) => { if (i) frag.appendChild(document.createElement("br")); if (line) frag.appendChild(document.createTextNode(line)); });
    const last = frag.lastChild;
    r.insertNode(frag);
    if (last) { r.setStartAfter(last); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); }
    fire(el, text);
  }

  function caretBack(el, chars) {
    if (isTextField(el)) { const p = Math.max(0, el.selectionStart - chars); el.setSelectionRange(p, p); return; }
    const sel = selectionFor(el);
    for (let i = 0; i < chars; i++) sel.modify("move", "backward", "character");
  }

  // position: "cursor" | "top". At the top of a box that already has text, the old text is
  // pushed onto its own line below and the caret stays right after the stamp.
  function insert(el, text, position) {
    if (!isEditable(el)) return false;
    if (position === "top") {
      const hadText = !isEmpty(el);
      caretToStart(el);
      if (hadText && isMultiLine(el)) { insertAtSelection(el, text + NEWLINE); caretBack(el, NEWLINE.length); return true; }
    }
    insertAtSelection(el, text);
    return true;
  }

  // If the text just before the caret is `trigger`, select it (so the next insert replaces it).
  function selectTypedTrigger(el, trigger) {
    if (!trigger) return false;
    if (isTextField(el)) {
      const end = el.selectionStart;
      if (end !== el.selectionEnd || end < trigger.length) return false;
      if (el.value.slice(end - trigger.length, end) !== trigger) return false;
      el.setSelectionRange(end - trigger.length, end);
      return true;
    }
    const sel = selectionFor(el);
    if (!sel.rangeCount || !sel.isCollapsed) return false;
    const node = sel.anchorNode, off = sel.anchorOffset;
    if (!node || node.nodeType !== 3 || off < trigger.length) return false;
    if (node.nodeValue.slice(off - trigger.length, off) !== trigger) return false;
    const r = document.createRange();
    r.setStart(node, off - trigger.length); r.setEnd(node, off);
    sel.removeAllRanges(); sel.addRange(r);
    return true;
  }

  return { deepActiveElement, isEditable, isMultiLine, editableFromEvent, insert, selectTypedTrigger };
})();
