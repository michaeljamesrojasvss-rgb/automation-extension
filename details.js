// =====================================================================
// Detail columns: actual ServiceChannel status + dates, attachments (name, when added, by whom,
// WO number and service description read from the PDF) and the site's Salesforce work orders for the same month.
// Loaded by background.js with importScripts. The *Probe functions run INSIDE the web page (they must stay self-contained).
// =====================================================================

const MAX_ATT_READ = 10;              // most attachments opened per WO
const MAX_ATT_BYTES = 12 * 1024 * 1024;

// ---------------------------------------------------------------------
// ServiceChannel: read the WO card, press "View Details", read Attachments & Notes
// ---------------------------------------------------------------------
async function scDetailProbe(id) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const idRe = new RegExp("(?<![A-Za-z0-9])" + esc(String(id)) + "(?![A-Za-z0-9])");
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const DATE_RE = /([A-Z][a-z]{2}) (\d{1,2}), (\d{4})/;
  const monthKey = s => { const m = DATE_RE.exec(s || ""); return m && MON[m[1].toLowerCase()] ? m[3] + "-" + String(MON[m[1].toLowerCase()]).padStart(2, "0") : ""; };
  const docsOf = () => {
    const out = [document];
    (function w(d) { for (const f of d.querySelectorAll("iframe")) { try { if (f.contentDocument && f.contentDocument.body) { out.push(f.contentDocument); w(f.contentDocument); } } catch (e) {} } })(document);
    return out;
  };
  const txt = el => (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  const FILE_RE = /\.(pdf|jpe?g|png|gif|bmp|tiff?|heic|docx?|xlsx?|csv|txt|msg|eml|zip|mp4|mov)$/i;

  // 1) the WO card: smallest block around the tracking number that has a "View Details" button
  let card = null, cardDoc = null;
  const t0 = Date.now();
  while (!card && Date.now() - t0 < 20000) {
    for (const d of docsOf()) {
      const walker = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        if (!n.nodeValue || !idRe.test(n.nodeValue)) continue;
        let a = n.parentElement;
        for (let k = 0; a && k < 16; k++, a = a.parentElement) {
          const hasBtn = [...a.querySelectorAll("a, button, [role=button]")].some(b => /^view details$/i.test(txt(b)));
          if (hasBtn && (a.innerText || "").length < 9000) { card = a; cardDoc = d; break; }
        }
        if (card) break;
      }
      if (card) break;
    }
    if (!card) await sleep(400);
  }
  if (!card) return { err: "could not find the WO card with a View Details button on the page" };

  const lines = (card.innerText || "").split(/\n+/).map(s => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  const out = { status: "", sched: "", work: "", open: "", attCount: null, atts: [], checkIn: "", checkOut: "" };
  // actual status badge, e.g. COMPLETED/CONFIRMED
  const STATUS_RE = /^(COMPLETED|OPEN|IN PROGRESS|PENDING|CANCELLED|CANCELED|INVOICED|ON HOLD|DISPATCH|PARTS|PAID|DECLINED|EXPIRED|MISSED|REJECTED)\b[A-Z0-9 \/&.\-]*$/;
  const okStatus = l => l.length < 70 && STATUS_RE.test(l) && l === l.toUpperCase() && !/\b(DATE|TRACKING|PRIORITY|CATEGORY|TRADE|SUBSCRIBER|INVOICE|NTE)$/.test(l);
  const leafs = [...card.querySelectorAll("*")].filter(e => !e.children.length).map(txt).filter(okStatus);
  const stLine = leafs.find(l => l.includes("/")) || leafs[0] || lines.find(l => okStatus(l) && l.includes("/")) || lines.find(okStatus);
  out.status = stLine || "";
  const dateNear = label => {
    const i = lines.findIndex(l => l.toUpperCase() === label);
    if (i < 0) return "";
    if (i > 0 && DATE_RE.test(lines[i - 1])) return lines[i - 1];
    if (DATE_RE.test(lines[i + 1] || "")) return lines[i + 1];
    return "";
  };
  const full = card.innerText || "";
  const dm = /DESCRIPTION\s*([\s\S]*?)(?=\n\s*(?:RESOLUTION|MOST RECENT NOTE)\b|\n\s*Follow\b|$)/.exec(full);
  out.desc = dm ? dm[1].replace(/\s+/g, " ").trim().slice(0, 500) : "";
  const rm = /RESOLUTION\s*([\s\S]*?)(?=\n\s*(?:MOST RECENT NOTE|Follow)\b|$)/.exec(full);
  out.resolution = rm ? rm[1].replace(/\s+/g, " ").trim().slice(0, 300) : "";
  out.title = lines.find(l => l !== out.status && l.length >= 12 && !DATE_RE.test(l) && !/^(DESCRIPTION|RESOLUTION|MOST RECENT NOTE|Created by)/i.test(l)) || "";
  out.sched = dateNear("SCHEDULED DATE"); out.work = dateNear("WORK DATE"); out.open = dateNear("OPEN DATE");
  out.schedMonth = monthKey(out.sched); out.workMonth = monthKey(out.work);
  const ac = /\bAttachments?\s*(\d+)\b/i.exec((card.innerText || "").replace(/\s+/g, " "));
  if (ac) out.attCount = parseInt(ac[1], 10);

  // 2) open the details panel
  const viewBtn = [...card.querySelectorAll("a, button, [role=button]")].find(b => /^view details$/i.test(txt(b)));
  viewBtn.click();
  const panelReady = () => docsOf().find(d => { const t = (d.body.innerText || ""); return /ATTACHMENTS\s*&\s*NOTES/i.test(t) && (/Download\s+\d+\s+Attachments?/i.test(t) || /Browse Files/i.test(t)); });
  let pdoc = null;
  const t1 = Date.now();
  while (!pdoc && Date.now() - t1 < 25000) { await sleep(400); pdoc = panelReady(); }
  if (!pdoc) return Object.assign(out, { err: "clicked View Details but the Attachments & Notes panel never showed" });

  // make sure the Attachments & Notes tab is the one showing the file list
  if (!/Download\s+\d+\s+Attachments?/i.test(pdoc.body.innerText || "") && out.attCount !== 0) {
    const tab = [...pdoc.querySelectorAll("a, button, li, div, span")].find(e => /^ATTACHMENTS\s*&\s*NOTES$/i.test(txt(e)));
    if (tab) { tab.click(); await sleep(1500); }
  }
  // let the list fill in
  let lastLen = -1, still = 0;
  for (let i = 0; i < 20 && still < 3; i++) { const L = (pdoc.body.innerText || "").length; still = L === lastLen ? still + 1 : 0; lastLen = L; await sleep(400); }

  const ptext = pdoc.body.innerText || "";
  const dl = /Download\s+(\d+)\s+Attachments?/i.exec(ptext);
  if (dl) out.attCount = parseInt(dl[1], 10);

  // 3) attachment entries: file link + the "date by person" line under it
  const metaFor = (el, name) => {
    let a = el.parentElement;
    for (let d = 0; a && d < 6; d++, a = a.parentElement) {
      const t = txt(a);
      const files = t.match(/\.(pdf|jpe?g|png|gif|docx?|xlsx?|msg|eml|txt|heic|zip|csv)\b/gi) || [];
      if (files.length > 2) break;
      const m = /([A-Z][a-z]{2} \d{1,2}, \d{4}(?: \d{1,2}:\d{2})?(?: [A-Z]{2,4})?)\s+by\b\s*(.*)$/.exec(t.split(name).join(" "));
      if (m) return { at: m[1].trim(), by: m[2].trim() };
    }
    return { at: "", by: "" };
  };
  const seen = new Set();
  const push = (el, name, href) => {
    if (!name || name.length > 220 || !FILE_RE.test(name)) return;
    const m = metaFor(el, name), key = name + "|" + m.at;
    if (seen.has(key)) return; seen.add(key);
    out.atts.push({ name, href: /^https?:/i.test(href || "") ? href : "", at: m.at, by: m.by });
  };
  for (const a of pdoc.querySelectorAll("a")) push(a, txt(a), a.href);
  if (!out.atts.length) {                                   // file names that are not links
    for (const e of pdoc.querySelectorAll("span, div, td, li, p")) {
      if (e.children.length) continue;
      push(e, txt(e), "");
    }
  }
  const mIn = [...ptext.matchAll(/check-?in date from [^\n]*? to ([^\n]+)/gi)].pop();
  const mOut = [...ptext.matchAll(/check-?out date from [^\n]*? to ([^\n]+)/gi)].pop();
  out.checkIn = mIn ? mIn[1].trim().slice(0, 60) : ""; out.checkOut = mOut ? mOut[1].trim().slice(0, 60) : "";
  if (out.attCount > 0 && !out.atts.length) out.err = "the panel says there are attachments but none could be read from it";
  return out;
}

// Page-side download of one attachment (same login/cookies as the page). Returns base64.
async function pageFetchB64(href, max) {
  try {
    const r = await fetch(href, { credentials: "include" });
    if (!r.ok) return { err: "HTTP " + r.status };
    const len = Number(r.headers.get("content-length")) || 0;
    if (len > max) return { err: "file too big" };
    const buf = new Uint8Array(await r.arrayBuffer());
    if (buf.length > max) return { err: "file too big" };
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return { b64: btoa(bin), type: r.headers.get("content-type") || "" };
  } catch (e) { return { err: String((e && e.message) || e) }; }
}

// ---------------------------------------------------------------------
// PDF text, best effort and library-free (Flate streams, object streams, ToUnicode maps).
// Scanned/photo PDFs have no text: those are reported as "no readable text".
// ---------------------------------------------------------------------
async function pdfInflate(u8) {
  const ds = new DecompressionStream("deflate");
  const w = ds.writable.getWriter(); w.write(u8).catch(() => {}); w.close().catch(() => {});
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}
const pdfLatin = u8 => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return s; };

function pdfA85(u8) {
  const out = []; let grp = [], i = 0;
  const s = pdfLatin(u8);
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === "~") break;
    if (c <= " ") continue;
    if (c === "z" && !grp.length) { out.push(0, 0, 0, 0); continue; }
    grp.push(c.charCodeAt(0) - 33);
    if (grp.length === 5) { let v = 0; for (const g of grp) v = v * 85 + g; out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); grp = []; }
  }
  if (grp.length > 1) { const n = grp.length; while (grp.length < 5) grp.push(84); let v = 0; for (const g of grp) v = v * 85 + g; const b = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]; out.push(...b.slice(0, n - 1)); }
  return Uint8Array.from(out);
}

function pdfParseCMap(s) {
  const map = new Map(); let bytes = 1;
  const hexStr = h => { h = h.replace(/\s+/g, ""); let o = ""; for (let i = 0; i + 3 < h.length + 0 && i + 4 <= h.length; i += 4) o += String.fromCharCode(parseInt(h.substr(i, 4), 16)); return o; };
  for (const blk of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const m of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) { map.set(parseInt(m[1], 16), hexStr(m[2])); bytes = Math.max(bytes, Math.ceil(m[1].length / 2)); }
  for (const blk of s.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16); bytes = Math.max(bytes, Math.ceil(m[1].length / 2));
      if (hi - lo > 70000) continue;
      if (m[4]) { const base = hexStr(m[4]); for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - lo))); }
      else { const arr = [...m[5].matchAll(/<([0-9A-Fa-f]+)>/g)].map(x => hexStr(x[1])); for (let c = lo; c <= hi && c - lo < arr.length; c++) map.set(c, arr[c - lo]); }
    }
  }
  return { map, bytes };
}

function* pdfTokens(s) {
  const n = s.length; let i = 0;
  while (i < n) {
    const c = s[i];
    if (c <= " ") { i++; continue; }
    if (c === "%") { while (i < n && s[i] !== "\n" && s[i] !== "\r") i++; continue; }
    if (c === "(") {
      let depth = 1, j = i + 1, out = "";
      while (j < n) {
        const d = s[j];
        if (d === "\\") {
          const e = s[j + 1];
          if (e === "n") out += "\n"; else if (e === "r") out += "\r"; else if (e === "t") out += "\t"; else if (e === "b") out += "\b"; else if (e === "f") out += "\f";
          else if (e >= "0" && e <= "7") { let o = e, k = 2; while (k < 4 && s[j + k] >= "0" && s[j + k] <= "7") { o += s[j + k]; k++; } out += String.fromCharCode(parseInt(o, 8) & 255); j += k; continue; }
          else if (e === "\n" || e === "\r") { j += 2; continue; }
          else out += e;
          j += 2; continue;
        }
        if (d === "(") depth++;
        else if (d === ")") { depth--; if (!depth) { j++; break; } }
        out += d; j++;
      }
      yield { t: "s", v: out }; i = j; continue;
    }
    if (c === "<" && s[i + 1] !== "<") {
      const j = s.indexOf(">", i); const h = s.slice(i + 1, j < 0 ? n : j).replace(/\s+/g, "");
      let o = ""; for (let k = 0; k < h.length; k += 2) o += String.fromCharCode(parseInt(h.substr(k, 2).padEnd(2, "0"), 16));
      yield { t: "s", v: o, hex: true }; i = (j < 0 ? n : j) + 1; continue;
    }
    if (c === "<" || c === ">") { i += 2; continue; }
    if (c === "[" || c === "]") { yield { t: c }; i++; continue; }
    if (c === "/") { let j = i + 1; while (j < n && !/[\s\/<>\[\]()]/.test(s[j])) j++; yield { t: "n", v: s.slice(i + 1, j) }; i = j; continue; }
    let j = i; while (j < n && !/[\s\/<>\[\]()%]/.test(s[j])) j++;
    if (j === i) { i++; continue; }
    const w = s.slice(i, j);
    yield /^[+-]?(\d+\.?\d*|\.\d+)$/.test(w) ? { t: "x", v: parseFloat(w) } : { t: "o", v: w };
    i = j;
  }
}

async function pdfText(u8) {
  const raw = pdfLatin(u8);
  const objs = new Map();                                    // num -> { dict, data }
  const startRe = /(\d+)\s+(\d+)\s+obj\b/g; let m; const starts = [];
  while ((m = startRe.exec(raw))) starts.push({ num: parseInt(m[1], 10), at: m.index + m[0].length });
  for (let k = 0; k < starts.length; k++) {
    const body = raw.slice(starts[k].at, k + 1 < starts.length ? starts[k + 1].at : raw.length);
    const sIdx = body.search(/\bstream\r?\n/);
    if (sIdx < 0) { objs.set(starts[k].num, { dict: body, data: null }); continue; }
    const dict = body.slice(0, sIdx);
    const from = starts[k].at + sIdx + body.slice(sIdx).match(/^stream\r?\n/)[0].length;
    let to = raw.indexOf("endstream", from); if (to < 0) to = raw.length;
    const lm = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
    if (lm && from + +lm[1] <= to) to = from + +lm[1]; else while (to > from && (raw[to - 1] === "\n" || raw[to - 1] === "\r")) to--;
    objs.set(starts[k].num, { dict, data: u8.subarray(from, to) });
  }
  const streamCache = new Map();
  const streamOf = async num => {
    if (streamCache.has(num)) return streamCache.get(num);
    const o = objs.get(num); let res = null;
    if (o && o.data) {
      try {
        let d = o.data;
        if (/\/ASCII85Decode|\/A85\b/.test(o.dict)) d = pdfA85(d);
        if (/\/FlateDecode|\/Fl\b/.test(o.dict)) res = pdfLatin(await pdfInflate(d));
        else if (!/\/Filter/.test(o.dict) || /\/ASCII85Decode/.test(o.dict)) res = pdfLatin(d);
      } catch (e) { res = null; }
    }
    streamCache.set(num, res); return res;
  };
  // objects packed inside object streams (PDF 1.5+)
  for (const [num, o] of [...objs]) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict)) continue;
    const s = await streamOf(num); if (!s) continue;
    const N = +(/\/N\s+(\d+)/.exec(o.dict) || [])[1], F = +(/\/First\s+(\d+)/.exec(o.dict) || [])[1];
    if (!N || !F) continue;
    const head = s.slice(0, F).trim().split(/\s+/).map(Number);
    for (let k = 0; k < N; k++) { const on = head[k * 2], off = head[k * 2 + 1], nx = k + 1 < N ? head[(k + 1) * 2 + 1] : s.length - F; if (!objs.has(on)) objs.set(on, { dict: s.slice(F + off, F + nx), data: null }); }
  }
  // fonts: resource name -> ToUnicode map
  const cmaps = new Map();
  const cmapOf = async num => { if (cmaps.has(num)) return cmaps.get(num); const s = await streamOf(num); const c = s ? pdfParseCMap(s) : null; cmaps.set(num, c); return c; };
  const fontNum = new Map();
  const nameRefs = text => { const r = []; for (const x of text.matchAll(/\/([^\s\/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g)) r.push([x[1], +x[2]]); return r; };
  for (const [, o] of objs) {
    for (const f of o.dict.matchAll(/\/Font\s*<<([^>]*)>>/g)) for (const [nm, num] of nameRefs(f[1])) fontNum.set(nm, num);
    for (const f of o.dict.matchAll(/\/Font\s+(\d+)\s+\d+\s+R/g)) { const t = objs.get(+f[1]); if (t) for (const [nm, num] of nameRefs(t.dict)) fontNum.set(nm, num); }
  }
  const fontInfo = async name => {
    const num = fontNum.get(name); const o = num && objs.get(num);
    if (!o) return null;
    const tu = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(o.dict);
    const cm = tu ? await cmapOf(+tu[1]) : null;
    return { cm, wide: /\/Type0\b/.test(o.dict) };
  };
  // content streams in page order
  const pages = [];
  const kidsOf = (d) => { const k = /\/Kids\s*\[([^\]]*)\]/.exec(d); return k ? [...k[1].matchAll(/(\d+)\s+\d+\s+R/g)].map(x => +x[1]) : []; };
  const walk = (num, depth) => { const o = objs.get(num); if (!o || depth > 12) return; if (/\/Type\s*\/Pages\b/.test(o.dict)) kidsOf(o.dict).forEach(k => walk(k, depth + 1)); else if (/\/Type\s*\/Page\b/.test(o.dict)) pages.push(num); };
  const root = [...objs].find(([, o]) => /\/Type\s*\/Pages\b/.test(o.dict) && !/\/Parent/.test(o.dict));
  if (root) walk(root[0], 0);
  if (!pages.length) for (const [num, o] of objs) if (/\/Type\s*\/Page\b/.test(o.dict)) pages.push(num);
  const streams = [];
  for (const p of pages) {
    const c = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(objs.get(p).dict);
    if (c) for (const x of c[1].matchAll(/(\d+)\s+\d+\s+R/g)) streams.push(+x[1]);
  }
  if (!streams.length) for (const [num, o] of objs) if (o.data && !/\/Subtype|\/Type\s*\/(XObject|ObjStm|XRef|Metadata)|\/Length1/.test(o.dict)) streams.push(num);

  let out = "";
  for (const num of streams.slice(0, 40)) {
    const s = await streamOf(num);
    if (!s || !/\bBT\b/.test(s)) continue;
    let font = null, stack = [], lastY = null;
    const show = v => {
      if (font && font.cm && font.cm.map.size) {
        const nb = font.wide ? Math.max(2, font.cm.bytes) : font.cm.bytes;
        for (let i = 0; i < v.length; i += nb) {
          let code = 0; for (let k = 0; k < nb && i + k < v.length; k++) code = code * 256 + (v.charCodeAt(i + k) & 255);
          const u = font.cm.map.get(code); out += u !== undefined ? u : "";
        }
      } else if (font && font.wide) { /* CID font without ToUnicode: not decodable */ }
      else out += v;
    };
    for (const tk of pdfTokens(s)) {
      if (tk.t === "x" || tk.t === "n" || tk.t === "s" || tk.t === "[" || tk.t === "]") { stack.push(tk); if (stack.length > 400) stack.shift(); continue; }
      if (tk.t !== "o") continue;
      const op = tk.v;
      if (op === "Tf") { const nm = stack.filter(x => x.t === "n").pop(); font = nm ? await fontInfo(nm.v) : null; }
      else if (op === "Tj") { const sv = stack.filter(x => x.t === "s").pop(); if (sv) show(sv.v); }
      else if (op === "'" || op === '"') { out += "\n"; const sv = stack.filter(x => x.t === "s").pop(); if (sv) show(sv.v); }
      else if (op === "TJ") {
        let open = stack.map(x => x.t).lastIndexOf("[");
        for (const x of stack.slice(open + 1)) { if (x.t === "s") show(x.v); else if (x.t === "x" && x.v < -230) out += " "; }
      }
      else if (op === "Td" || op === "TD") { const nums = stack.filter(x => x.t === "x").slice(-2); out += nums.length === 2 && Math.abs(nums[1].v) > 0.5 ? "\n" : " "; }
      else if (op === "T*") out += "\n";
      else if (op === "Tm") { const nums = stack.filter(x => x.t === "x").slice(-6); const y = nums.length === 6 ? nums[5].v : null; out += lastY !== null && y !== null && Math.abs(y - lastY) > 0.5 ? "\n" : " "; lastY = y; }
      else if (op === "ET") out += "\n";
      stack = [];
    }
    out += "\n\n";
  }
  return out.replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}

// WO numbers and the "description of service" out of a document's text
function analyzeDocText(text, id, fileName) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  const wos = [];
  const add = x => { if (x && !wos.includes(x)) wos.push(x); };
  const fm = /(?:^|[^A-Za-z])(?:WO|W\/O)[_\s#:\-]*([A-Z]{0,3}-?\d{5,12})/i.exec(fileName || ""); if (fm) add(fm[1]);
  for (const m of t.matchAll(/\b(?:WO|W\/O|work\s*order|tracking|order)\s*(?:#|no\.?|number|num)?\s*[:#\-]?\s*([A-Z]{0,3}-?\d{5,12})\b/gi)) { add(m[1]); if (wos.length >= 6) break; }
  const idStr = String(id).replace(/^WKO-?0*/i, "");
  const hasId = !!idStr && t.includes(idStr);
  let desc = "";
  const pm = /Performed On:\s*(\d{1,2}\/\d{1,2}\/\d{4}(?:\s+\d{1,2}:\d{2}\s*[AP]M)?)/i.exec(t), tm = /Service Type:\s*(.+?)\s+-\s+/i.exec(t);
  const lab = /(description of (?:the )?(?:service|work)(?: performed)?|work (?:performed|description|completed)|service (?:performed|description|details|provided)|scope of work|resolution|comments|summary of (?:work|service))\s*[:\-]\s*/i.exec(t);
  if (lab) desc = t.slice(lab.index + lab[0].length, lab.index + lab[0].length + 300);
  else desc = t.slice(0, 300);
  return { wos, hasId, desc: desc.trim(), performed: pm ? pm[1] : "", stype: tm ? tm[1].slice(0, 60) : "" };
}

async function readAttachments(tabId, atts, id) {
  let n = 0;
  for (const a of atts) {
    if (++n > MAX_ATT_READ) { a.read = "not opened (only the first " + MAX_ATT_READ + " are opened)"; continue; }
    const base = analyzeDocText("", id, a.name); a.wos = base.wos; a.hasId = false; a.desc = "";
    if (/\.(jpe?g|png|gif|bmp|tiff?|heic)$/i.test(a.name)) { a.read = "picture, no text to read"; continue; }
    if (!/\.pdf$/i.test(a.name)) { a.read = "not a PDF, not opened"; continue; }
    if (!a.href) { a.read = "no download link found for this file"; continue; }
    let bytes = null, why = "";
    const pf = await runOn(tabId, pageFetchB64, [a.href, MAX_ATT_BYTES]).catch(e => ({ err: String(e.message || e) }));
    if (pf && pf.b64) { const bin = atob(pf.b64); bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); }
    else {
      why = pf && pf.err ? pf.err : "no answer";
      try {                                                    // second try from the extension itself
        const r = await fetch(a.href, { credentials: "include" });
        if (r.ok) { const buf = new Uint8Array(await r.arrayBuffer()); if (buf.length <= MAX_ATT_BYTES) bytes = buf; else why = "file too big"; }
        else why = "HTTP " + r.status;
      } catch (e) { why = why || String(e.message || e); }
    }
    if (!bytes) { a.read = "could not download (" + why + ")"; continue; }
    if (pdfLatin(bytes.subarray(0, 1024)).indexOf("%PDF") < 0) { a.read = "the link did not return a PDF file"; continue; }
    let text = "";
    try { text = await pdfText(bytes); } catch (e) { a.read = "could not read the PDF (" + (e.message || e) + ")"; continue; }
    const letters = (text.match(/[A-Za-z0-9]/g) || []).length, visible = (text.match(/\S/g) || []).length;
    if (text.length < 15 || !visible || letters / visible < 0.5) { a.read = "no readable text (scanned/photo PDF or unusual encoding)"; continue; }
    const an = analyzeDocText(text, id, a.name);
    a.wos = an.wos; a.hasId = an.hasId; a.desc = an.desc; a.performed = an.performed; a.stype = an.stype; a.read = "ok";
  }
}

async function scDetailStage(tabId, id) {
  const d = await runOn(tabId, scDetailProbe, [id]);
  if (!d) return { err: "no answer from the ServiceChannel page" };
  if (d.atts && d.atts.length) { try { await readAttachments(tabId, d.atts, id); } catch (e) { d.readErr = String(e.message || e); } }
  for (const a of d.atts || []) delete a.href;                 // links are session-bound, no need to store them
  return d;
}

// ---------------------------------------------------------------------
// Salesforce: case page -> its Account (the site) -> "Work Orders (Site)" list, same month as the WO
// ---------------------------------------------------------------------
async function sfAccountProbe(caseNo) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const numRe = new RegExp("(?<!\\d)" + String(caseNo).replace(/[^\d]/g, "") + "(?!\\d)");
  const deepAll = (root, sel, out) => { out = out || []; let all = []; try { root.querySelectorAll(sel).forEach(e => out.push(e)); all = root.querySelectorAll("*"); } catch (e) {} for (const e of all) if (e.shadowRoot) deepAll(e.shadowRoot, sel, out); return out; };
  const parentOf = el => el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
  const own = el => { let t = ""; for (const n of el.childNodes) if (n.nodeType === 3) t += n.nodeValue; return t.replace(/\s+/g, " ").trim(); };
  const ACC = /\/(?:lightning\/r\/(?:Account\/)?|Account\/)(001[A-Za-z0-9]{12,15})/;
  const t0 = Date.now();
  while (Date.now() - t0 < 35000) {
    await sleep(500);
    if (document.readyState !== "complete") continue;
    const body = (document.body && document.body.innerText) || "";
    if (!numRe.test(body)) continue;
    const labels = deepAll(document, "*").filter(e => own(e) === "Account Name");
    for (const l of labels) {
      let a = l;
      for (let d = 0; a && d < 8; d++, a = parentOf(a)) {
        const link = deepAll(a, "a").find(x => ACC.test(x.getAttribute("href") || ""));
        if (link) {
          const href = new URL(link.getAttribute("href"), location.href).href;
          return { accName: (link.innerText || link.textContent || "").replace(/\s+/g, " ").trim(), accUrl: href, accId: ACC.exec(href)[1] };
        }
      }
    }
    if (Date.now() - t0 > 12000 && labels.length === 0 && /Case Information/i.test(body) === false) continue;
  }
  return { err: "could not find the Account Name link on the case page" };
}

async function sfWoLinkProbe() {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const deepAll = (root, sel, out) => { out = out || []; let all = []; try { root.querySelectorAll(sel).forEach(e => out.push(e)); all = root.querySelectorAll("*"); } catch (e) {} for (const e of all) if (e.shadowRoot) deepAll(e.shadowRoot, sel, out); return out; };
  const t0 = Date.now();
  while (Date.now() - t0 < 35000) {
    await sleep(500);
    if (document.readyState !== "complete") continue;
    const a = deepAll(document, "a").find(x => /^Work Orders \(Site\)/i.test((x.innerText || x.textContent || "").replace(/\s+/g, " ").trim()) && /\/related\//i.test(x.getAttribute("href") || ""));
    if (a) return { href: new URL(a.getAttribute("href"), location.href).href };
  }
  return { err: "no \"Work Orders (Site)\" link on the account page" };
}

async function sfSiteProbe(months) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const deepAll = (root, sel, out) => { out = out || []; let all = []; try { root.querySelectorAll(sel).forEach(e => out.push(e)); all = root.querySelectorAll("*"); } catch (e) {} for (const e of all) if (e.shadowRoot) deepAll(e.shadowRoot, sel, out); return out; };
  const parentOf = el => el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
  const cell = c => (c.innerText || c.textContent || "").replace(/\s+/g, " ").trim();
  const dateOf = s => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s || ""); return m ? { key: m[3] + "-" + m[1].padStart(2, "0"), ms: Date.UTC(+m[3], +m[1] - 1, +m[2]) } : null; };
  const want = new Set(months || []);
  const minWant = want.size ? [...want].sort()[0] : "";
  const seen = new Map(), order = [];

  const DATE_ANY = /^\d{1,2}\/\d{1,2}\/\d{4}\b/;
  const readTable = () => {                                  // does not depend on the header: finds the WO-#### and date cells of each row
    let best = -1;
    for (const tbl of deepAll(document, "table")) {
      let n = 0;
      for (const tr of tbl.querySelectorAll("tr")) {
        const cs = [...tr.children].filter(c => /^(TD|TH)$/.test(c.tagName));
        const texts = cs.map(cell);
        const iWO = texts.findIndex(t => /^WO-\d+/i.test(t)); if (iWO < 0) continue;
        let iDate = texts.findIndex((t, k) => k > iWO && DATE_ANY.test(t)); if (iDate < 0) iDate = texts.findIndex(t => DATE_ANY.test(t));
        if (iDate < 0) continue;
        const byLabel = lab => { const c = cs.find(x => String(x.getAttribute("data-label") || "").trim().toLowerCase() === lab); return c ? cell(c) : null; };
        const pick = (lab, k) => { const v = byLabel(lab); return v !== null ? v : (texts[iDate + k] || ""); };
        const wo = /^WO-\d+/i.exec(texts[iWO])[0];
        n++;
        if (!seen.has(wo)) { const r = { wo, date: texts[iDate], partner: pick("service partner account", 1), type: pick("service type", 2), summary: pick("service summary", 3).slice(0, 160) }; seen.set(wo, r); order.push(r); }
      }
      if (n > best) best = n;
    }
    return best;
  };
  const scroller = () => {
    const tbl = deepAll(document, "table").find(t => /service date/i.test(t.innerText || ""));
    let a = tbl ? parentOf(tbl) : null;
    while (a) { const cs = getComputedStyle(a); if (/(auto|scroll)/.test(cs.overflowY) && a.scrollHeight > a.clientHeight + 5) return a; a = parentOf(a); }
    return document.scrollingElement || document.documentElement;
  };

  const t0 = Date.now();
  let tableSeen = false;
  while (Date.now() - t0 < 30000) { await sleep(500); if (document.readyState === "complete" && readTable() > 0) { tableSeen = true; break; } }
  if (!tableSeen) return { err: "no work order rows appeared on the Work Orders (Site) list" };
  await sleep(800);

  let prev = -1, stall = 0, doneWhy = "";
  for (let i = 0; i < 80 && Date.now() - t0 < 120000; i++) {
    readTable();
    const ds = order.map(r => dateOf(r.date)).filter(Boolean);
    const desc = ds.every((d, k) => k === 0 || d.ms <= ds[k - 1].ms);
    if (!want.size && order.length >= 10) { doneWhy = "enough"; break; }
    if (want.size && desc && ds.length && ds[ds.length - 1].key < minWant) { doneWhy = "reached older months"; break; }
    if (order.length === prev) { if (++stall >= 3) { doneWhy = "end of list"; break; } } else { stall = 0; prev = order.length; }
    const sc = scroller(); sc.scrollTop = sc.scrollHeight;
    await sleep(900);
  }
  const rows = want.size ? order.filter(r => { const d = dateOf(r.date); return d && want.has(d.key); }) : order.slice(0, 10);
  const lastD = order.length ? order[order.length - 1].date : "";
  return { rows, near: rows.length ? [] : order.slice(0, 5), seen: order.length, oldest: lastD, why: doneWhy || "stopped early (very long list)", complete: !!doneWhy };
}

const monthLabel = k => { const m = /^(\d{4})-(\d{2})$/.exec(k || ""); return m ? ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+m[2] - 1] + " " + m[1] : k; };

async function siteStage(tabId, caseUrl, caseNo, onCasePage, months) {
  const acc = onCasePage ? await runOn(tabId, sfAccountProbe, [caseNo]) : await probe(tabId, caseUrl, sfAccountProbe, [caseNo]);
  if (!acc || acc.err) return { err: (acc && acc.err) || "no answer from the case page" };
  const nav = await probe(tabId, acc.accUrl, sfWoLinkProbe, []);
  if (!nav || nav.err) return { account: acc.accName, err: (nav && nav.err) || "no answer from the account page" };
  const list = await probe(tabId, nav.href, sfSiteProbe, [months]);
  if (!list || list.err) return { account: acc.accName, err: (list && list.err) || "no answer from the work order list" };
  return { account: acc.accName, months: months.map(monthLabel), months_raw: months, rows: list.rows, near: list.near || [], seen: list.seen, oldest: list.oldest, complete: list.complete, why: list.why };
}

const MONTH_NAMES = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12, jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
// months named in free text ("November", "Oct 18, 2026 - Oct 24, 2026"); a year-less month takes the year of the WO's own dates
function monthsFromText(text, ref) {
  const out = new Set();
  const re = /\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\b\.?(?:\s+(\d{1,2})(?:st|nd|rd|th)?)?(?:,?\s+(\d{4}))?/gi;
  let m;
  while ((m = re.exec(String(text || "")))) {
    const name = m[1].toLowerCase(), full = name.length > 3 && name !== "sept";
    if (name === "may" && !m[2] && !m[3]) continue;          // the word "may"
    if (!full && !m[2]) continue;                           // abbreviations only count with a day number
    const mo = MONTH_NAMES[name]; let y = m[3] ? +m[3] : 0;
    if (!y) {
      if (!ref) continue;
      y = ref.y; const diff = mo - ref.m;
      if (diff > 6) y--; else if (diff < -6) y++;
    }
    out.add(y + "-" + String(mo).padStart(2, "0"));
  }
  return [...out];
}

function monthsOfSc(sc) {
  const s = new Set();
  if (!sc) return [];
  if (sc.workMonth) s.add(sc.workMonth);
  if (sc.schedMonth) s.add(sc.schedMonth);
  const refKey = sc.workMonth || sc.schedMonth, rm = /^(\d{4})-(\d{2})$/.exec(refKey || "");
  const ref = rm ? { y: +rm[1], m: +rm[2] } : null;
  for (const k of monthsFromText([sc.title, sc.desc, sc.resolution].join(" . "), ref)) s.add(k);
  return [...s].sort().slice(0, 8);
}
