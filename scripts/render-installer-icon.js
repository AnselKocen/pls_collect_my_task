// Render the existing favicon unchanged for native installer icons.
// Run with Electron; the output retains a transparent background.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-icon-render-'));
const output = path.join(root, 'output/installers/cat-icon.png');
app.setPath('userData', path.join(temporary, 'profile'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.disableHardwareAcceleration();
let win;
app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(root, 'public/favicon.svg')).toString('base64');
  win = new BrowserWindow({ show: false, width: 1024, height: 1024, transparent: true,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><style>html,body{margin:0;width:1024px;height:1024px;background:transparent}img{display:block;width:1024px;height:1024px}</style><img src="data:image/svg+xml;base64,' + svg + '">'));
  await win.webContents.executeJavaScript('new Promise(resolve=>{const image=document.querySelector("img");if(image.complete)resolve();else image.onload=resolve;}).then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))');
  const bitmap = await win.webContents.capturePage();
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, bitmap.resize({ width: 1024, height: 1024 }).toPNG());
  console.log(output);
}).catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(() => {
  if (win && !win.isDestroyed()) win.destroy();
  fs.rmSync(temporary, { recursive: true, force: true });
  app.exit(process.exitCode || 0);
});
