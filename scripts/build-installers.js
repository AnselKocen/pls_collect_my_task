#!/usr/bin/env node
'use strict';

// Build from an explicit application allowlist. Never archive the working tree:
// it contains private journals, local AI configuration and deployment keys.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'output/installers');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const forbidden = /(?:^|\/)(?:\.deploy[^/]*|\.git|\.claude|data|\.server[^/]*|ai-config\.json|claude-config\.json)(?:\/|$)|\.(?:sqlite(?:-wal|-shm|-journal)?|pem|key|pub)$/i;

function files(directory, prefix = '') {
  return fs.readdirSync(directory, {withFileTypes:true}).sort((a,b) => a.name.localeCompare(b.name, 'en')).flatMap(entry => {
    const relative = prefix + entry.name;
    if (entry.isSymbolicLink()) throw new Error('Symlinks cannot ship: ' + relative);
    return entry.isDirectory() ? files(path.join(directory, entry.name), relative + '/') : [relative];
  });
}

function copyFile(source, destination) {
  const stat = fs.lstatSync(source);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Expected a regular file: ' + source);
  fs.mkdirSync(path.dirname(destination), {recursive:true});
  fs.copyFileSync(source, destination);
}

function copyTree(source, destination) {
  for (const relative of files(source)) copyFile(path.join(source, relative), path.join(destination, relative));
}

function prepare({destination = path.join(output, 'staging')} = {}) {
  const parent=path.dirname(destination);
  fs.mkdirSync(parent,{recursive:true});
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json')));
  const runtime = JSON.parse(fs.readFileSync(path.join(root, 'installer/runtime-manifest.json')));
  const stage = fs.mkdtempSync(path.join(parent, '.memo-staging-'));
  const app = path.join(stage, 'app');
  try {
    for (const filename of ['server.js','service-control.js','LICENSE']) copyFile(path.join(root, filename), path.join(app, filename));
    for (const directory of ['agents','storage','tasks']) copyTree(path.join(root, directory), path.join(app, directory));
    copyTree(path.join(root,'installer/licenses'),path.join(app,'licenses'));
    // Production uses the same resource graph as the offline demo. Only the
    // original, unmodified production files enter an installer.
    const demo = JSON.parse(fs.readFileSync(path.join(root, 'docs/demo/manifest.json')));
    for (const {path:relative} of demo.files) {
      if (relative === 'demo-runtime.js') continue;
      if (relative.startsWith('/') || path.posix.normalize(relative) !== relative || relative.startsWith('..')) throw new Error('Invalid public resource path');
      copyFile(path.join(root, 'public', relative), path.join(app, 'public', relative));
      const target=path.join(app,'public',relative);
      if(relative==='index.html') fs.writeFileSync(target,fs.readFileSync(target,'utf8').replace('https://d3js.org/d3.v7.min.js','vendor/d3.v7.min.js').replace('https://cdn.jsdelivr.net/npm/marked/marked.min.js','vendor/marked.min.js'));
      if(relative==='app.js') fs.writeFileSync(target,fs.readFileSync(target,'utf8').replace("new URL('https://47.103.200.189/cat-sanctuary/')","new URL('cat-sanctuary.html', location.href)"));
    }
    const installed = [];
    for (const [relative, entry] of Object.entries(lock.packages)) {
      if (!relative || entry.dev) continue;
      if (!relative.startsWith('node_modules/') || relative.includes('..') || entry.link) throw new Error('Unsupported production dependency: ' + relative);
      if (entry.os && !entry.os.includes('darwin') && !entry.os.includes('win32')) throw new Error('Platform-specific production dependency needs a per-platform build: ' + relative);
      const source = path.join(root, relative);
      const actual = JSON.parse(fs.readFileSync(path.join(source, 'package.json')));
      if (actual.version !== entry.version) throw new Error('Dependency version differs from lockfile: ' + relative + '. Run npm ci.');
      copyTree(source, path.join(app, relative));
      installed.push({path:relative,version:entry.version});
    }
    const productionPackage = {name:pkg.name,version:pkg.version,description:pkg.description,license:pkg.license,type:pkg.type,engines:pkg.engines,dependencies:pkg.dependencies};
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify(productionPackage, null, 2) + '\n');
    fs.writeFileSync(path.join(app, 'dependency-versions.json'), JSON.stringify(installed, null, 2) + '\n');
    const payload = {files:files(app).map(relative => {
      if (forbidden.test(relative)) throw new Error('Private or runtime file in installer payload: ' + relative);
      const data = fs.readFileSync(path.join(app, relative));
      if (data.includes(Buffer.from('-----BEGIN OPENSSH PRIVATE KEY-----')) || data.includes(Buffer.from('-----BEGIN RSA PRIVATE KEY-----'))) throw new Error('Private key in installer payload: ' + relative);
      return {path:relative,sha256:digest(data),bytes:data.length};
    })};
    const manifest = {...runtime,app:{name:'记忆手帐',version:pkg.version},payload};
    fs.writeFileSync(path.join(stage, 'install-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    if (fs.existsSync(destination)) {
      if (!fs.existsSync(path.join(destination, 'install-manifest.json'))) throw new Error('Refusing to replace unrecognized staging directory');
      fs.rmSync(destination, {recursive:true});
    }
    fs.renameSync(stage, destination);
    console.log(`Prepared ${payload.files.length} application files and ${installed.length} production dependencies; no Electron, user data or deployment files.`);
    return {directory:destination,manifest};
  } finally { if (fs.existsSync(stage)) fs.rmSync(stage,{recursive:true,force:true}); }
}

function validate(directory) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'install-manifest.json')));
  const app = path.join(directory, 'app'), actual = files(app);
  if (actual.length !== manifest.payload.files.length) throw new Error('Installer file count mismatch');
  for (const entry of manifest.payload.files) {
    if (forbidden.test(entry.path) || !actual.includes(entry.path)) throw new Error('Unexpected payload file: ' + entry.path);
    const data=fs.readFileSync(path.join(app,entry.path));
    if (data.length!==entry.bytes || digest(data)!==entry.sha256) throw new Error('Installer integrity mismatch: ' + entry.path);
  }
  return manifest;
}

function main() {
  const args=process.argv.slice(2);
  if (args.some(arg=>!['--prepare','--mac','--win','--check'].includes(arg))) throw new Error('Usage: node scripts/build-installers.js [--prepare|--mac|--win|--check]');
  fs.mkdirSync(output,{recursive:true});
  const destination=path.join(output,'staging');
  if(args.includes('--check')) {validate(destination);console.log('Installer staging integrity passed.');return;}
  const {manifest}=prepare({destination});
  if(args.includes('--prepare'))return;
  const mac=args.includes('--mac') || !args.includes('--win');
  const win=args.includes('--win') || !args.includes('--mac');
  if(mac) {
    if(process.platform!=='darwin')throw new Error('Build the macOS installer on macOS.');
    execFileSync('/bin/bash',[path.join(root,'installer/macos/build.sh'),path.join(destination,'app'),path.join(destination,'install-manifest.json'),output],{stdio:'inherit',cwd:root});
  }
  if(win) {
    const makensis=process.env.MEMO_MAKENSIS || (process.platform==='win32' ? 'makensis' : path.join(output,'toolchain/nsis/mac/makensis'));
    const target=path.join(output,`MemoJournal-Windows-${manifest.app.version}-Setup.exe`);
    const icon=path.join(root,'installer/windows/journal.ico');
    const env={...process.env,...(process.platform!=='win32' && !process.env.MEMO_MAKENSIS ? {NSISDIR:path.dirname(path.dirname(makensis))} : {})};
    execFileSync(makensis,[`-DSTAGING_DIR=${destination}`,`-DOUTPUT_FILE=${path.join(destination,'MemoJournal.exe')}`,`-DAPP_VERSION=${manifest.app.version}`,`-DICON_FILE=${icon}`,path.join(root,'installer/windows/launcher.nsi')],{stdio:'inherit',cwd:root,env});
    execFileSync(makensis,[`-DSTAGING_DIR=${destination}`,`-DOUTPUT_FILE=${target}`,`-DAPP_VERSION=${manifest.app.version}`,`-DICON_FILE=${icon}`,path.join(root,'installer/windows/installer.nsi')],{stdio:'inherit',cwd:root,env});
  }
  const version=manifest.app.version;
  const currentArtifacts=new Set([
    `MemoJournal-Windows-${version}-Setup.exe`,
    `MemoJournal-macOS-${version}-Installer.zip`,
    `MemoJournal-macOS-${version}-Installer.dmg`
  ]);
  const artifacts=fs.readdirSync(output).filter(name=>currentArtifacts.has(name));
  const checksums=artifacts.sort().map(name=>digest(fs.readFileSync(path.join(output,name)))+'  '+name).join('\n')+'\n';
  fs.writeFileSync(path.join(output,'SHA256SUMS.txt'),checksums);
}

module.exports={prepare,validate,files};
if(require.main===module)try{main();}catch(error){console.error(error.message);process.exitCode=1;}
