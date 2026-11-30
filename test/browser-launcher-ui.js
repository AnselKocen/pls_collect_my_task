// Installed browser-edition smoke test. Runs the actual staged server with
// temporary records and explicitly missing AI CLIs; external requests are blocked.
// Run: env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron test/browser-launcher-ui.js
// MEMO_INSTALLER_STAGE and MEMO_INSTALLER_UI_EVIDENCE override the default paths.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const root = path.resolve(__dirname, '..');
const stage = path.resolve(process.env.MEMO_INSTALLER_STAGE || path.join(root, 'output/installers/staging'));
const evidence = path.resolve(process.env.MEMO_INSTALLER_UI_EVIDENCE || path.join(root, 'output/installers/ui-evidence'));
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-installed-browser-ui-'));
const run = promisify(execFile);
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const report = { checks: [], pageErrors: [], externalRequests: [], modelRequests: [], missingResources: [] };
const basicChecks = [];
let detectionDelay = 1200;
let win, environment, backendStarted = false;
app.setPath('userData', path.join(temporary, 'browser-profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

const read = expression => win.webContents.executeJavaScript(expression);
async function until(expression, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await read(expression)) return;
    await pause(30);
  }
  throw new Error('Installed browser UI timed out: ' + expression);
}
function passed(name) { report.checks.push(name); console.log('PASS ' + name); }
async function screenshot(name) {
  await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  fs.writeFileSync(path.join(evidence, name + '.png'), (await win.webContents.capturePage()).toPNG());
}
async function controller(action) {
  return run(process.env.MEMO_TEST_NODE || process.execPath,
    [path.join(stage, 'app/service-control.js'), action],
    { env: environment, cwd: path.join(stage, 'app'), timeout: 18000, maxBuffer: 1024 * 1024 });
}

async function check() {
  fs.mkdirSync(evidence, { recursive: true });
  assert.ok(fs.existsSync(path.join(stage, 'app/public/index.html')), 'Prepare the installer payload first.');
  assert.equal(fs.existsSync(path.join(stage, 'app/public/demo-runtime.js')), false, 'This test must use the real local app.');
  const manifest = JSON.parse(fs.readFileSync(path.join(stage, 'install-manifest.json'), 'utf8'));
  report.version = manifest.app.version;
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  environment = {
    ...process.env, ELECTRON_RUN_AS_NODE: '1', MEMO_BROWSER_LAUNCHER: '1', MEMO_NO_OPEN: '1',
    MEMO_CONTROL_TIMEOUT_MS: '10000', PORT: String(port),
    MEMO_DATA_DIR: path.join(temporary, '用户资料 with spaces/data'),
    MEMO_CONFIG_DIR: path.join(temporary, '用户资料 with spaces/config'),
    MEMO_CONTROL_DIR: path.join(temporary, '用户资料 with spaces/control'),
    CLAUDE_CLI: path.join(temporary, 'intentionally-missing-claude'),
    CODEX_CLI: path.join(temporary, 'intentionally-missing-codex'),
    CODEBUDDY_CLI: path.join(temporary, 'intentionally-missing-codebuddy')
  };
  await controller('start'); backendStarted = true;
  const readiness = await (await fetch(origin + '/api/ai/readiness')).json();
  assert.equal(readiness.backgroundDetection, false);
  assert.equal((await (await fetch(origin + '/api/ai/status')).json()).configured, false);

  win = new BrowserWindow({ show: false, width: 1280, height: 920,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.webContents.on('console-message', (_event, level, message) => {
    if (Number(level) >= 3) report.pageErrors.push(message);
  });
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, callback) => {
    const url = new URL(details.url);
    const external = url.origin !== origin;
    if (external) report.externalRequests.push(details.url);
    if (/^\/api\/(?:cc\/ask|habit\/wish|habit\/pools\/generate|ai\/readiness\/test)$/.test(url.pathname)) report.modelRequests.push(url.pathname);
    if (url.pathname === '/api/ai/readiness/refresh') {
      basicChecks.push(details.url);
      if(detectionDelay) {setTimeout(()=>callback({cancel:external}),detectionDelay);return;}
    }
    callback({ cancel: external });
  });
  win.webContents.session.webRequest.onCompleted({ urls: [origin + '/*'] }, details => {
    if (details.statusCode >= 400) report.missingResources.push({ url: details.url, status: details.statusCode });
  });
  const macLaunch='de44b29a-5eb8-4dc0-a551-6b0ff4b6bce0';
  await win.loadURL(origin+'/?launch='+macLaunch);
  await until(`typeof agentStatusKnown!=='undefined' && agentStatusKnown && typeof window.MemoOnboarding?.open==='function' && !document.getElementById('agentReadinessModal').classList.contains('hidden')`);
  assert.equal(await read(`document.body.classList.contains('onboarding-open')`),true);
  await read(`document.getElementById('agentReadinessClose').click()`);
  assert.deepEqual(await read(`({readiness:document.getElementById('agentReadinessModal').classList.contains('hidden'),guide:document.getElementById('guideModal').classList.contains('hidden'),locked:document.body.classList.contains('onboarding-open')})`),
    { readiness: true, guide: true, locked: false });
  assert.equal(await read(`typeof window.__MEMO_DEMO__`), 'undefined');
  assert.equal(await read(`['demoNotice','demoFooterLabel','demoReadinessNotice'].every(id=>document.getElementById(id).getClientRects().length===0)`),true,'Installed production app must hide demo-only notices.');
  assert.equal(await read(`(()=>{const bounds=document.getElementById('btnHelp').getBoundingClientRect();return Math.abs(bounds.width-19.44)<.1 && Math.abs(bounds.height-19.44)<.1;})()`),true,'Installed production help circle is reduced to 81% of its original size.');
  assert.equal(await read(`typeof d3!=='undefined' && typeof marked!=='undefined'`), true, 'Bundled libraries load without a CDN.');
  passed('A fresh Mac launch immediately shows detection, and × works while detection is still loading');

  const content = '没有 AI 也能开始：这是一条安装版界面验收的虚构记录。';
  await read(`(()=>{const input=document.getElementById('memoInput');input.focus();input.value=${JSON.stringify(content)};input.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('sendBtn').click();})()`);
  await until(`memos.some(memo=>memo.content===${JSON.stringify(content)}) && document.getElementById('memoInput').value===''`);
  assert.ok((await (await fetch(origin + '/api/memos')).json()).some(memo => memo.content === content), 'The UI must persist the record through the real API.');
  await until(`[...document.querySelectorAll('[data-app-version]')].every(e=>e.textContent===${JSON.stringify('v' + manifest.app.version)})`);
  assert.equal(await read(`document.getElementById('agentReadinessModal').classList.contains('hidden')`),true,'A slow detection response must not reopen a dismissed popup.');
  await screenshot('browser-edition-record-without-ai');
  passed('A user can save and see a real local record without installing or testing AI');

  await read(`document.getElementById('btnHelp').click()`);
  await until(`!document.getElementById('agentReadinessModal').classList.contains('hidden') && document.querySelectorAll('#readinessAgents [data-state="missing"]').length===3`);
  assert.equal(await read(`document.querySelectorAll('#readinessAgents [data-test-agent]').length`), 0);
  await screenshot('browser-edition-optional-ai-detection');
  await read(`document.getElementById('agentReadinessOk').click()`);
  await until(`document.getElementById('agentReadinessModal').classList.contains('hidden') && !document.body.classList.contains('onboarding-open')`);
  assert.equal(await read(`memos.some(memo=>memo.content===${JSON.stringify(content)})`), true);
  passed('The question-mark entry opens optional AI detection and returns to the saved record');

  const loaded = once(win.webContents, 'did-finish-load'); win.reload(); await loaded;
  await until(`agentStatusKnown && memos.some(memo=>memo.content===${JSON.stringify(content)}) && [...document.querySelectorAll('[data-app-version]')].every(e=>e.textContent===${JSON.stringify('v' + manifest.app.version)})`);
  assert.equal(await read(`document.getElementById('agentReadinessModal').classList.contains('hidden')`), true);
  assert.equal(basicChecks.length,1,'Refreshing the same launch must not trigger another automatic CLI check.');
  passed('Reload retains records and does not repeat the detection popup for the same launch');

  detectionDelay=0;
  const windowsLaunch='8c35bfb331d941d0a7c65c6a5270d5ee';
  const previousPid=(await (await fetch(origin+'/api/health')).json()).pid;
  await win.loadURL(origin+'/?launch='+windowsLaunch);
  await until(`!document.getElementById('agentReadinessModal').classList.contains('hidden') && document.querySelectorAll('#readinessAgents [data-state="missing"]').length===3`);
  assert.equal((await (await fetch(origin+'/api/health')).json()).pid,previousPid,'A new explicit launch can reuse the same running backend.');
  assert.equal(basicChecks.length,2,'The Windows launch token triggers one fresh basic check.');
  await read(`document.getElementById('agentReadinessClose').click()`);
  await until(`document.getElementById('agentReadinessModal').classList.contains('hidden')`);
  const reloaded=once(win.webContents,'did-finish-load');win.reload();await reloaded;
  await until(`agentStatusKnown && [...document.querySelectorAll('[data-app-version]')].every(e=>e.textContent===${JSON.stringify('v' + manifest.app.version)})`);
  assert.equal(await read(`document.getElementById('agentReadinessModal').classList.contains('hidden')`),true);
  assert.equal(basicChecks.length,2);
  passed('A fresh Windows launch token shows the same dismissible popup; its reload stays quiet');
  assert.deepEqual(report.externalRequests, [], 'Installed UI should request no external resources.');
  assert.deepEqual(report.modelRequests, [], 'Detection and basic recording must not send any model requests.');
  assert.deepEqual(report.missingResources, [], 'All packaged UI resources must be available.');
  assert.deepEqual(report.pageErrors, [], 'Packaged page should render without browser errors.');
  passed('Vendored UI resources load without external requests or model calls');
}

app.whenReady().then(check).catch(error => {
  report.error = error.stack || String(error);
  process.exitCode = 1;
  console.error(report.error);
}).finally(async () => {
  if (win && !win.isDestroyed()) win.destroy();
  if (backendStarted) {
    try { await controller('stop'); }
    catch (error) { report.cleanupError = error.message; process.exitCode = 1; }
  }
  fs.mkdirSync(evidence, { recursive: true });
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  if (!report.cleanupError) fs.rmSync(temporary, { recursive: true, force: true });
  console.log('Installed browser UI evidence: ' + evidence);
  app.exit(process.exitCode || 0);
});
