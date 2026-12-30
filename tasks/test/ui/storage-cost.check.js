// Real Chrome with the extension loaded (not part of `node --test`): what one saved change to the tasks costs, and where.
//   CHROME=/path/to/chrome-for-testing node tasks/test/ui/storage-cost.check.js [extension folder] [scale] [tidy] [frames]
// Fills storage with the big sample list from perf.check.js (scale as there; "tidy" archives it first), opens
// Tasks in two tabs (like the side panel and a second window) and a stand-in Salesforce page with [frames] extra
// same-site frames (the content scripts run in every frame), then prints, in ms:
//   size          MB of the tasks list as saved
//   get / set     chrome.storage.local read / write of the list as one item (service worker), for reference
//   kept          where this version keeps the tasks for the rest of the run (IndexedDB from v4.38)
//   mutate        one small change the way every view saves it (read all, change one title, write all)
//   seen          from that save until the other Tasks tab shows the new title
//   page          main-thread time taken from the Salesforce page by each change (long tasks over 50 ms, summed)
//   swStart       a stopped service worker woken by a message: until it answers
const path=require("path");const fs=require("fs");const {chromium}=require("playwright");
const EXT=path.resolve(process.argv[2]||path.join(__dirname,"../../..")); const scale=parseFloat(process.argv[3]||"0.25");
const tidy=process.argv[4]==="tidy"; const frames=parseInt(process.argv[5]||"3",10);
const {makeTasks}=require(path.join(__dirname,"perf.check.js"));
const src=fs.readFileSync(path.join(__dirname,"content-perf.check.js"),"utf8");
const SF=eval(src.match(/const SALESFORCE = (`[\s\S]*?`);/)[1]);
const med=a=>{const s=[...a].sort((x,y)=>x-y);return s[Math.floor(s.length/2)];};
(async()=>{
 const dir="/tmp/stcost-"+Math.random().toString(36).slice(2);
 const ctx=await chromium.launchPersistentContext(dir,{executablePath:process.env.CHROME,headless:true,viewport:{width:1280,height:900},args:["--no-sandbox","--headless=new","--disable-extensions-except="+EXT,"--load-extension="+EXT]});
 let sw=ctx.serviceWorkers()[0]||await ctx.waitForEvent("serviceworker");
 const id=sw.url().split("/")[2];
 await new Promise(r=>setTimeout(r,1500));
 const seed=makeTasks(scale);
 await sw.evaluate(async s=>{await chrome.storage.local.set({tasks:{schemaVersion:1,tasks:s.tasks},pageVars:s.extra.pageVars,tasksEdge:{on:true,side:"right",allSites:false}});},seed);
 await sw.evaluate(async()=>{if(TaskStore.moveToIndexedDB)await TaskStore.moveToIndexedDB();});   // as an update does (v4.38+)
 if(tidy){await sw.evaluate(async()=>{const s=await TaskTimers.loadSettings();await TaskStore.tidy({days:s.archiveDays,keep:s.historyKeep});await chrome.storage.local.set({tasks:await TaskStore.load()});});}  // the single item, tidied too, for reference
 await new Promise(r=>setTimeout(r,2500));
 const res={};
 res.size=await sw.evaluate(async()=>+(JSON.stringify((await chrome.storage.local.get("tasks")).tasks).length/1e6).toFixed(2));
 res.count=await sw.evaluate(async()=>{let n=0;const w=l=>l.forEach(x=>{n++;w(x.children||[])});w((await chrome.storage.local.get("tasks")).tasks.tasks);return n;});
 res.get=med(await sw.evaluate(async()=>{const o=[];for(let i=0;i<5;i++){const t=performance.now();await chrome.storage.local.get("tasks");o.push(Math.round(performance.now()-t));}return o;}));
 res.set=med(await sw.evaluate(async()=>{const d=(await chrome.storage.local.get("tasks")).tasks;const o=[];for(let i=0;i<3;i++){const t=performance.now();await chrome.storage.local.set({tasks:d});o.push(Math.round(performance.now()-t));}return o;}));
 // from here on: the tasks where this version keeps them (IndexedDB from v4.38, moved in as an update does)
 res.kept=await sw.evaluate(async()=>TaskStore.mode?await TaskStore.mode():"storage");
 await new Promise(r=>setTimeout(r,1500));
 // views: two Tasks tabs and a Salesforce stand-in page with extra frames
 const frameHtml=`<!doctype html><html><body>frame</body></html>`;
 await ctx.route("https://example.my.salesforce.com/**",r=>{const u=r.request().url();r.fulfill({status:200,contentType:"text/html",body:u.includes("/frame")?frameHtml:SF.replace("</body>",Array.from({length:frames},(_,i)=>`<iframe src="/frame${i}" style="width:10px;height:10px"></iframe>`).join("")+"</body>")});});
 const a=await ctx.newPage(); await a.goto(`chrome-extension://${id}/tasks/tasks.html?view=tab`); await a.waitForSelector("#open:not(.snap) .row",{timeout:30000});
 const b=await ctx.newPage(); await b.goto(`chrome-extension://${id}/tasks/tasks.html?view=tab`); await b.waitForSelector("#open:not(.snap) .row",{timeout:30000});
 const sf=await ctx.newPage(); await sf.goto("https://example.my.salesforce.com/lightning/r/Case/500/view"); await sf.waitForTimeout(2500);
 res.frames=sf.frames().length;
 // main-thread stalls: a timer every 10 ms, any gap over 50 ms counts (as long tasks do)
 const watchLong=p=>p.evaluate(()=>{window.__lt=[];let last=performance.now();setInterval(()=>{const n=performance.now();if(n-last>60)window.__lt.push(n-last-10);last=n;},10);});
 await watchLong(sf); await watchLong(a); await watchLong(b);
 const firstId=await sw.evaluate(async()=>(await TaskStore.load()).tasks.find(n=>!n.done&&!n.cancelled).id);
 const mut=[],seen=[],page=[],self=[],other=[];
 for(let i=0;i<5;i++){
  for(const p of [sf,a,b])await p.evaluate(()=>window.__lt=[]);
  const title="Changed "+i+" "+Date.now();
  const t0=Date.now();
  const m=await sw.evaluate(async([id,title])=>{const t=performance.now();await TaskStore.mutate(d=>{TaskStore.setTitle(d,id,title);});return Math.round(performance.now()-t);},[firstId,title]);
  mut.push(m);
  await b.waitForFunction(t=>[...document.querySelectorAll("#open .row")].some(r=>r.textContent.includes(t)),title,{timeout:30000,polling:5});
  seen.push(Date.now()-t0);
  await sf.waitForTimeout(1500);
  page.push(Math.round((await sf.evaluate(()=>window.__lt)).reduce((x,y)=>x+y,0)));
  self.push(Math.round((await a.evaluate(()=>window.__lt)).reduce((x,y)=>x+y,0)));
  other.push(Math.round((await b.evaluate(()=>window.__lt)).reduce((x,y)=>x+y,0)));
 }
 res.mutate=med(mut); res.seen=med(seen); res.page=med(page); res.tasksTabs=[med(self),med(other)];
 // a click in a Tasks tab (fold a task, tick a sub-task): until that tab shows it, and until the other tab does
 const clickTimes=async(sel,want)=>a.evaluate(async([sel,want])=>{
  const t=performance.now(); document.querySelector(sel).click();
  for(;;){await new Promise(r=>requestAnimationFrame(r)); const e=document.querySelector(sel); if(e&&e.textContent===want)return Math.round(performance.now()-t); if(performance.now()-t>20000)return -1;}
 },[sel,want]);
 const kid=await a.evaluate(()=>{const r=[...document.querySelectorAll("#open > li.node > .row")].find(r=>r.querySelector(".tog")&&r.querySelector(".tog").textContent==="▾");return r&&r.dataset.id;});
 if(!(await b.evaluate(id=>!!document.querySelector(`#open .row[data-id="${id}"]`),kid)))console.log("other tab has no row",kid);
 await a.bringToFront(); const fold=[];
 for(let i=0;i<4;i++){
  const want=i%2?"▾":"▸"; const sel=`#open .row[data-id="${kid}"] .tog`;
  const t0=Date.now();
  fold.push(await clickTimes(sel,want));
  await a.waitForTimeout(800);
 }
 res.clickShown=med(fold);
 // ticking a task with the mouse: until it leaves the open list (and comes back when unticked)
 const tickId=await a.evaluate(()=>{const r=[...document.querySelectorAll("#open > li.node:not(.note) > .row")].find(r=>r.querySelector(":scope > input[type=checkbox]"));return r&&r.dataset.id;});
 const tick=[];
 for(let i=0;i<4;i++){
  tick.push(await a.evaluate(async([id,ticking])=>{const sel=`.row[data-id="${id}"]`;const t=performance.now();document.querySelector(sel+" > input[type=checkbox]").click();
   for(;;){await new Promise(r=>requestAnimationFrame(r));const inOpen=!!document.querySelector("#open "+sel);if(inOpen!==ticking)return Math.round(performance.now()-t);if(performance.now()-t>20000)return -1;}},[tickId,i%2===0]));
  await a.waitForTimeout(2500);
 }
 res.tickShown=med(tick);
 // service worker cold start: stop it, then send it a message from a Tasks tab
 const cdp=await ctx.newCDPSession(a);
 const cold=[];
 for(let i=0;i<3;i++){
  await cdp.send("ServiceWorker.enable").catch(()=>{});
  await cdp.send("ServiceWorker.stopAllWorkers").catch(e=>console.log("stop",e.message));
  await a.waitForTimeout(800);
  cold.push(await a.evaluate(async()=>{const t=performance.now();await chrome.runtime.sendMessage({type:"__ping"}).catch(()=>{});return Math.round(performance.now()-t);}));
  await a.waitForTimeout(1500);
 }
 res.swStart=cold;
 console.log(JSON.stringify(res));
 await ctx.close();fs.rmSync(dir,{recursive:true,force:true});
})().catch(e=>{console.error("ERR",e.stack);process.exit(1)});
