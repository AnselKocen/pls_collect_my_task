#!/usr/bin/env node
'use strict';

// The demo uses production views and controllers. Only the data transport and
// resource origins change; no server, database, CLI or deployment files ship.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'public');
const output = path.join(root, 'docs', 'demo');
const generator = 'memo-journal-offline-demo';
const args = process.argv.slice(2);
if (args.some(arg => arg !== '--check') || args.length > 1) throw new Error('Usage: node scripts/build-demo.js [--check]');
const check = args.includes('--check');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const policy = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

const catalogContext = {window:{}};
vm.runInNewContext(fs.readFileSync(path.join(source, 'assets/cat-sanctuary/themes/catalog.js'), 'utf8'), catalogContext, {timeout:1000});
const images = catalogContext.window.CatSanctuaryThemeCatalog.themes.map(theme => theme.image);
const resources = new Set([
  ...fs.readdirSync(source).filter(file => /\.(?:js|css)$/.test(file)),
  'index.html', 'cat-sanctuary.html', 'favicon.ico', 'favicon.svg',
  'assets/cat.svg', 'assets/flower.svg', 'assets/leaf.svg', 'assets/window-bg.svg',
  'assets/cat-sanctuary/layout.js', 'assets/cat-sanctuary/themes/catalog.js',
  'assets/cat-sanctuary/themes/outlines.js', ...images,
  'vendor/d3.v7.min.js', 'vendor/marked.min.js', 'vendor/LICENSE-d3', 'vendor/LICENSE-marked'
]);
if (!resources.has('demo-runtime.js')) throw new Error('Missing public/demo-runtime.js');
const files = new Map();
const manifest = {generator, version:1, files:[]};
for (const relative of [...resources].sort()) {
  if (!relative || path.posix.normalize(relative) !== relative || relative.startsWith('/') || relative.startsWith('..')
    || /(?:^|\/)\.|\.(?:key|pem|pub|sqlite|db)$/.test(relative)) throw new Error('Invalid public asset: ' + relative);
  const from = path.join(source, relative), stat = fs.lstatSync(from);
  if (!stat.isFile() || stat.isSymbolicLink() || !fs.realpathSync(from).startsWith(source + path.sep)) throw new Error('Public assets must be regular files: ' + relative);
  const original = fs.readFileSync(from);
  let data = original;
  if (/\.(?:js|css|html)$/.test(relative) && /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(data.toString())) throw new Error('Private key in public asset');
  if (relative === 'index.html' || relative === 'cat-sanctuary.html') {
    let html = data.toString();
    html = html.replace(/<title>([^<]+)<\/title>/i, (_match, title) => `<title>${title} · Demo</title>`);
    const charset = /<meta\s+charset=["']utf-8["']\s*\/?>/i;
    if (!charset.test(html)) throw new Error('Missing early charset declaration in ' + relative);
    html = html.replace(charset, match => match + '\n  <meta http-equiv="Content-Security-Policy" content="' + policy + '">\n  <script src="demo-runtime.js"></script>');
    html = html.replace('https://d3js.org/d3.v7.min.js', 'vendor/d3.v7.min.js')
      .replace('https://cdn.jsdelivr.net/npm/marked/marked.min.js', 'vendor/marked.min.js');
    if (relative === 'index.html') html = html.replace('accept=".sqlite,.db"', 'accept=".sqlite,.db,.json"');
    if ((html.match(/<script src="demo-runtime\.js"><\/script>/g) || []).length !== 1 || !html.includes('connect-src \'none\'')) throw new Error('Demo isolation was not injected into ' + relative);
    data = Buffer.from(html);
  } else if (relative === 'app.js') {
    const text = data.toString();
    const remoteRoom = "new URL('https://47.103.200.189/cat-sanctuary/')";
    if (!text.includes(remoteRoom)) throw new Error('Cat room resource origin changed; update the demo builder.');
    data = Buffer.from(text.replace(remoteRoom, "new URL('cat-sanctuary.html', location.href)"));
  } else if (relative === 'theme-sync.js') {
    data = Buffer.from(data.toString().replace('memo:theme-selection:v1', 'memo:demo:theme-selection:v1').replace("BroadcastChannel('memo-theme')", "BroadcastChannel('memo-demo-theme')"));
  } else if (relative === 'onboarding.js') {
    data = Buffer.from(data.toString().replace('memo:agent-readiness:dismissed', 'memo:demo:agent-readiness:dismissed'));
  }
  files.set(relative, data);
  manifest.files.push({path:relative, sourceSha256:digest(original), sha256:digest(data), bytes:data.length});
}
// Catch new production resources that have not yet been included in the demo.
for (const page of ['index.html', 'cat-sanctuary.html']) {
  for (const match of files.get(page).toString().matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) {
    const reference = match[1];
    if (/^(?:#|\/api\/|[a-z][a-z\d+.-]*:|\/\/)/i.test(reference)) continue;
    const relative = decodeURIComponent(reference.split(/[?#]/)[0]);
    if (!files.has(relative)) throw new Error('Missing demo resource referenced by ' + page + ': ' + relative);
  }
}
files.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));

function list(directory, prefix = '') {
  return fs.readdirSync(directory, {withFileTypes:true}).flatMap(entry => {
    const relative = prefix + entry.name;
    if (entry.isSymbolicLink()) throw new Error('Unexpected symlink in generated demo');
    return entry.isDirectory() ? list(path.join(directory, entry.name), relative + '/') : [relative];
  });
}
if (fs.existsSync(output) && fs.lstatSync(output).isSymbolicLink()) throw new Error('Demo output must not be a symlink');
if (check) {
  const actual = fs.existsSync(output) ? list(output) : [];
  const stale = [...files].filter(([name, data]) => !actual.includes(name) || !fs.readFileSync(path.join(output, name)).equals(data)).map(([name]) => name);
  const extra = actual.filter(name => !files.has(name));
  if (stale.length || extra.length) throw new Error('Demo is stale. Run npm run build:demo. Changed: ' + [...stale,...extra].join(', '));
  console.log('Demo matches the current production UI and offline runtime (' + resources.size + ' assets).');
} else {
  if (fs.existsSync(output) && fs.readdirSync(output).length) {
    const previous = JSON.parse(fs.readFileSync(path.join(output, 'manifest.json'), 'utf8'));
    if (previous.generator !== generator) throw new Error('Refusing to replace an unrecognized demo directory');
  }
  const staging = fs.mkdtempSync(path.join(root, 'docs', '.demo-build-'));
  try {
    for (const [relative, data] of files) {
      const destination = path.join(staging, relative);
      fs.mkdirSync(path.dirname(destination), {recursive:true});
      fs.writeFileSync(destination, data);
    }
    fs.rmSync(output, {recursive:true, force:true});
    fs.renameSync(staging, output);
  } finally { fs.rmSync(staging, {recursive:true, force:true}); }
  console.log('Built docs/demo/: ' + resources.size + ' public assets, local API simulation, no server or AI.');
}
