#!/usr/bin/env node
'use strict';

// Build-time only. User installations use the native installer and never npm.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
async function main() {
  if(process.platform==='win32') {
    console.log('Install NSIS 3 and set MEMO_MAKENSIS to makensis.exe, or put it on PATH.');
    return;
  }
  if(process.platform!=='darwin')throw new Error('This helper currently supports macOS. Install NSIS manually on other build hosts.');
  const directory=path.join(root,'output/installers/toolchain');
  fs.mkdirSync(directory,{recursive:true});
  const archive=path.join(directory,'nsis.7z');
  const expected='VKMiizYdmNdJOWpRGz4trl4lD++BvYP2irAXpMilheUP0pc93iKlWAoP843Vlraj8YG19CVn0j+dCo/hURz9+Q==';
  const valid=()=>fs.existsSync(archive)&&crypto.createHash('sha512').update(fs.readFileSync(archive)).digest('base64')===expected;
  if(!valid()) {
    const response=await fetch('https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z',{signal:AbortSignal.timeout(120000)});
    if(!response.ok)throw new Error('NSIS download failed: '+response.status);
    const data=Buffer.from(await response.arrayBuffer());
    if(crypto.createHash('sha512').update(data).digest('base64')!==expected)throw new Error('NSIS download checksum mismatch');
    fs.writeFileSync(archive,data);
  }
  const seven=path.join(root,'node_modules/7zip-bin/mac',process.arch==='arm64'?'arm64':'x64','7za');
  if(!fs.existsSync(seven))throw new Error('Run npm ci with development dependencies to install the build-only 7zip tool.');
  execFileSync(seven,['x','-y',archive,'-o'+path.join(directory,'nsis')],{stdio:'inherit'});
  console.log('NSIS build tools ready; archive SHA-512 verified.');
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
