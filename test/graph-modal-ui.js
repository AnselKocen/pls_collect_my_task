// Graph-only responsive regression against the packaged production UI and its
// offline demo data. No application server, real records or model is used.
// Run: env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron test/graph-modal-ui.js
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-graph-modal-ui-'));
const report = { ok: false, checks: [], sizes: [], errors: [], resizeNotices: [], network: [] };
let win;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const read = code => win.webContents.executeJavaScript(code);
app.setPath('userData', path.join(temporary, 'profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

async function until(code, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await read(code)) return;
    await pause(25);
  }
  throw new Error('Graph UI timeout: ' + code);
}
async function settle() {
  await pause(340);
  await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
}
async function screenshot(name) {
  fs.writeFileSync(path.join(temporary, name + '.png'), (await win.webContents.capturePage()).toPNG());
}
function passed(name, details = {}) {
  report.checks.push({ name, ...details });
  console.log('PASS ' + name);
}

// Verify Chromium hit testing as well as visible bounds, then send real input.
async function pointerClick(selector) {
  const point = await read(`(()=>{
    const e=document.querySelector(${JSON.stringify(selector)});
    if(!e)throw Error('Missing control: '+${JSON.stringify(selector)});
    const r=e.getBoundingClientRect(),x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2);
    const hit=document.elementFromPoint(x,y);
    return {x,y,visible:r.width>0&&r.height>0&&r.left>=-.5&&r.top>=-.5&&r.right<=innerWidth+.5&&r.bottom<=innerHeight+.5,hit:hit===e||e.contains(hit)};
  })()`);
  assert.ok(point.visible && point.hit, selector + ' must be visible and hit-testable: ' + JSON.stringify(point));
  win.webContents.focus();
  win.webContents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y });
  win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x: point.x, y: point.y });
  win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: point.x, y: point.y });
  await pause(35);
}

const graphGeometry = `(()=>{
  const box=e=>{const r=e.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
  const panel=document.querySelector('#graphModal .modal-graph-analysis'),body=panel.querySelector('.ga-body');
  const control=id=>{
    const e=document.getElementById(id),r=box(e),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2,hit=document.elementFromPoint(x,y);
    return {...r,visible:r.width>0&&r.height>0&&r.left>=-.5&&r.top>=-.5&&r.right<=innerWidth+.5&&r.bottom<=innerHeight+.5,hit:hit===e||e.contains(hit)};
  };
  const r=box(panel);
  return {width:innerWidth,height:innerHeight,fullscreen:panel.classList.contains('graph-fullscreen'),panel:r,scaleX:r.width/panel.offsetWidth,scaleY:r.height/panel.offsetHeight,body:box(body),direction:getComputedStyle(body).flexDirection,generate:control('graphRegenBtn'),close:control('graphClose'),fullscreenButton:control('graphFullscreen'),pageWidth:document.documentElement.scrollWidth};
})()`;

async function assertGraphControls(label) {
  const geometry = await read(graphGeometry);
  report.sizes.push({ label, ...geometry });
  for (const name of ['generate', 'close', 'fullscreenButton']) {
    assert.ok(geometry[name].visible && geometry[name].hit, label + ': ' + name + ' is clipped or covered: ' + JSON.stringify(geometry));
  }
  assert.ok(Math.abs(geometry.scaleX - geometry.scaleY) < .015, label + ': scaling must preserve both axes');
  assert.ok(geometry.pageWidth <= geometry.width + 1, label + ': graph must not introduce horizontal page overflow');
  const clicks = await read('window.__graphGenerateClicks');
  await pointerClick('#graphRegenBtn');
  await until(`window.__graphGenerateClicks===${clicks + 1}`);
  return geometry;
}

async function openGraph() {
  // The homepage itself is outside the scope of this graph-only change.
  await read('document.getElementById("btnTagGraph").click()');
  await until('graphHistory.length>0 && document.querySelector("#graphContainer .graph-node") && !document.getElementById("graphModal").classList.contains("hidden")');
  await settle();
}

async function checkEmptyAndTaskEntry() {
  // The first opening has no history. Intercept only the offline suggestions
  // response; do not delete even the temporary demo's saved preset graph.
  await read(`window.__graphOriginalFetch=window.fetch;window.fetch=async(...args)=>{
    const response=await window.__graphOriginalFetch(...args);
    const input=args[0],url=new URL(typeof input==='string'?input:input.url,location.href);
    if(url.pathname!=='/api/cc/suggestions')return response;
    return new Response(JSON.stringify({...await response.json(),graphHistory:[],taskGraph:null}),{status:200,headers:{'Content-Type':'application/json'}});
  };document.getElementById('btnTagGraph').click();`);
  await until('graphHistory.length===0 && document.getElementById("graphContainer").textContent.includes("选择标签范围")');
  await settle();
  await assertGraphControls('first-open-empty-history');
  await pointerClick('#graphClose');
  await read('window.fetch=window.__graphOriginalFetch;void 0');
  const navigated = await read(`window.navigateToAITaskResult({id:'graph-layout-task-fixture',status:'completed',target:{type:'graph',id:window.__MEMO_DEMO__.snapshot().suggestions.graphHistory[0].id}})`);
  assert.equal(navigated,true,'the cat completion entry opens its saved graph');
  await until('document.querySelector("#graphContainer .graph-node") && !document.getElementById("graphModal").classList.contains("hidden")');
  await settle();
  await assertGraphControls('cat-completion-entry');
  await pointerClick('#graphClose');
  passed('empty first opening and direct cat completion entry fit without using the sidebar render path');
}

async function checkSizes() {
  const sizes = [[1440,900],[1280,800],[1200,700],[1024,600],[800,600],[769,600],[768,600],[390,844],[390,400],[320,300]];
  for (const [width, height] of sizes) {
    win.setContentSize(width, height);
    await settle();
    await openGraph();
    const normal = await assertGraphControls(width + 'x' + height);
    assert.equal(normal.direction, width > 768 ? 'row' : 'column', 'retain desktop split view and phone stacked view');
    if ((width === 1024 && height === 600) || (width === 390 && height === 400)) await screenshot('normal-' + width + 'x' + height);
    await pointerClick('#graphFullscreen');
    await until('document.querySelector("#graphModal .modal-graph-analysis").classList.contains("graph-fullscreen")');
    await settle();
    await assertGraphControls('fullscreen-' + width + 'x' + height);
    if (width === 1024 && height === 600) await screenshot('fullscreen-' + width + 'x' + height);
    await pointerClick('#graphFullscreen');
    await until('!document.querySelector("#graphModal .modal-graph-analysis").classList.contains("graph-fullscreen")');
    await settle();
    await pointerClick('#graphClose');
    await until('document.getElementById("graphModal").classList.contains("hidden")');
  }
  passed('normal and fullscreen controls remain visible and clickable across 10 width/height combinations');
}

async function checkGraphInteractions() {
  // This is a window size that previously put the generate button off screen.
  win.setContentSize(1024, 600);
  await settle();
  await openGraph();
  await pause(1400);
  await read('graphSimulation.stop();void 0');
  const point = await read(`(()=>{
    const n=[...document.querySelectorAll('#graphContainer .graph-node')].find(n=>{
      const r=n.querySelector('.graph-node-dot').getBoundingClientRect();
      const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      return r.left>0&&r.top>0&&r.right<innerWidth&&r.bottom<innerHeight&&n.contains(hit);
    });
    if(!n)throw Error('No visible graph node can receive input');
    n.dataset.testNode='selected';
    return {id:n.__data__.id,label:n.__data__.label};
  })()`);
  const nodeSelector = '#graphContainer .graph-node[data-test-node="selected"]';
  await pointerClick(nodeSelector + ' .graph-node-dot');
  await until(`document.querySelector(${JSON.stringify(nodeSelector)})?.getAttribute('aria-pressed')==='true'`);
  assert.equal(await read('document.querySelector("#graphSummaryPanel .ga-sum-card-header").textContent'), point.label);
  await read('graphSimulation.stop();void 0');
  const start = await read(`(()=>{
    const node=document.querySelector(${JSON.stringify(nodeSelector)}),dot=node.querySelector('.graph-node-dot'),r=dot.getBoundingClientRect();
    return {x:r.left+r.width/2,y:r.top+r.height/2,scale:dot.getScreenCTM().a};
  })()`);
  const x = Math.round(start.x), y = Math.round(start.y), dx = 26, dy = 16;
  win.webContents.sendInputEvent({ type:'mouseMove', x, y });
  win.webContents.sendInputEvent({ type:'mouseDown', button:'left', clickCount:1, x, y });
  await until(`document.querySelector(${JSON.stringify(nodeSelector)}).__data__.fx!==null`);
  const fixedStart = await read(`(()=>{const n=document.querySelector(${JSON.stringify(nodeSelector)}).__data__;return {x:n.fx,y:n.fy};})()`);
  win.webContents.sendInputEvent({ type:'mouseMove', button:'left', x:x+dx, y:y+dy, movementX:dx, movementY:dy });
  await until(`Math.abs(document.querySelector(${JSON.stringify(nodeSelector)}).__data__.fx-${fixedStart.x})>5`);
  const fixedDuring = await read(`(()=>{const n=document.querySelector(${JSON.stringify(nodeSelector)}).__data__;return {x:n.fx,y:n.fy};})()`);
  win.webContents.sendInputEvent({ type:'mouseUp', button:'left', clickCount:1, x:x+dx, y:y+dy });
  await until(`document.querySelector(${JSON.stringify(nodeSelector)}).__data__.fx===null`);
  // Convert logical graph movement back to screen pixels. This catches double
  // application of the modal scale and unscaled pointer coordinates.
  assert.ok(Math.abs((fixedDuring.x-fixedStart.x)*start.scale-dx)<3, 'horizontal drag should follow the pointer after modal scaling');
  assert.ok(Math.abs((fixedDuring.y-fixedStart.y)*start.scale-dy)<3, 'vertical drag should follow the pointer after modal scaling');
  const zoom = await read(`(()=>{const svg=document.querySelector('#graphContainer svg'),r=svg.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),scale:svg.__zoom.k};})()`);
  win.webContents.sendInputEvent({ type:'mouseWheel', x:zoom.x, y:zoom.y, deltaY:80, deltaX:0, canScroll:true });
  await until(`Math.abs(document.querySelector('#graphContainer svg').__zoom.k-${zoom.scale})>.01`);
  await assertGraphControls('after-pointer-interactions');
  await screenshot('scaled-graph-interactions');
  await pointerClick('#graphClose');
  passed('scaled graph node selection, pointer drag and wheel zoom preserve coordinates', { dragScreenX:(fixedDuring.x-fixedStart.x)*start.scale, dragScreenY:(fixedDuring.y-fixedStart.y)*start.scale });
}

async function checkLongContent() {
  win.setContentSize(1024, 600);
  await settle();
  await openGraph();
  // Test-only renderer state: many real tag chips and a saved graph whose
  // metadata wraps and whose summaries need scrolling. No API write occurs.
  await read(`window.__graphOriginalTags=[...allTags];window.__graphOriginalEntry=structuredClone(graphHistory[graphIndex]);
    allTags.push(...Array.from({length:18},(_,i)=>'长标签主题'+(i+1)));graphTagExpanded=true;renderGraphTagPicker();
    const entry=graphHistory[graphIndex];entry.tags=[...allTags];entry.coverage={processedCount:51,matchedCount:51,batchCount:4,from:'2020-01-01',to:'2026-11-29'};
    entry.summaries=Array.from({length:12},(_,i)=>({tag:'长主题 '+(i+1),summary:'这是一段用于检查滚动和操作按钮可达性的模拟主题记录。'.repeat(12)}));
    entry.insights=Array.from({length:30},(_,i)=>(i+1)+'. 发散思考也有很长的内容，需要能够滚动阅读到最后一条。').join(String.fromCharCode(10,10));renderCurrentGraph();`);
  await settle();
  for (const [width,height] of [[1024,600],[800,600],[390,550],[320,300]]) {
    win.setContentSize(width,height);
    await settle();
    await assertGraphControls('long-content-' + width + 'x' + height);
    await pointerClick('#graphFullscreen');
    await settle();
    await assertGraphControls('long-content-fullscreen-' + width + 'x' + height);
    await pointerClick('#graphFullscreen');
    await settle();
  }
  const scrolling=[];
  for(const [width,height] of [[1024,600],[390,550]]) {
    win.setContentSize(width,height);
    await settle();
    for(const id of ['graphInsightsContent','graphSummaryPanel']) {
      const content=await read(`(()=>{
        const p=document.getElementById(${JSON.stringify(id)});p.scrollIntoView({block:'nearest'});p.scrollTop=p.scrollHeight;
        const r=p.getBoundingClientRect(),parent=p.parentElement.getBoundingClientRect();
        return {scrollTop:p.scrollTop,height:p.clientHeight,scrollHeight:p.scrollHeight,top:r.top,bottom:r.bottom,parentTop:parent.top,parentBottom:parent.bottom};
      })()`);
      assert.ok(content.height>0 && content.scrollTop>0, id+' retains a scrollable reading area');
      assert.ok(Math.abs(content.scrollTop+content.height-content.scrollHeight)<2, id+' can be read to its end');
      assert.ok(content.top>=content.parentTop-1 && content.bottom<=content.parentBottom+1, id+' is not clipped by its own parent');
      scrolling.push({viewportWidth:width,viewportHeight:height,id,...content});
      await assertGraphControls('long-content-scrolled-to-end-'+id+'-'+width);
    }
  }
  await screenshot('long-content');
  await read('allTags=window.__graphOriginalTags;graphHistory[graphIndex]=window.__graphOriginalEntry;graphTagExpanded=false;renderGraphTagPicker();renderCurrentGraph();');
  await settle();
  await pointerClick('#graphClose');
  passed('expanded tags, wrapped metadata, insights and summaries keep graph controls reachable and scroll to their ends', { scrolling });
}

async function checkGraphOnlyScope() {
  win.setContentSize(1024,600);
  await settle();
  const after = await read(`({bodyTransform:getComputedStyle(document.body).transform,bodyZoom:getComputedStyle(document.body).zoom,catScale:getComputedStyle(document.getElementById('ccScene')).scale})`);
  assert.deepEqual(after, report.outsideBefore, 'graph scaling must not alter the page or cat scale');
  await read('showMemoDetail(memos[0].id)');
  await settle();
  const other = await read(`(()=>{const p=document.querySelector('#memoDetailModal .modal-content'),r=p.getBoundingClientRect();return {scaleX:r.width/p.offsetWidth,scaleY:r.height/p.offsetHeight,transform:getComputedStyle(p).transform};})()`);
  assert.ok(Math.abs(other.scaleX-1)<.01 && Math.abs(other.scaleY-1)<.01, 'other modal should retain its original scale');
  assert.equal(other.transform,'none');
  await pointerClick('#memoDetailClose');
  passed('other dialogs, the homepage and cat keep their existing scale');
}

async function run() {
  win = new BrowserWindow({ show:false, width:1024, height:600, webPreferences:{offscreen:true,backgroundThrottling:false,contextIsolation:true,nodeIntegration:false,sandbox:true} });
  win.webContents.on('console-message', event => {
    if (event.level==='error' || Number(event.level)>=3) {
      const notices=event.message.startsWith('ResizeObserver loop completed') ? report.resizeNotices : report.errors;
      notices.push(event.message);
    }
  });
  win.webContents.on('render-process-gone', (_event, details) => report.errors.push(JSON.stringify(details)));
  win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']}, (details, callback) => {
    report.network.push(details.method+' '+details.url);
    callback({cancel:true});
  });
  await win.loadFile(path.join(root,'docs/demo/index.html'));
  await until('window.__MEMO_DEMO__ && typeof agentStatusKnown!=="undefined" && agentStatusKnown && memos.length===12 && typeof d3!=="undefined"');
  await read('document.getElementById("agentReadinessOk").click()');
  await settle();
  report.outsideBefore = await read(`({bodyTransform:getComputedStyle(document.body).transform,bodyZoom:getComputedStyle(document.body).zoom,catScale:getComputedStyle(document.getElementById('ccScene')).scale})`);
  // Count actual generate-button input without starting even a simulated task.
  // The capture listener blocks the ordinary application listener downstream.
  await read(`window.__graphGenerateClicks=0;document.getElementById('graphRegenBtn').addEventListener('click',event=>{window.__graphGenerateClicks++;event.preventDefault();event.stopImmediatePropagation();},true);`);
  await checkEmptyAndTaskEntry();
  await checkSizes();
  await checkGraphInteractions();
  await checkLongContent();
  await checkGraphOnlyScope();
  const tasks = await read(`window.__MEMO_DEMO__.requests.filter(r=>r.method==='POST'&&(r.path==='/api/cc/ask'||r.path==='/api/habit/wish'||r.path==='/api/habit/pools/generate'))`);
  assert.deepEqual(tasks,[], 'the regression must not start AI or simulated AI tasks');
  assert.deepEqual(report.network,[], 'all resources and data must stay offline');
  assert.deepEqual(report.errors,[], 'no renderer errors');
  report.ok = true;
}

app.whenReady().then(run).catch(error => {
  report.error = error.stack;
  console.error(error.stack);
  process.exitCode = 1;
}).finally(async () => {
  if (win && !win.isDestroyed()) await screenshot(report.ok?'final':'failed').catch(()=>{});
  fs.writeFileSync(path.join(temporary,'report.json'),JSON.stringify(report,null,2));
  win?.destroy();
  console.log(JSON.stringify({ok:report.ok,checks:report.checks.length,evidence:temporary}));
  app.exit(process.exitCode || 0);
});
