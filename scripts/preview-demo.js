#!/usr/bin/env node
'use strict';

// A static-only preview. Do not import server.js or any AI/CLI modules here.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..', 'docs');
const port = Number(process.env.MEMO_DEMO_PORT || 4187);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('MEMO_DEMO_PORT must be a port number from 0 to 65535.');
if (!fs.existsSync(path.join(root, 'demo/index.html'))) throw new Error('Run npm run build:demo first.');
const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};
const server = http.createServer((request, response) => {
  try {
    if (!['GET','HEAD'].includes(request.method)) {response.writeHead(405).end();return;}
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (pathname.split('/').some(part => part.startsWith('.') || part === 'api') || pathname.includes('\\')) {response.writeHead(404).end();return;}
    let file = path.resolve(root, '.' + pathname);
    if (!file.startsWith(root + path.sep) && file !== root) {response.writeHead(404).end();return;}
    if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    const real = fs.realpathSync(file);
    if (!real.startsWith(root + path.sep)) {response.writeHead(404).end();return;}
    response.writeHead(200, {'Content-Type':types[path.extname(file)] || 'application/octet-stream','Cache-Control':'no-store'});
    if (request.method === 'HEAD') response.end();else fs.createReadStream(file).pipe(response);
  } catch { response.writeHead(404).end('Not found'); }
});
server.on('error', error => {
  if (error.code === 'EADDRINUSE' && !process.env.MEMO_DEMO_PORT) { server.listen(0, '127.0.0.1');return; }
  console.error('Demo preview failed: ' + error.message);process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => console.log('Memo mock preview: http://127.0.0.1:' + server.address().port + '/'));
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
