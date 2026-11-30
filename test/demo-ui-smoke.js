// Production UI against the packaged, browser-only demo. No application server,
// user records, CLI, model, or external network is used.
// Run: env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron test/demo-ui-smoke.js
// Set MEMO_DEMO_PRESET_ONLY=1 for an entry + preloaded-content screenshot check.
// Set MEMO_DEMO_DAILY_ONLY=1 for the compact daily summary regression.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const docs = path.resolve(__dirname, '../docs');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-demo-ui-'));
const evidence = process.env.MEMO_DEMO_EVIDENCE || path.join(temporary, 'evidence');
const report = { checks: [], errors: [], unexpectedRequests: [], missingAssets: [] };
const additionalWindows = [];
const productionTheme = JSON.stringify({ theme: 'blueberry', updatedAt: Date.now(), source: 'production-fixture' });
const productionDismissed = 'production-readiness-fixture';
const releasesUrl = 'https://github.com/AnselKocen/pls_collect_my_task/releases';
const demoCliDescription = '使用 AI 功能，需要本机已安装 Claude Code / Codex / CodeBuddy 任一助手的 CLI，并完成登录或认证配置。';
const demoWelcomeDescription = '本页面为 Demo 体验版，页面样式和交互方式与正式版保持一致。AI 功能使用模拟数据；使用正式版时，会真实调用你配置的 AI 助手。你可以先在这里逛一逛，感受一下记忆手帐的样子。🐾';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json' };
const collectConsoleErrors = (prefix = '') => event => {
  if (event.level === 'error' || Number(event.level) >= 3) report.errors.push(prefix + event.message);
};
let server, win, origin;
app.setPath('userData', path.join(temporary, 'profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
const read = code => win.webContents.executeJavaScript(code);
const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`);
const fill = (selector, value) => read(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
async function until(code, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await read(code)) return;
    await pause(20);
  }
  throw new Error('Demo UI timeout: ' + code);
}
function passed(name, details = {}) { report.checks.push({ name, ...details }); console.log('PASS ' + name); }
async function shot(name) {
  await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  fs.mkdirSync(evidence, { recursive: true });
  fs.writeFileSync(path.join(evidence, name + '.png'), (await win.webContents.capturePage()).toPNG());
}
async function enterFromLanding(targetWindow, selector, expectedProtocol) {
  assert.equal(new URL(targetWindow.webContents.getURL()).protocol, expectedProtocol);
  assert.ok(await targetWindow.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(selector)})?.getClientRects().length>0`), 'the real introduction-page demo button must be visible');
  const loaded = new Promise(resolve => targetWindow.webContents.once('did-finish-load', resolve));
  await targetWindow.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await loaded;
  const destination = new URL(targetWindow.webContents.getURL());
  assert.equal(destination.protocol, expectedProtocol);
  assert.ok(destination.pathname.endsWith('/demo/index.html'), 'demo buttons must navigate to the explicit HTML document, including when opened by file://: ' + destination.href);
  passed(expectedProtocol + ' introduction button opens the explicit demo HTML', { button: selector, destination: destination.href });
}
async function closeModals() {
  await read(`window.habitWishDialog?.close(false);document.querySelectorAll('.modal').forEach(e=>e.classList.add('hidden'));document.body.classList.remove('onboarding-open')`);
}
async function instrument() {
  await read(`window.__demoObserved=[];window.addEventListener('cc-task-update',event=>{
    const t=event.detail.task;if(t)window.__demoObserved.push({id:t.id,status:t.status,stage:t.stage,target:t.target,messages:JSON.parse(JSON.stringify(t.messages||[]))});
  });`);
}
async function assertCatOnlyNavigation() {
  assert.equal(await read(`[...document.querySelectorAll('[data-ai-task-details]')].filter(button=>!button.closest('#ccTaskBubble')).length`), 0, 'result navigation must appear only in the cat bubble');
}
async function assertCatResultAvailable() {
  await assertCatOnlyNavigation();
  assert.equal(await read(`(()=>{const bubble=document.getElementById('ccTaskBubble'),button=bubble.querySelector('[data-ai-task-details]');return !bubble.classList.contains('hidden')&&!!button&&!button.hidden&&!button.disabled;})()`), true, 'viewing a result must retain the completion bubble and its navigation until manual X');
}
async function assertDailySummary(kind) {
  await until(`currentDailyDigest && document.getElementById('digestText').textContent.length>10`);
  const sample = await read(`({summary:currentDailyDigest.summary,from:currentDailyDigest.from,date:currentDailyDigest.date,rendered:document.getElementById('digestText').innerText})`);
  const paragraphs = sample.summary.trim().split(/\n\s*\n/);
  assert.equal(paragraphs.length, 2, 'daily summary should contain exactly two date paragraphs');
  assert.ok(sample.summary.length <= 200, 'daily summary should remain compact: ' + sample.summary.length + ' characters');
  for (const [index, key] of [sample.from, sample.date].entries()) {
    const [year, month, day] = key.split('-').map(Number);
    const prefix = `· ${year}年${month}月${day}日，`;
    assert.ok(paragraphs[index].startsWith(prefix), 'daily summary should follow the production date format: ' + prefix);
    assert.ok(paragraphs[index].includes(index===0?'昨天':'今天'), 'each date should clearly identify yesterday or today');
    assert.equal(paragraphs[index].includes('\n'), false, 'each date should have one short paragraph');
  }
  assert.equal(sample.rendered.trim(), sample.summary.trim(), 'the homepage should display the same two paragraphs');
  passed(kind + ' daily summary uses two short dated paragraphs', { characters:sample.summary.length });
  return sample.summary;
}
async function checkDailyFocused() {
  const initial = await assertDailySummary('preset');
  await shot('daily-preset-desktop');
  await task(()=>click('#digestRegenBtn'), 'daily-digest');
  const generated = await assertDailySummary('generated');
  assert.notEqual(generated, initial, 'the generated demo summary should use its alternate fixed wording');
  for (const width of [1200,390]) {
    win.setContentSize(width,900); await pause(120);
    await read(`document.getElementById('digestBanner').scrollIntoView({block:'start',behavior:'instant'})`);
    const layout = await read(`(()=>{const banner=document.getElementById('digestBanner').getBoundingClientRect(),text=document.getElementById('digestText').getBoundingClientRect();return {left:banner.left,right:banner.right,width:innerWidth,textHeight:text.height,scrollWidth:document.documentElement.scrollWidth};})()`);
    assert.ok(layout.left>=-1 && layout.right<=layout.width+1, 'daily banner should fit at '+width+'px: '+JSON.stringify(layout));
    assert.ok(layout.scrollWidth<=layout.width+1);
    assert.ok(layout.textHeight<240, 'the short summary should not dominate the page at '+width+'px');
    await shot('daily-generated-'+width);
  }
  // Recreate the previous demo's long summary in this temporary browser only.
  // Its replacement must preserve unrelated local records and settings.
  const legacySummary=['昨天和今天的便签，记录了正在关心的几件事。','这是一段旧版的长模拟摘要。'.repeat(30)].join(String.fromCharCode(10,10));
  const preserved = await read(`(()=>{const state=window.__MEMO_DEMO__.snapshot();state.suggestions.dailyDigest.summary=${JSON.stringify(legacySummary)};state.memos.push({id:'daily-layout-preserved-note',content:'摘要升级时保留的演示记录',tags:['想法'],createdAt:new Date().toISOString()});localStorage.setItem(window.__MEMO_DEMO__.storageKey,JSON.stringify(state));return {memos:state.memos.length,pools:state.pools.length,theme:state.settings.theme};})()`);
  const loaded = new Promise(resolve=>win.webContents.once('did-finish-load',resolve));win.reload();await loaded;
  await until(`typeof agentStatusKnown!=='undefined' && agentStatusKnown && memos.some(memo=>memo.id==='daily-layout-preserved-note')`);
  await assertDailySummary('migrated');
  assert.equal(await read('memos.length'),preserved.memos);
  assert.equal(await read('window.__MEMO_DEMO__.snapshot().pools.length'),preserved.pools);
  assert.equal(await read('settings.theme'),preserved.theme);
  assert.deepEqual(report.unexpectedRequests,[]);
  assert.deepEqual(report.missingAssets,[]);
  assert.deepEqual(report.errors,[]);
  passed('compact daily summaries fit desktop and mobile; upgrading a previous long demo summary preserves local data without network requests');
}
const graphContent = graph => JSON.stringify({ nodes:graph.nodes.map(node=>node.label), clusters:graph.clusters?.map(cluster=>({title:cluster.title,summary:cluster.summary})), edges:graph.edges, insights:graph.insights, summaries:graph.summaries });
async function checkPresetExperience() {
  await until(`currentDailyDigest && document.getElementById('digestText').textContent.length>10`);
  const initial = await read('window.__MEMO_DEMO__.snapshot()');
  assert.equal(initial.memos.length, 12);
  assert.equal(initial.memos.filter(memo=>memo.tags.includes('健康')).length, 3);
  assert.equal(initial.memos.filter(memo=>memo.tags.includes('学习')).length, 3);
  assert.ok(initial.suggestions.dailyDigest.summary.length > 10);
  assert.doesNotMatch(await read(`document.getElementById('digestText').textContent`), /还没有摘要|暂无记录/);
  await click('#btnWeeklyDigest');
  await until(`weeklyHistory.length>0 && document.querySelector('#weeklyHistory .tag-summary-item')`);
  await click('#weeklyHistory .summary-item-actions button');
  await shot('preset-weekly');
  await assertCatOnlyNavigation();
  await closeModals(); await click('#btnTagSuggest');
  await until(`tagSuggestHistory.length>0 && document.querySelector('#tagSuggestHistory .tag-summary-item')`);
  assert.ok(initial.suggestions.tagSuggestionHistory.some(item=>item.suggestions.length));
  await click('#tagSuggestHistory .summary-item-actions button');
  await shot('preset-tag-suggestions');
  await closeModals(); await click('#btnTagGraph');
  await until(`graphHistory.length>0 && document.querySelector('#graphContainer .graph-node')`);
  const preview = await read('structuredClone(graphHistory[graphIndex])');
  assert.equal(preview.coverage.matchedCount, 12);
  assert.equal(preview.coverage.processedCount, 12);
  const previewText = graphContent(preview);
  assert.match(previewText, /健康|运动|减肥/);
  assert.match(previewText, /学习|复习|英语/);
  await checkGraphHistoryMetadata();
  await shot('preset-graph');
  await closeModals(); await click('#btnHabitTrack');
  await until('habitPools.length===3');
  assert.equal(initial.pools.length, 3);
  assert.ok(initial.pools.some(pool=>pool.id==='demo-pool-daily'));
  assert.ok(initial.pools.some(pool=>pool.id==='demo-pool-health'));
  assert.ok(initial.pools.some(pool=>pool.id==='demo-pool-study'));
  assert.equal(new Set(initial.pools.map(pool=>JSON.stringify(pool.habits))).size, 3, 'each sample pool should have different cards');
  for (const pool of initial.pools) assert.equal(pool.habits.length, 30);
  await read(`document.getElementById('habitPoolList').scrollIntoView({block:'end'})`);
  await shot('preset-habit-pools');
  await click('.habit-tab[data-tab="draw"]');
  for (const pool of initial.pools) {
    await until(`document.querySelector('.habit-draw-pool-chip[data-id="${pool.id}"]')`);
    await click(`.habit-draw-pool-chip[data-id="${pool.id}"]`);
    const before = await read('window.__MEMO_DEMO__.snapshot().logs.length');
    await click('#habitDrawBtn');
    await until(`window.__MEMO_DEMO__.snapshot().logs.length===${before+1}`);
    const log = await read('window.__MEMO_DEMO__.snapshot().logs.at(-1)');
    assert.equal(log.poolId, pool.id);
    assert.ok(pool.habits.includes(log.habit));
    await until(`document.querySelector('.habit-today-complete-btn[data-id="${log.id}"]')`);
    await click(`.habit-today-complete-btn[data-id="${log.id}"]`);
    await until(`window.__MEMO_DEMO__.snapshot().logs.find(log=>log.id===${JSON.stringify(log.id)}).completed`);
    await click('#habitDrawBack');
  }
  await click('.habit-tab[data-tab="calendar"]');
  await until(`document.querySelectorAll('.habit-log-item').length>=3`);
  await shot('preset-pools-checkins');
  await closeModals();
  assert.equal(await read(`window.__MEMO_DEMO__.requests.filter(request=>request.method==='POST'&&(request.path==='/api/cc/ask'||request.path==='/api/habit/wish'||request.path==='/api/habit/pools/generate')).length`), 0, 'sample features must already have content before generating any result');
  passed('12 sample notes and populated summaries, suggestions, graph and three distinct pools can be explored, drawn and completed without generating');
  return { initial, preview };
}
async function checkThemedGraphs() {
  const themes = [ ['健康', /健康|运动|饮食|体重/], ['运动', /运动|步行|锻炼/], ['减肥', /减肥|体重|饮食|轻盈/], ['学习', /学习|复习|英语|阅读/] ];
  const fixed = {};
  for (const [tag, expected] of themes) {
    await closeModals(); await click('#btnTagGraph');
    await until('graphHistory.length>0');
    await read(`document.querySelector('#graphTagPicker [data-action="expand"]')?.click()`);
    await click(`#graphTagPicker [data-tag="${tag}"]`);
    await task(()=>click('#graphRegenBtn'), 'graph');
    const graph = await read('structuredClone(graphHistory[graphIndex])');
    const selectedIds = await read(`memos.filter(memo=>memo.tags.includes(${JSON.stringify(tag)})).map(memo=>memo.id)`);
    assert.ok(selectedIds.length > 0);
    assert.deepEqual(graph.tags, [tag]);
    assert.equal(graph.coverage.processedCount, selectedIds.length);
    assert.equal(graph.coverage.matchedCount, selectedIds.length);
    const refs = [...new Set([...graph.nodes,...(graph.clusters || [])].flatMap(item=>item.memoIds || []))];
    assert.ok(refs.length > 0);
    assert.ok(refs.every(id=>selectedIds.includes(id)), 'themed graphs must reference only notes in their selected scope');
    assert.match(graphContent(graph), expected);
    fixed[tag] = graphContent(graph);
    assert.equal(await read(`document.getElementById('graphCoverage').parentElement.id`), 'graphNavMeta');
    assert.ok(await read(`document.getElementById('graphNavDate').textContent.includes(String(new Date(graphHistory[graphIndex].generatedAt).getFullYear()))`));
    if (tag==='健康' || tag==='学习') await shot('graph-theme-'+(tag==='健康'?'health':'study'));
  }
  assert.notEqual(fixed['健康'], fixed['学习']);
  for (const tag of ['健康','学习']) {
    await closeModals(); await click('#btnTagGraph'); await until('graphHistory.length>0');
    await read(`document.querySelector('#graphTagPicker [data-action="expand"]')?.click()`);
    await click(`#graphTagPicker [data-tag="${tag}"]`);
    await task(()=>click('#graphRegenBtn'), 'graph');
    assert.equal(graphContent(await read('structuredClone(graphHistory[graphIndex])')), fixed[tag], 'a repeated themed AI task must return the same preset content');
  }
  await closeModals();
  passed('health, exercise, weight and study graph scopes use matching notes and fixed theme-specific results');
}
async function checkGraphHistoryMetadata() {
  const modern = await read(`(()=>{const coverage=document.getElementById('graphCoverage');return {tag:coverage.tagName,parent:coverage.parentElement.id,coverage:coverage.textContent,meta:document.getElementById('graphNavMeta').textContent,footer:document.getElementById('graphDate').textContent,headerCoverage:!!document.querySelector('.ga-header #graphCoverage'),year:new Date(graphHistory[graphIndex].generatedAt).getFullYear()};})()`);
  assert.equal(modern.tag, 'SPAN');
  assert.equal(modern.parent, 'graphNavMeta');
  assert.equal(modern.headerCoverage, false, 'graph statistics must not occupy a separate header row');
  assert.match(modern.coverage, /已分析 \d+\/\d+ 条便签 · \d+ 批/);
  assert.ok(modern.meta.includes(String(modern.year)));
  assert.ok(modern.footer.includes(String(modern.year)));
  await read(`(()=>{window.__demoGraphIndex=graphIndex;const legacy=structuredClone(graphHistory[graphIndex]);legacy.id='ui-legacy-graph';legacy.generatedAt='2024-02-03T04:05:00.000Z';delete legacy.coverage;graphHistory.push(legacy);graphIndex=graphHistory.length-1;renderCurrentGraph();})()`);
  const legacy = await read(`({coverage:document.getElementById('graphCoverage').textContent,meta:document.getElementById('graphNavMeta').textContent,footer:document.getElementById('graphDate').textContent,header:document.querySelector('#graphModal .ga-header').textContent})`);
  assert.equal(legacy.coverage, '', 'legacy graphs without coverage should not show an obsolete notice');
  assert.ok(legacy.meta.includes('2024'));
  assert.ok(legacy.footer.includes('2024'));
  assert.doesNotMatch(legacy.header, /之前留下的图谱|重新整理最近的记录/);
  await read(`graphHistory.pop();graphIndex=window.__demoGraphIndex;renderCurrentGraph()`);
  passed('each graph history shows its year and analysis beside its navigation date, without a legacy warning or separate statistics row');
}
async function assertNoAssistantDetection() {
  assert.deepEqual(await read(`window.__MEMO_DEMO__.requests.filter(request=>request.path==='/api/ai/readiness'||request.path.startsWith('/api/ai/readiness/'))`), [], 'demo must not inspect or test the visitor\'s installed assistants');
}
async function checkDemoWelcome() {
  await until(`!document.getElementById('agentReadinessModal').classList.contains('hidden') && document.getElementById('demoReadinessNotice').getClientRects().length>0`);
  assert.equal(await read(`document.getElementById('readinessCliDescription').textContent.trim()`), demoCliDescription);
  assert.equal(await read(`document.getElementById('demoReadinessNotice').textContent.trim()`), demoWelcomeDescription);
  assert.equal(await read(`document.querySelector('#agentReadinessModal [role="dialog"]').innerText.includes('日常记录无需 AI。')`), true);
  assert.doesNotMatch(await read(`document.querySelector('#agentReadinessModal [role="dialog"]').innerText`), /重新检测|测试连接|下方会显示本机助手|正在检查本机助手/);
  assert.equal(await read(`[...document.querySelectorAll('[data-production-only]')].some(element=>element.getClientRects().length>0)`), false);
  assert.equal(await read(`document.querySelectorAll('#readinessAgents .readiness-agent').length`), 0, 'demo must not manufacture detected assistant cards');
  await assertNoAssistantDetection();
}
async function checkDemoChrome() {
  const presentation = await read(`(()=>{
    const notice=document.getElementById('demoNotice'),label=document.getElementById('demoFooterLabel'),help=document.getElementById('btnHelp'),link=notice.querySelector('a'),banner=document.getElementById('digestBanner');
    const layout=()=>[banner,document.querySelector('.filter-bar')].map(element=>element.getBoundingClientRect().toJSON());
    const before=layout(),originalStyle=notice.style.cssText;
    notice.style.setProperty('display','none','important');const withoutNotice=layout();notice.style.cssText=originalStyle;
    return {noticeVisible:notice.getClientRects().length>0,noticePosition:getComputedStyle(notice).position,noticeInBanner:notice.parentElement===banner,notice:notice.getBoundingClientRect().toJSON(),dots:banner.querySelector('.theme-dots').getBoundingClientRect().toJSON(),layoutUnchanged:JSON.stringify(before)===JSON.stringify(withoutNotice),noticeText:notice.textContent,noticeFont:getComputedStyle(notice).fontFamily,bodyFont:getComputedStyle(document.body).fontFamily,noticeColor:getComputedStyle(notice).color,href:link.href,target:link.target,rel:link.rel,link:link.getBoundingClientRect().toJSON(),label:label.textContent.trim(),labelVisible:label.getClientRects().length>0,labelInFooter:!!label.closest('.app-footer'),help:help.getBoundingClientRect().toJSON(),svg:help.querySelector('svg').getBoundingClientRect().toJSON(),footer:help.closest('.app-footer').getBoundingClientRect().toJSON()};
  })()`);
  assert.equal(presentation.noticeVisible, true);
  assert.equal(presentation.noticeInBanner, true);
  assert.equal(presentation.noticePosition, 'absolute', 'demo notice floats without taking up layout space');
  assert.ok(presentation.notice.left >= presentation.dots.right, 'demo notice sits to the right of the theme dots');
  assert.ok(Math.abs(presentation.notice.top+presentation.notice.height/2-presentation.dots.top-presentation.dots.height/2)<1, 'demo notice and theme dots share the same row');
  assert.equal(presentation.layoutUnchanged, true, 'showing or hiding the floating demo notice must not move or resize the digest or filter area');
  assert.ok(presentation.link.left>=presentation.notice.left-1 && presentation.link.right<=presentation.notice.right+1, 'release link stays fully visible even on narrow screens');
  assert.match(presentation.noticeText, /Demo 体验版/);
  assert.equal(presentation.noticeText.replace(/\s+/g,' ').trim(), '这是 Demo 体验版。想体验完整功能，可以 前往 GitHub 下载正式版');
  assert.equal(presentation.noticeFont, presentation.bodyFont, 'demo banner uses the journal font');
  assert.equal(presentation.href, releasesUrl);
  assert.equal(presentation.target, '_blank');
  for (const value of ['noopener','noreferrer']) assert.ok(presentation.rel.split(/\s+/).includes(value));
  assert.equal(presentation.label, 'Demo 试用版');
  assert.equal(presentation.labelVisible, true);
  assert.equal(presentation.labelInFooter, true);
  assert.ok(Math.abs(presentation.help.width - 19.44) < .1 && Math.abs(presentation.help.height - 19.44) < .1, 'help circle is 81% of its former 24px size');
  assert.ok(Math.abs(presentation.svg.width - 11.34) < .1 && Math.abs(presentation.svg.height - 14.58) < .1, 'the question mark shrinks with its circle');
  assert.ok(presentation.help.top >= presentation.footer.top && presentation.help.bottom <= presentation.footer.bottom, 'smaller help has room inside the footer');
  return presentation;
}
async function boot() {
  await until(`window.__MEMO_DEMO__ && typeof agentStatusKnown!=='undefined' && agentStatusKnown && aiState.configured && memos.length>0 && document.getElementById('ccScene').querySelector('svg')`);
  await until(`window.MemoOnboarding && document.getElementById('demoReadinessNotice').getClientRects().length>0`);
  await checkDemoWelcome();
  await shot('demo-welcome');
  await click('#agentReadinessOk');
  await until(`document.getElementById('agentReadinessModal').classList.contains('hidden')`);
  const presentation = await checkDemoChrome();
  passed('demo has a themed release banner, trial label and smaller footer help; welcome skips assistant detection');
  await instrument();
  await assertCatOnlyNavigation();
  return presentation;
}
async function task(trigger, type, options = {}) {
  const previous = await read('window._ccLatestTask?.id || null');
  await trigger();
  await until(`window._ccLatestTask?.id!==${JSON.stringify(previous)} && window._ccLatestTask?.status==='running'`);
  const id = await read('window._ccLatestTask.id');
  const busy = await read(`({cat:window._ccActivity.getState(),bubble:document.getElementById('ccTaskBubble').textContent,hidden:document.getElementById('ccTaskBubble').classList.contains('hidden'),agentDisabled:document.getElementById('agentSelect').disabled,view:[...document.querySelectorAll('[data-ai-task-details]')].some(e=>!e.hidden&&!e.disabled)})`);
  assert.ok(['thinking', 'coding', 'looking', 'sweeping'].includes(busy.cat), JSON.stringify(busy));
  assert.equal(busy.hidden, false);
  assert.ok(busy.bubble.trim());
  assert.equal(busy.agentDisabled, true);
  assert.equal(busy.view, false, 'running tasks must not expose a result destination');
  if (options.closeWhileRunning) await closeModals();
  await until(`window._ccLatestTask?.id===${JSON.stringify(id)} && window._ccLatestTask.status==='completed' && _ccActiveTasks===0`);
  await until(`document.getElementById('ccScene').classList.contains('st-happy')`);
  const result = await read('JSON.parse(JSON.stringify(window._ccLatestTask))');
  assert.equal(result.target.type, type);
  assert.match(await read(`document.getElementById('ccTaskBubble').textContent`), /已完成/);
  await assertCatOnlyNavigation();
  if (type !== 'daily-digest') await assertCatResultAvailable();
  if (type === 'daily-digest') await assertDailySummary('generated');
  const updates = await read(`window.__demoObserved.filter(t=>t.id===${JSON.stringify(id)})`);
  const stages = [...new Set(updates.filter(t => t.status === 'running').map(t => t.stage))];
  assert.ok(stages.length >= 2, 'tasks must publish the simulated work stages');
  assert.ok(updates.some(t => t.status === 'completed'));
  if (options.screenshot) await shot(options.screenshot);
  passed(type + ' shows running stages, cat speech, and the production happy/OK completion', { stages });
  return result;
}

async function run() {
  assert.ok(fs.existsSync(path.join(docs, 'demo/index.html')), 'Build first: node scripts/build-demo.js');
  server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/__demo-test-setup.html') {
      response.writeHead(200, { 'Content-Type': mime['.html'] });
      response.end('<!doctype html><title>Isolated test setup</title><link rel="icon" href="data:,"><script>localStorage.setItem("memo:theme-selection:v1",' + JSON.stringify(productionTheme) + ');localStorage.setItem("memo:agent-readiness:dismissed",' + JSON.stringify(productionDismissed) + ');</script>');
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      report.unexpectedRequests.push(request.method + ' ' + url.pathname);
      response.writeHead(500); response.end('Demo API escaped its in-browser adapter'); return;
    }
    const file = path.resolve(docs, '.' + decodeURIComponent(url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname));
    if (!file.startsWith(docs + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      report.missingAssets.push(url.pathname); response.writeHead(404); response.end('Not found'); return;
    }
    response.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  win = new BrowserWindow({ show: false, width: 1200, height: 900, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.webContents.on('console-message', collectConsoleErrors());
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    const url = new URL(details.url);
    const unexpected = url.origin !== origin || url.pathname.startsWith('/api/');
    if (unexpected) report.unexpectedRequests.push(details.method + ' ' + details.url);
    callback({ cancel: unexpected });
  });
  await win.loadURL(origin + '/__demo-test-setup.html');
  await win.loadURL(origin + '/index.html');
  await enterFromLanding(win, '.hero-try', 'http:');
  await until(`window.__MEMO_DEMO__ && typeof agentStatusKnown!=='undefined' && agentStatusKnown && memos.length>0`);
  // The actual button navigation has passed. Reload this same document with a
  // shorter simulated delay so the remaining task matrix runs quickly.
  const demoURL = new URL(win.webContents.getURL()); demoURL.searchParams.set('demoDelay', '180');
  await win.loadURL(demoURL.href);
  const initialDemoChrome = await boot();
  assert.equal(await read(`document.documentElement.dataset.theme || 'gold'`), 'gold', 'demo must not consume the real app theme key');
  assert.equal(await read(`localStorage.getItem('memo:theme-selection:v1')`), productionTheme);
  assert.equal(await read(`localStorage.getItem('memo:agent-readiness:dismissed')`), productionDismissed);
  passed('demo ignores the existing production theme and onboarding storage');
  assert.equal(await read(`typeof marked.parse==='function' && typeof d3.forceSimulation==='function'`), true, 'graph and Markdown libraries must be bundled locally');
  await assertDailySummary('preset');
  await shot('homepage');
  passed('latest production page boots with sample records and bundled offline dependencies', { records: await read('memos.length') });
  if (process.env.MEMO_DEMO_DAILY_ONLY === '1') {
    await checkDailyFocused();
    report.ok=true;
    return;
  }
  const presets = await checkPresetExperience();
  if (process.env.MEMO_DEMO_PRESET_ONLY === '1') {
    assert.deepEqual(report.unexpectedRequests, []);
    assert.deepEqual(report.missingAssets, []);
    assert.deepEqual(report.errors, []);
    passed('the preloaded demo experience runs without API network, missing assets or console errors');
    report.ok = true;
    return;
  }

  // The ordinary data controls still perform real browser-local mutations.
  const initialCount = await read('memos.length');
  await click('#tagManagerBtn');
  await fill('#newTagName', '演示验证'); await click('#addNewTagBtn');
  await until(`allTags.includes('演示验证')`);
  await click('#tagManagerClose');
  await read(`document.querySelector('#tagSelector .ts-more-btn')?.click()`);
  await click('#tagSelector [data-tag="演示验证"]');
  await fill('#memoInput', '离线演示测试记录 <script>plain text</script>');
  await click('#sendBtn');
  await until(`memos.length===${initialCount + 1}`);
  const memoId = await read(`memos.find(m=>m.content.startsWith('离线演示测试记录')).id`);
  assert.equal(await read(`memos.find(m=>m.id===${JSON.stringify(memoId)}).tags.includes('演示验证')`), true);
  const card = `.memo-card[data-id="${memoId}"]`;
  await click(card + ' [title="置顶"]');
  await until(`memos.find(m=>m.id===${JSON.stringify(memoId)}).pinned`);
  await click(card + ' [title="编辑"]');
  await fill(card + ' .memo-edit-input', '离线演示测试记录：已编辑');
  await click(card + ' .memo-edit-save');
  await until(`memos.find(m=>m.id===${JSON.stringify(memoId)}).content==='离线演示测试记录：已编辑'`);
  await fill('#searchInput', '离线演示测试记录');
  await until(`document.getElementById('searchHint').textContent==='找到 1 条便签'`);
  assert.equal(await read(`document.querySelectorAll('.memo-card').length`), 1);
  await click('#searchClearBtn');
  await click(card + ' [title="删除"]'); await click('#confirmOk');
  await until(`!memos.some(m=>m.id===${JSON.stringify(memoId)})`);
  await click('#tagManagerBtn'); await click('.tag-delete[data-tag="演示验证"]'); await click('#confirmOk');
  await until(`!allTags.includes('演示验证')`); await click('#tagManagerClose');
  assert.equal(await read('memos.length'), initialCount);
  passed('sample notes support add, tags, pin, edit, search, delete, and tag removal');

  // Every AI entry uses the unmodified production task + cat machinery.
  await task(() => click('#digestRegenBtn'), 'daily-digest', { screenshot: 'daily-complete' });
  const digestText = await read(`document.getElementById('digestText').textContent`);
  assert.ok(digestText.length > 10);
  assert.notEqual(await read('currentDailyDigest.summary'), presets.initial.suggestions.dailyDigest.summary, 'generating a summary should visibly differ from the initial preview');
  assert.equal(await read(`[...document.querySelectorAll('[data-ai-task-details]')].some(e=>!e.hidden&&!e.disabled)`), false);
  await task(() => click('#digestRegenBtn'), 'daily-digest');
  assert.equal(await read(`document.getElementById('digestText').textContent`), digestText, 'the AI response must be fixed across repeated runs');
  passed('repeated AI requests return the same fixed content');
  for (const [entry, generate, type, resultSelector] of [
    ['#btnTagSuggest', '#tagSuggestGenBtn', 'tag-suggestions', '#tagSuggestHistory .tag-summary-item'],
    ['#btnTagGraph', '#graphRegenBtn', 'graph', '#graphContainer .graph-node'],
    ['#btnWeeklyDigest', '#weeklyGenBtn', 'weekly-digest', '#weeklyHistory .tag-summary-item']
  ]) {
    await closeModals(); await click(entry);
    await task(() => click(generate), type, { screenshot: type + '-complete', closeWhileRunning: type === 'weekly-digest' });
    await until(`document.querySelector(${JSON.stringify(resultSelector)})`);
    if (type === 'graph') {
      await checkGraphHistoryMetadata();
      const generated = await read('structuredClone(graphHistory[graphIndex])');
      assert.notEqual(graphContent(generated), graphContent(presets.preview), 'new graph content should differ from the initial preview');
      await click('#graphPrev');
      assert.equal(await read('graphHistory[graphIndex].id'), presets.preview.id);
      assert.ok(await read(`document.getElementById('graphNavDate').textContent.includes(String(new Date(graphHistory[graphIndex].generatedAt).getFullYear()))`));
      await shot('graph-history-preset');
      await click('#graphNext');
      assert.equal(await read('graphHistory[graphIndex].id'), generated.id);
      assert.equal(graphContent(await read('structuredClone(graphHistory[graphIndex])')), graphContent(generated));
      passed('graph history previous and next compare the initial preview with the new fixed result');
    }
    if (type === 'weekly-digest') assert.notEqual(await read('weeklyHistory[0].summary'), presets.initial.suggestions.weeklyDigests[0].summary);
    if (type === 'tag-suggestions') assert.notDeepEqual(await read('tagSuggestHistory[0].suggestions'), presets.initial.suggestions.tagSuggestionHistory[0].suggestions);
    await closeModals();
    assert.equal(await read(`window.openAITaskDestination()`), true);
    await until(`document.querySelector(${JSON.stringify(resultSelector)}).getClientRects().length>0`);
    passed(type + ' opens its generated result through the production destination control');
  }
  await checkThemedGraphs();

  // The plan conversation streams progressive question text, then creates a pool.
  await closeModals(); await click('#btnHabitTrack'); await until(`habitPools.length>0`); await click('#habitWishStart');
  await read(`window.__demoQuestions=[];new MutationObserver(()=>{const e=document.querySelector('#habitWishMessages [data-current]');if(e&&e.textContent!=='正在想一想…')window.__demoQuestions.push(e.textContent);}).observe(document.getElementById('habitWishMessages'),{childList:true,subtree:true,characterData:true});`);
  await fill('#habitWishInput', '我想养成运动和健康饮食的习惯');
  await task(() => click('#habitWishSubmit'), 'habit-wish');
  await until(`document.querySelectorAll('.habit-wish-option').length===4`);
  const questionGrowth = await read(`[...new Set(window.__demoQuestions)].filter(Boolean)`);
  assert.ok(questionGrowth.length >= 3, 'plan dialogue should visibly grow before showing options');
  await task(() => click('.habit-wish-option'), 'habit-wish');
  await until(`document.querySelectorAll('.habit-wish-option').length===4`);
  const poolBeforeWish = await read('habitPools.length');
  const wishTask = await task(() => click('.habit-wish-option'), 'habit-pool');
  await until(`habitPools.length===${poolBeforeWish + 1}`);
  assert.equal(await read(`habitPools.find(p=>p.id===${JSON.stringify(wishTask.target.id)}).habits.length`), 30);
  const healthWishPool = await read(`structuredClone(habitPools.find(p=>p.id===${JSON.stringify(wishTask.target.id)}))`);
  assert.match(JSON.stringify(healthWishPool.habits), /运动|步行|饮食|体重|健康/);
  assert.notDeepEqual(healthWishPool.habits, presets.initial.pools.find(pool=>pool.id==='demo-pool-study').habits);
  await read(`showHabitPoolDetail(habitPools.find(pool=>pool.id!==${JSON.stringify(wishTask.target.id)}).id)`);
  await assertCatResultAvailable();
  assert.equal(await read(`document.getElementById('habitWishProgress').classList.contains('hidden')`), false, 'viewing an older pool must retain the new wish notice');
  assert.equal(await read(`window.openAITaskDestination()`), true);
  await until(`habitDetailPoolId===${JSON.stringify(wishTask.target.id)}`);
  await assertCatResultAvailable();
  assert.equal(await read(`document.getElementById('habitWishProgress').classList.contains('hidden') && document.getElementById('habitWishSuccess').classList.contains('hidden')`), true, 'viewing the generated pool should still clear its internal wish banners');
  await click('#habitPoolDetailClose');
  await click('#ccTaskBubble [data-ai-task-details]');
  await until(`!document.getElementById('habitPoolDetailModal').classList.contains('hidden') && habitDetailPoolId===${JSON.stringify(wishTask.target.id)}`);
  await pause(2200); await assertCatResultAvailable();
  await shot('wish-pool');
  await click('#ccBubbleClose');
  await until(`document.getElementById('ccTaskBubble').classList.contains('hidden')`);
  await read('window.refreshCurrentAITask()');
  assert.equal(await read(`document.getElementById('ccTaskBubble').classList.contains('hidden')`), true);
  passed('plan dialogue streams and saves 30 habits; viewed wish banners clear while cat result navigation remains until manual X');

  // Text and file materials share the same fully simulated task experience.
  await closeModals(); await click('#btnHabitTrack');
  await fill('#habitMaterialText', '演示素材：学习英语，每天阅读一段课文，复习词汇并做一次主动回忆。');
  const poolBeforeMaterial = await read('habitPools.length');
  const studyMaterialTask = await task(() => click('#habitMaterialSubmit'), 'habit-pool');
  await until(`habitPools.length===${poolBeforeMaterial + 1}`);
  const studyMaterialPool = await read(`structuredClone(habitPools.find(pool=>pool.id===${JSON.stringify(studyMaterialTask.target.id)}))`);
  assert.match(JSON.stringify(studyMaterialPool.habits), /学习|英语|复习|阅读|词汇/);
  assert.notDeepEqual(studyMaterialPool.habits, healthWishPool.habits, 'health wishes and study materials must not return the same cards');
  await read(`(()=>{const transfer=new DataTransfer();transfer.items.add(new File(['仅用于验证离线模拟的素材内容。'],'演示素材.txt',{type:'text/plain'}));const input=document.getElementById('habitFileInput');input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await until(`document.getElementById('habitMaterialFileName').textContent==='演示素材.txt'`);
  const genericMaterialTask = await task(() => click('#habitMaterialSubmit'), 'habit-pool');
  await until(`habitPools.length===${poolBeforeMaterial + 2}`);
  assert.deepEqual(await read(`habitPools.find(pool=>pool.id===${JSON.stringify(genericMaterialTask.target.id)}).habits`), presets.initial.pools.find(pool=>pool.id==='demo-pool-daily').habits, 'unrecognized material should use the fixed general group');
  passed('health wishes, study text and generic uploaded files create different fixed card groups with full task feedback');

  await click('.habit-tab[data-tab="draw"]');
  await until(`document.querySelector('.habit-draw-pool-chip')`); await click('.habit-draw-pool-chip'); await click('#habitDrawBtn');
  await until(`document.getElementById('habitDrawContent').textContent.length>0 && document.querySelector('.habit-today-complete-btn:not(.completed)')`);
  await click('.habit-today-complete-btn:not(.completed)');
  await until(`document.querySelector('.habit-today-complete-btn.completed')`);
  await click('.habit-tab[data-tab="calendar"]'); await until(`document.querySelector('.habit-log-item')`);
  passed('drawn habits can be completed and appear in the local check-in calendar');

  await closeModals(); await click('#btnBlindBox'); await click('#blindboxGoBtn');
  await until(`!document.getElementById('blindboxResult').classList.contains('hidden') && document.getElementById('blindboxContent').textContent.length>0`);
  passed('the task blind box draws a real sample note');
  await closeModals(); await click('#settingsToggle');
  await read(`document.getElementById('agentSelect').value='codex';document.getElementById('agentSelect').dispatchEvent(new Event('change',{bubbles:true}));`);
  await until(`settings.agent==='codex' && aiState.agent==='codex'`);
  await read(`document.getElementById('themeSelect').value='mintchoc';document.getElementById('themeSelect').dispatchEvent(new Event('change',{bubbles:true}));`);
  await until(`document.documentElement.dataset.theme==='mintchoc'`);
  assert.notEqual((await checkDemoChrome()).noticeColor, initialDemoChrome.noticeColor, 'demo notice text follows the selected journal theme');
  await click('#btnScheduledTasks'); await fill('#scheduledContent', '离线演示提醒'); await fill('#scheduledTime', '23:59'); await click('#scheduledAddBtn');
  await until(`document.getElementById('scheduledList').textContent.includes('离线演示提醒')`);
  await click('#scheduledClose'); await click('#btnDataManagement'); await until(`document.getElementById('storageStatus').textContent.includes('便签')`);
  await click('#storageBackup'); await until(`document.getElementById('storageMessage').textContent.includes('备份完成')`);
  passed('assistant selection, themes, reminders, and backup controls remain interactive');

  await closeModals();
  const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve)); win.reload(); await loaded;
  await until(`typeof agentStatusKnown!=='undefined' && agentStatusKnown && memos.length>0`);
  assert.equal(await read(`settings.agent`), 'codex');
  assert.equal(await read(`document.documentElement.dataset.theme`), 'mintchoc');
  await instrument();
  await until(`typeof _ccCtrl.getIdlePlan==='function'`);
  assert.equal(await read(`document.getElementById('ccTaskBubble').classList.contains('hidden')`), true, 'reload should preserve the existing behavior of not restoring old completion bubbles');
  assert.equal(await read(`document.getElementById('agentReadinessModal').classList.contains('hidden')`), true, 'dismissed demo welcome stays closed on reload');
  await click('#btnHelp');
  await checkDemoWelcome();
  await click('#readinessGuideOpen');
  await until(`!document.getElementById('guideModal').classList.contains('hidden')`);
  await click('#guideOk');
  await checkDemoWelcome();
  await click('#agentReadinessClose');
  await until(`document.getElementById('agentReadinessModal').classList.contains('hidden')`);
  await assertNoAssistantDetection();
  await assertCatOnlyNavigation();
  passed('browser-local settings and sample changes survive reload');

  // Observe an idle invitation using only a shortened copy of its 30s timer.
  // The invitation text, DOM, theme link, and visibility logic stay production.
  await until(`!window._ccActivity.isBusy()`);
  await read(`(()=>{document.getElementById('ccTaskBubble').classList.add('hidden');const original=window.setInterval;window.setInterval=(fn,ms,...args)=>original(fn,ms===30000?100:ms,...args);_scheduleCCIdle();window.setInterval=original;})()`);
  await until(`document.getElementById('ccTaskBubble').dataset.ccBubbleKind==='invitation' && !document.getElementById('ccTaskBubble').classList.contains('hidden')`);
  assert.match(await read(`document.getElementById('ccTaskBubble').textContent`), /喵嗷，去不去咪的家里玩/);
  const room = await read(`document.querySelector('.cc-cat-home').href`);
  assert.equal(new URL(room).origin, origin);
  assert.equal(new URL(room).searchParams.get('theme'), 'mintchoc');
  passed('idle cat speech invites visitors to the bundled room with the current theme');
  await read('_stopCCIdle();document.getElementById("ccTaskBubble").classList.add("hidden")');

  const roomWindow = new BrowserWindow({ show: false, width: 1100, height: 900, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  additionalWindows.push(roomWindow);
  roomWindow.webContents.on('console-message', collectConsoleErrors('Room: '));
  const roomRead = code => roomWindow.webContents.executeJavaScript(code);
  const untilRoom = async code => {
    for (let i = 0; i < 300; i++) { if (await roomRead(code)) return; await pause(30); }
    throw new Error('Demo room timeout: ' + code);
  };
  await roomWindow.loadURL(room);
  await untilRoom(`window.CatRoomThemes && !window.CatRoomThemes.snapshot().busy && document.getElementById('room').naturalWidth>0`);
  assert.equal(await roomRead(`window.CatRoomThemes.snapshot().theme`), 'mintchoc');
  assert.equal(await roomRead(`window.CatRoomThemes.snapshot().error`), null);
  await roomRead(`document.getElementById('roomThemeSelect').value='summer';document.getElementById('roomThemeSelect').dispatchEvent(new Event('change',{bubbles:true}))`);
  await untilRoom(`window.CatRoomThemes.snapshot().theme==='summer' && !window.CatRoomThemes.snapshot().busy`);
  await until(`document.documentElement.dataset.theme==='summer'`);
  await read(`document.getElementById('themeSelect').value='berry';document.getElementById('themeSelect').dispatchEvent(new Event('change',{bubbles:true}))`);
  await untilRoom(`window.CatRoomThemes.snapshot().theme==='berry' && !window.CatRoomThemes.snapshot().busy`);
  await until(`document.documentElement.dataset.theme==='berry'`);
  await roomRead(`document.getElementById('zoomIn').click()`);
  assert.equal(await roomRead(`document.getElementById('zoomLabel').textContent`), '125%');
  fs.writeFileSync(path.join(evidence, 'bundled-cat-room.png'), (await roomWindow.webContents.capturePage()).toPNG());
  assert.equal(await read(`localStorage.getItem('memo:theme-selection:v1')`), productionTheme);
  assert.equal(await roomRead(`localStorage.getItem('memo:theme-selection:v1')`), productionTheme);
  assert.equal(await read(`localStorage.getItem('memo:agent-readiness:dismissed')`), productionDismissed);
  roomWindow.destroy();
  passed('bundled cat room loads its scene, zooms, and synchronizes demo themes in both directions without touching production storage');

  for (const width of [1200, 390]) {
    win.setContentSize(width, 900); await pause(120);
    await checkDemoChrome();
    const layout = await read(`({width:innerWidth,scroll:document.documentElement.scrollWidth})`);
    assert.ok(layout.scroll <= layout.width + 1, 'page overflow at width ' + width + ': ' + JSON.stringify(layout));
    await shot('homepage-' + width);
    await click('#btnWeeklyDigest');
    const bounds = await read(`(()=>{const r=document.querySelector('#weeklyModal .modal-content').getBoundingClientRect();return {left:r.left,right:r.right,width:innerWidth};})()`);
    assert.ok(bounds.left >= -1 && bounds.right <= bounds.width + 1, JSON.stringify(bounds));
    await shot('weekly-' + width); await closeModals();
  }
  passed('desktop and 390px layouts keep the homepage and task results inside the viewport');

  const fileWindow = new BrowserWindow({ show: false, width: 1200, height: 900, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  additionalWindows.push(fileWindow);
  fileWindow.webContents.on('console-message', collectConsoleErrors('File: '));
  await fileWindow.loadFile(path.join(docs, 'index.html'));
  await enterFromLanding(fileWindow, '.cta-big', 'file:');
  const fileRead = code => fileWindow.webContents.executeJavaScript(code);
  let fileReady = false;
  for (let i = 0; i < 300; i++) {
    if (await fileRead(`window.__MEMO_DEMO__ && typeof agentStatusKnown!=='undefined' && agentStatusKnown && memos.length>0 && typeof marked.parse==='function' && typeof d3.forceSimulation==='function'`)) { fileReady = true; break; }
    await pause(30);
  }
  assert.equal(fileReady, true, 'file:// direct opening must boot the full mock');
  assert.equal(await fileRead(`document.getElementById('demoReadinessNotice').textContent.trim()`), demoWelcomeDescription);
  assert.deepEqual(await fileRead(`window.__MEMO_DEMO__.requests.filter(request=>request.path==='/api/ai/readiness'||request.path.startsWith('/api/ai/readiness/'))`), [], 'file:// demo must also skip assistant detection');
  await fileRead(`document.getElementById('agentReadinessOk').click();document.getElementById('digestRegenBtn').click()`);
  let fileTaskComplete = false;
  for (let i = 0; i < 300; i++) {
    if (await fileRead(`window._ccLatestTask?.status==='completed' && document.getElementById('digestText').textContent.length>10 && _ccActiveTasks===0`)) { fileTaskComplete = true; break; }
    await pause(30);
  }
  assert.equal(fileTaskComplete, true, 'file:// direct opening must simulate AI tasks');
  fileWindow.destroy();
  passed('opening the introduction by file:// and clicking the demo CTA boots dependencies and completes a simulated AI task');
  assert.deepEqual(report.unexpectedRequests, [], 'demo must never reach a real API or remote asset');
  assert.deepEqual(report.missingAssets, [], 'all packaged resources must exist');
  assert.deepEqual(report.errors, [], 'no runtime errors or CSP violations');
  await assertNoAssistantDetection();
  passed('all demonstrated features run without API network, external assets, or console errors');
  report.ok = true;
}

app.whenReady().then(run).catch(error => {
  report.ok = false; report.error = error.stack; console.error(error.stack); process.exitCode = 1;
}).finally(async () => {
  if (win && !win.isDestroyed()) await shot('final').catch(() => {});
  fs.mkdirSync(evidence, { recursive: true }); fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2));
  for (const extra of additionalWindows) if (!extra.isDestroyed()) extra.destroy();
  win?.destroy(); if (server) await new Promise(resolve => server.close(resolve));
  console.log(JSON.stringify({ ok: report.ok, checks: report.checks.length, evidence }));
  app.exit(process.exitCode || 0);
});
