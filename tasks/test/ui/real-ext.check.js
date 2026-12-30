// Real Chrome with the extension itself loaded (not part of `node --test`): time until tasks show when Tasks opens.
//   CHROME=/path/to/chrome-for-testing node tasks/test/ui/real-ext.check.js [extension folder] [scale] [tidy]
// Needs a Chrome that loads unpacked extensions (Chrome for Testing, e.g. from `npm i puppeteer`; Chromium builds made
// for servers often can't). Fills the extension's storage with the big sample list from perf.check.js (scale as there;
// "tidy" archives it first, as the background does), then opens Tasks in a tab three times and the auto-hide panel on a
// stand-in Salesforce page three times (a page reload each time). Prints, in ms from opening:
//   shown  first tasks on screen (the saved first screen, or the real list)   real  the real, clickable list drawn
//   fcp    the browser's first paint of anything
const path=require("path");const fs=require("fs");const {chromium}=require("playwright");
const EXT=path.resolve(process.argv[2]||path.join(__dirname,"../../..")); const scale=parseFloat(process.argv[3]||"0.25"); const tidy=process.argv[4]==="tidy";
const {makeTasks}=require(path.join(__dirname,"perf.check.js"));
const src=fs.readFileSync(path.join(__dirname,"content-perf.check.js"),"utf8");
const SF=eval(src.match(/const SALESFORCE = (`[\s\S]*?`);/)[1]);
(async()=>{
 const dir="/tmp/realext-"+Math.random().toString(36).slice(2);
 const ctx=await chromium.launchPersistentContext(dir,{executablePath:process.env.CHROME,headless:true,viewport:{width:1280,height:900},args:["--no-sandbox","--headless=new","--disable-extensions-except="+EXT,"--load-extension="+EXT]});
 let sw=ctx.serviceWorkers()[0]||await ctx.waitForEvent("serviceworker");
 const id=sw.url().split("/")[2];
 await new Promise(r=>setTimeout(r,1500));
 const seed=makeTasks(scale);
 const t0=Date.now();
 await sw.evaluate(async s=>{await chrome.storage.local.set({tasks:{schemaVersion:1,tasks:s.tasks},pageVars:s.extra.pageVars,tasksEdge:{on:true,side:"right",allSites:false}});await TaskStore.moveToIndexedDB();},seed);
 console.log("seeded",(JSON.stringify(seed.tasks).length/1e6).toFixed(1),"MB in",Date.now()-t0,"ms");
 if(tidy){const r=await sw.evaluate(async()=>{const s=await TaskTimers.loadSettings();return TaskStore.tidy({days:s.archiveDays,keep:s.historyKeep});});console.log("tidy",JSON.stringify(r));}
 await new Promise(r=>setTimeout(r,2500));
 await ctx.route("https://example.my.salesforce.com/**",r=>r.fulfill({status:200,contentType:"text/html",body:SF}));
 const res={};
 // 1. full tab, opened 3 times (first, then reloads)
 const pg=await ctx.newPage();
 const timeRows=async(p,frame,real)=>{const f=frame||p;const t=Date.now();for(;;){const ok=await f.evaluate(real=>!!document.querySelector(real?"#open:not(.snap) .row":"#lists .row"),real).catch(()=>false);if(ok)return Date.now()-t;if(Date.now()-t>30000)return -1;await new Promise(r=>setTimeout(r,5));}};
 const paintOf=f=>f.evaluate(()=>{const e=performance.getEntriesByName("first-contentful-paint")[0];return e?Math.round(e.startTime):-1;});
 const tabTimes=[];
 for(let i=0;i<3;i++){const t=Date.now();await pg.goto(`chrome-extension://${id}/tasks/tasks.html`,{waitUntil:"commit"});await timeRows(pg);const a=Date.now()-t;await timeRows(pg,null,true);tabTimes.push({shown:a,real:Date.now()-t,fcp:await paintOf(pg)});await pg.waitForTimeout(1500);}
 res.tab=tabTimes;
 // 2. a Salesforce page: hover the auto-hide tab, time until rows show inside it; reload the page and do it again
 const edge=[];
 for(let i=0;i<3;i++){
  await pg.goto("https://example.my.salesforce.com/lightning/r/Case/500/view");
  await pg.waitForTimeout(1500);
  const host=await pg.evaluate(()=>{for(const e of document.documentElement.children){if(e.shadowRoot)return true;}return false;});
  // the tab is inside a closed/open shadow root at the right edge: move the mouse there
  await pg.mouse.move(1279,450);await pg.mouse.move(1276,452);
  const t=Date.now();let frame=null;
  for(;;){frame=pg.frames().find(f=>f.url().includes("tasks.html"));if(frame||Date.now()-t>10000)break;await pg.waitForTimeout(10);}
  if(!frame){edge.push({err:"no frame",host});continue;}
  await timeRows(pg,frame);const a=Date.now()-t;await timeRows(pg,frame,true);
  edge.push({shown:a,real:Date.now()-t,fcp:await paintOf(frame)});
 }
 res.edge=edge;
 console.log(JSON.stringify(res));
 await ctx.close();fs.rmSync(dir,{recursive:true,force:true});
})().catch(e=>{console.error("ERR",e.stack);process.exit(1)});
