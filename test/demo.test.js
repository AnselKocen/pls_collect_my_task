'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const AdmZip = require('adm-zip');

// Exercise the browser adapter without an application server or a real DOM.
// A real fetch call is always a test failure, including unknown API routes.
const storagePeers = new WeakMap();
function runtime(t, values = new Map(), options = {}) {
  const network = [], timers = new Set(), blobs = new Map();
  const events = new EventTarget();
  let alive = true;
  const peers = storagePeers.get(values) || new Set();
  storagePeers.set(values, peers);
  const peer = {
    deliver(key, oldValue, newValue) {
      later(() => {
        if (!alive) return;
        const event = new Event('storage');
        Object.assign(event, { key, oldValue, newValue });
        events.dispatchEvent(event);
      });
    }
  };
  peers.add(peer);
  const document = new EventTarget();
  document.readyState = 'loading';
  document.documentElement = { dataset: {}, style: { setProperty() {} } };
  document.body = { append() {}, appendChild() {} };
  document.querySelector = () => null;
  document.querySelectorAll = () => [];
  document.getElementById = () => null;
  document.createElement = () => ({
    dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {}, append() {}, appendChild() {}, remove() {}, click() {},
    addEventListener() {}, querySelector() { return null; }
  });
  class BrowserURL extends URL {}
  BrowserURL.createObjectURL = blob => { const url = 'blob:demo-' + blobs.size; blobs.set(url, blob); return url; };
  BrowserURL.revokeObjectURL = url => { blobs.delete(url); };
  const localStorage = {
    getItem: key => values.has(String(key)) ? values.get(String(key)) : null,
    setItem(key, value) {
      key = String(key); value = String(value);
      const old = values.get(key) ?? null;
      values.set(key, value);
      if (old !== value) for (const other of peers) if (other !== peer) other.deliver(key, old, value);
    },
    removeItem(key) {
      key = String(key); const old = values.get(key) ?? null;
      values.delete(key);
      if (old !== null) for (const other of peers) if (other !== peer) other.deliver(key, old, null);
    },
    clear() { for (const key of [...values.keys()]) this.removeItem(key); },
    key: index => [...values.keys()][index] ?? null,
    get length() { return values.size; }
  };
  const later = (callback, ms = 0, ...args) => {
    const duration = Number(ms) || 0;
    const id = setTimeout(() => { timers.delete(id); callback(...args); }, options.realTime ? duration : Math.min(duration, 10));
    timers.add(id); return id;
  };
  const cancel = id => { clearTimeout(id); timers.delete(id); };
  const location = new BrowserURL(options.url || 'https://example.test/project/demo/?demoDelay=180');
  location.reload = () => {};
  const sandbox = {
    document, location, localStorage, sessionStorage: localStorage,
    URL: BrowserURL, URLSearchParams, Request, Response, Headers, Blob, File,
    FormData, ReadableStream, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer,
    crypto: webcrypto, Event, MessageEvent, CustomEvent, EventTarget, DOMException, AbortController, AbortSignal,
    console, structuredClone, performance,
    setTimeout: later, clearTimeout: cancel,
    setInterval(callback, ms) {
      if (!options.realTime) return 0;
      const id = setInterval(callback, ms); timers.add(id); return id;
    },
    clearInterval: cancel,
    requestAnimationFrame: callback => later(callback), cancelAnimationFrame: cancel,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    fetch: async (...args) => { network.push(args); throw new Error('Real network is forbidden in the demo test'); }
  };
  sandbox.window = sandbox; sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../public/demo-runtime.js'), 'utf8'), sandbox, { filename: 'demo-runtime.js' });
  function close() {
    if (!alive) return;
    events.dispatchEvent(new Event('pagehide'));
    alive = false; peers.delete(peer);
    for (const id of timers) clearTimeout(id);
    timers.clear();
  }
  t.after(close);
  return { window: sandbox, storage: values, network, blobs, close };
}

async function request(app, url, method = 'GET', body) {
  return app.window.fetch(url, { method, ...(body === undefined ? {} : {
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }) });
}
async function json(app, url, method = 'GET', body) {
  const response = await request(app, url, method, body);
  assert.equal(response.ok, true, method + ' ' + url + ' failed: ' + await response.clone().text());
  return response.json();
}
async function until(predicate, timeout = 500) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  throw new Error('Timed out waiting for a simulated task state');
}

test('demo API interception never falls through to a real fetch, including unknown paths and Request objects', async t => {
  const app = runtime(t);
  for (const url of [
    '/api',
    '/api/does-not-exist',
    new app.window.URL('https://example.test/api/does-not-exist'),
    new Request('https://example.test/api/does-not-exist'),
    'https://foreign.invalid/api/does-not-exist'
  ]) {
    const response = await app.window.fetch(url);
    assert.equal(response.ok, false, 'an unknown API route must be handled locally as an error');
  }
  assert.equal((await json(app, '/api/ai/status')).configured, true);
  assert.deepEqual(app.network, []);
});

test('demo notes and tags can be changed and survive reload without touching unrelated browser data', async t => {
  const values = new Map([['production-example', 'do not change']]);
  const app = runtime(t, values);
  await json(app, '/api/tags', 'POST', { tag: '审查专用', emoji: '🌿' });
  const note = await json(app, '/api/memos', 'POST', { content: '<script>plain text</script> 测试便签', tags: ['审查专用'] });
  assert.ok(note.id);
  assert.ok((await json(app, '/api/memos?keyword=' + encodeURIComponent('审查专用'))).some(item => item.id === note.id), 'the production search also finds note tags');
  await json(app, '/api/memos/' + note.id, 'PUT', { content: '修改后的独立演示记录', tags: ['审查专用'], pinned: true });
  await json(app, '/api/tags/' + encodeURIComponent('审查专用'), 'PUT', { newTag: '审查重命名' });
  const reloaded = runtime(t, values);
  const saved = (await json(reloaded, '/api/memos')).find(item => item.id === note.id);
  assert.equal(saved.content, '修改后的独立演示记录');
  assert.equal(saved.pinned, true);
  assert.deepEqual(saved.tags, ['审查重命名']);
  await json(reloaded, '/api/memos/' + note.id, 'DELETE');
  await json(reloaded, '/api/tags/' + encodeURIComponent('审查重命名'), 'DELETE');
  assert.equal((await json(reloaded, '/api/memos')).some(item => item.id === note.id), false);
  assert.equal(values.get('production-example'), 'do not change');
  assert.deepEqual(app.network, []);
  assert.deepEqual(reloaded.network, []);
});

test('a simulated AI task publishes its lifecycle, rejects concurrent AI and returns the same fixed answer', async t => {
  const app = runtime(t), updates = [];
  const source = new app.window.EventSource('/api/ai/events');
  source.addEventListener('task', event => updates.push(JSON.parse(event.data)));
  t.after(() => source.close());
  const pending = request(app, '/api/cc/ask', 'POST', { action: 'daily-digest' });
  const running = await until(async () => {
    const snapshot = await json(app, '/api/ai/task');
    return snapshot.task?.status === 'running' && snapshot;
  });
  assert.equal(running.task.target.type, 'daily-digest');
  assert.equal((await json(app, '/api/ai/status')).busy, true);
  assert.equal((await request(app, '/api/cc/ask', 'POST', { action: 'weekly-digest' })).status, 409);
  assert.equal((await request(app, '/api/settings', 'PUT', { agent: 'codex' })).status, 409);
  const response = await pending;
  assert.equal(response.ok, true);
  const first = await response.json();
  assert.ok(first.digest.summary.length > 10);
  const finished = await json(app, '/api/ai/task');
  assert.equal(finished.task.id, running.task.id);
  assert.equal(finished.task.status, 'completed');
  assert.equal(finished.task.target.generatedAt, first.digest.generatedAt);
  assert.ok(finished.revision > running.revision);
  assert.equal((await json(app, '/api/ai/status')).busy, false);
  assert.ok(updates.some(update => update.task?.status === 'running'));
  assert.ok(updates.some(update => update.task?.status === 'completed'));
  await json(app, '/api/memos', 'POST', { content: '新的输入不应该改变固定 AI 演示文案', tags: [] });
  const second = await json(app, '/api/cc/ask', 'POST', { action: 'daily-digest' });
  assert.equal(second.digest.summary, first.digest.summary);
  assert.deepEqual(app.network, []);
});

test('plan dialogue streams progressive question text and finishes with usable fixed choices', async t => {
  const app = runtime(t);
  const response = await request(app, '/api/habit/wish', 'POST', { stage: 'purpose', wish: '每天画画' });
  assert.equal(response.ok, true);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const frames = (await response.text()).split('\n\n').filter(frame => frame.includes('data: '));
  const events = frames.map(frame => ({
    type: /^event: (.+)$/m.exec(frame)?.[1],
    data: JSON.parse(frame.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n'))
  }));
  const questions = events.filter(event => event.type === 'question').map(event => event.data.text);
  assert.ok(new Set(questions).size >= 3, 'show progressive fixed question text while simulating thought');
  const result = events.find(event => event.type === 'result')?.data;
  assert.ok(result.question.length > 5);
  assert.equal(result.options.length, 3);
  assert.equal(questions.at(-1), result.question);
  assert.equal((await json(app, '/api/ai/task')).task.status, 'completed');
  assert.deepEqual(app.network, []);
});

test('export is a readable local ZIP and demo backups restore only the isolated demo store', async t => {
  const values = new Map([['production-example', 'leave this browser data alone']]);
  const app = runtime(t, values);
  const before = await json(app, '/api/memos');
  const exported = await request(app, '/api/storage/export');
  assert.match(exported.headers.get('content-type'), /application\/zip/);
  const archive = new AdmZip(Buffer.from(await exported.arrayBuffer()));
  const files = archive.getEntries().map(entry => entry.entryName);
  for (const name of ['memos.json', 'settings.json', 'ai_suggestions.json', 'habit_pools.json', 'habit_log.json', 'scheduled_tasks.json']) {
    assert.ok(files.includes(name), 'export must include ' + name);
    assert.doesNotThrow(() => JSON.parse(archive.readAsText(name)), 'exported JSON must decode and pass ZIP CRC validation');
  }
  const byId = memos => [...memos].sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(byId(JSON.parse(archive.readAsText('memos.json')).memos), byId(before));
  assert.ok(files.every(name => !name.startsWith('/') && !name.split('/').includes('..') && !/deploy|private|\.sqlite$|\.db$/i.test(name)));

  const backup = await json(app, '/api/storage/backup', 'POST');
  const downloaded = await json(app, '/api/storage/backups/' + encodeURIComponent(backup.name));
  await json(app, '/api/memos', 'POST', { content: '备份后添加，恢复后应消失', tags: [] });
  assert.equal((await json(app, '/api/memos')).length, before.length + 1);
  const form = new FormData();
  form.append('backup', new File([JSON.stringify(downloaded)], 'demo-backup.json', { type: 'application/json' }));
  const restored = await app.window.fetch('/api/storage/restore', { method: 'POST', body: form });
  assert.equal(restored.ok, true);
  assert.deepEqual(await json(app, '/api/memos'), before);
  assert.equal((await json(app, '/api/ai/task')).task, null);

  const foreign = new FormData();
  foreign.append('backup', new File(['SQLite format 3\0production data'], 'production.sqlite'));
  const rejected = await app.window.fetch('/api/storage/restore', { method: 'POST', body: foreign });
  assert.equal(rejected.ok, false, 'the demo must reject real application databases');
  assert.deepEqual(await json(app, '/api/memos'), before);
  assert.equal(values.get('production-example'), 'leave this browser data alone');
  assert.deepEqual(app.network, []);
});

class RecordedStore extends Map {
  constructor() { super(); this.writes = []; }
  set(key, value) { this.writes.push({ key, value }); return super.set(key, value); }
  completions(key, id) {
    return this.writes.filter(write => write.key === key).map(write => JSON.parse(write.value))
      .filter(state => state.task?.id === id && state.task.status === 'completed');
  }
}

test('another journal observes the active owner through real storage events and does not save the same job twice', async t => {
  const store = new RecordedStore();
  const options = { realTime: true, url: 'https://example.test/project/demo/?demoDelay=20' };
  const owner = runtime(t, store, options);
  const baseline = (await json(owner, '/api/cc/suggestions')).weeklyDigests.length;
  const result = request(owner, '/api/cc/ask', 'POST', { action: 'weekly-digest' });
  const running = await until(async () => {
    const task = (await json(owner, '/api/ai/task')).task;
    return task?.status === 'running' && task;
  });
  const observer = runtime(t, store, options), observed = [];
  const source = new observer.window.EventSource('/api/ai/events');
  source.addEventListener('task', event => observed.push(JSON.parse(event.data).task));
  t.after(() => source.close());
  assert.equal((await json(observer, '/api/ai/task')).task.id, running.id);
  assert.equal((await request(observer, '/api/cc/ask', 'POST', { action: 'weekly-digest' })).status, 409);
  assert.equal((await result).ok, true);
  await until(() => observed.some(task => task?.id === running.id && task.status === 'completed'));
  await new Promise(resolve => setTimeout(resolve, 30));
  for (const page of [owner, observer]) {
    const history = (await json(page, '/api/cc/suggestions')).weeklyDigests;
    assert.equal(history.length, baseline + 1);
    assert.equal((await json(page, '/api/ai/task')).task.status, 'completed');
    assert.deepEqual(page.network, []);
  }
  assert.equal(store.completions(owner.window.__MEMO_DEMO__.storageKey, running.id).length, 1, 'only the owner may persist the final result');
});

test('closing the owner lets one journal resume the job while a cat room only observes it', async t => {
  const store = new RecordedStore();
  const options = { realTime: true, url: 'https://example.test/project/demo/?demoDelay=20' };
  const first = runtime(t, store, options);
  const baseline = (await json(first, '/api/cc/suggestions')).weeklyDigests.length;
  void request(first, '/api/cc/ask', 'POST', { action: 'weekly-digest' }).catch(() => {});
  const running = await until(async () => {
    const task = (await json(first, '/api/ai/task')).task;
    return task?.status === 'running' && task;
  });
  const room = runtime(t, store, { ...options, url: 'https://example.test/project/demo/cat-sanctuary.html?demoDelay=20' });
  first.close();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal((await json(room, '/api/ai/task')).task.status, 'running');
  assert.equal((await json(room, '/api/cc/suggestions')).weeklyDigests.length, baseline, 'opening the room must not execute an abandoned journal task');

  const resumed = runtime(t, store, options);
  const competitor = runtime(t, store, options);
  await until(async () => (await json(room, '/api/ai/task')).task.status === 'completed');
  await new Promise(resolve => setTimeout(resolve, 30));
  const finished = (await json(resumed, '/api/ai/task')).task;
  assert.equal(finished.id, running.id, 'resuming keeps the original task identity');
  for (const page of [room, resumed, competitor]) {
    const history = (await json(page, '/api/cc/suggestions')).weeklyDigests;
    assert.equal(history.length, baseline + 1);
    assert.equal(history[0].generatedAt, finished.target.generatedAt);
    assert.deepEqual(page.network, []);
  }
  assert.equal(store.completions(resumed.window.__MEMO_DEMO__.storageKey, running.id).length, 1, 'competing resumptions must not persist duplicate results');
});

const stateOf = app => JSON.parse(JSON.stringify(app.window.__MEMO_DEMO__.snapshot()));
function assertGraphScope(graph, notes) {
  const expected = [...notes.map(note => note.id)].sort();
  assert.equal(graph.coverage.processedCount, expected.length);
  assert.equal(graph.coverage.matchedCount, expected.length);
  const refs = [...new Set([...graph.nodes, ...(graph.clusters || [])].flatMap(node => node.memoIds || []))].sort();
  assert.deepEqual(refs, expected, 'graph sources must cover precisely the selected existing notes');
  const nodeIds = new Set(graph.nodes.map(node => node.id));
  for (const edge of graph.edges) {
    assert.ok(nodeIds.has(edge.source));
    assert.ok(nodeIds.has(edge.target));
  }
}
const graphDisplay = graph => ({
  nodes: graph.nodes.map(node => node.label),
  clusters: (graph.clusters || []).map(cluster => cluster.title),
  relations: graph.edges.map(edge => edge.relation), insights: graph.insights, summaries: graph.summaries
});

test('a fresh demo opens with twelve themed notes, populated results and three distinct thirty-card pools', async t => {
  const app = runtime(t), state = stateOf(app);
  assert.equal(state.memos.length, 12);
  assert.equal(new Set(state.memos.map(note => note.id)).size, 12);
  const now = Date.now();
  assert.ok(state.memos.every(note => Number.isFinite(Date.parse(note.createdAt)) && Date.parse(note.createdAt) <= now), 'sample records must not be dated in the future');
  for (let id = 1; id <= 12; id++) assert.ok(state.memos.some(note => note.id === 'demo-memo-' + id));
  for (const tag of ['运动', '健康', '减肥', '学习']) assert.ok(state.settings.tags.includes(tag));
  assert.equal(state.memos.filter(note => note.tags.some(tag => ['运动', '健康', '减肥'].includes(tag))).length, 3);
  assert.equal(state.memos.filter(note => note.tags.includes('学习')).length, 3);
  assert.ok(state.suggestions.dailyDigest?.summary.length > 10);
  assert.ok(state.suggestions.weeklyDigests.length > 0);
  assert.ok(state.suggestions.tagSuggestionHistory.some(entry => entry.suggestions.length > 0));
  const graph = state.suggestions.graphHistory.find(entry => entry.id === 'demo-graph-preview-v2');
  assert.ok(graph);
  assertGraphScope(graph, state.memos);
  assert.equal(state.pools.length, 3);
  for (const pool of state.pools) {
    assert.equal(pool.habits.length, 30);
    assert.equal(new Set(pool.habits).size, 30);
  }
  const health = state.pools.find(pool => pool.id === 'demo-pool-health');
  const study = state.pools.find(pool => pool.id === 'demo-pool-study');
  assert.ok(health && study);
  assert.notDeepEqual(health.habits, study.habits);
  assert.deepEqual(app.network, []);
});

test('fixed graphs follow health and study filters, retain truthful coverage and drop deleted references', async t => {
  const app = runtime(t);
  const original = (await json(app, '/api/cc/suggestions')).graphHistory.find(graph => graph.id === 'demo-graph-preview-v2');
  const generated = (await json(app, '/api/cc/ask', 'POST', { action: 'graph' })).graph;
  assertGraphScope(generated, await json(app, '/api/memos'));
  assert.notDeepEqual(graphDisplay(generated), graphDisplay(original), 'generating again should show the alternate fixed graph, beyond a different id or timestamp');
  for (const tag of ['运动', '健康', '减肥', '学习']) {
    const notes = await json(app, '/api/memos?tags=' + encodeURIComponent(JSON.stringify([tag])));
    assert.ok(notes.length > 0);
    const graph = (await json(app, '/api/cc/ask', 'POST', { action: 'graph', params: { tags: [tag] } })).graph;
    assertGraphScope(graph, notes);
    assert.match(JSON.stringify(graphDisplay(graph)), tag === '学习' ? /学习|复习|专注/ : /运动|健康|减肥|饮食/);
  }
  const studyNotes = await json(app, '/api/memos?tags=' + encodeURIComponent(JSON.stringify(['学习'])));
  const deletedId = studyNotes[0].id;
  await json(app, '/api/memos/' + deletedId, 'DELETE');
  const added = await json(app, '/api/memos', 'POST', { content: '用户自己的学习记录，也要计入演示来源', tags: ['学习'] });
  const current = await json(app, '/api/memos?tags=' + encodeURIComponent(JSON.stringify(['学习'])));
  const graph = (await json(app, '/api/cc/ask', 'POST', { action: 'graph', params: { tags: ['学习'] } })).graph;
  assertGraphScope(graph, current);
  assert.ok(current.some(note => note.id === added.id));
  assert.equal(JSON.stringify(graph).includes(deletedId), false);
  for (const tag of ['学习', '健康']) {
    await json(app, '/api/memos/demo-memo-1', 'PUT', { content: '用户把旧示例改成自己的' + tag + '计划', tags: [tag] });
    const selected = await json(app, '/api/memos?tags=' + encodeURIComponent(JSON.stringify([tag])));
    const edited = (await json(app, '/api/cc/ask', 'POST', { action: 'graph', params: { tags: [tag] } })).graph;
    assertGraphScope(edited, selected);
    const node = edited.nodes.find(item => item.memoIds.includes('demo-memo-1'));
    const cluster = edited.clusters.find(item => item.id === node.clusterId);
    assert.match(cluster.title + ' ' + cluster.summary, tag === '学习' ? /学习|复习/ : /健康|运动/, 'an edited old sample follows its current explicit topic instead of its original id');
  }
  assert.deepEqual(app.network, []);
});

test('filtered summaries and material or wish generation choose the fixed health and study content', async t => {
  const app = runtime(t), pools = (await json(app, '/api/habit/pools')).pools;
  const cases = [
    { tag: '健康', text: '运动健康减肥：每天散步，规律饮食', id: 'demo-pool-health', theme: /运动|健康|饮食|减肥/ },
    { tag: '学习', text: '学习英语和复习笔记，安排每天专注时间', id: 'demo-pool-study', theme: /学习|复习|专注/ }
  ];
  for (const item of cases) {
    const digest = (await json(app, '/api/cc/ask', 'POST', { action: 'weekly-digest', params: { tags: [item.tag] } })).digest;
    assert.match(digest.summary, item.theme);
    const periodNotes = (await json(app, '/api/memos')).filter(note => note.tags.includes(item.tag) && note.createdAt >= digest.start && note.createdAt < digest.end);
    assert.equal(digest.coverage.processedCount, periodNotes.length);
    assert.equal(digest.coverage.matchedCount, periodNotes.length);
    const material = await json(app, '/api/habit/pools/generate', 'POST', { text: item.text });
    const preset = pools.find(pool => pool.id === item.id);
    assert.deepEqual([...material.pool.habits].sort(), [...preset.habits].sort());
    assert.notDeepEqual({ name: material.pool.name, habits: material.pool.habits }, { name: preset.name, habits: preset.habits }, 'generated pools show a fixed variation of the built-in preview');
    const repeated = await json(app, '/api/habit/pools/generate', 'POST', { text: item.text });
    assert.deepEqual(repeated.pool.habits, material.pool.habits);
    assert.equal(repeated.pool.name, material.pool.name);
    const wish = await request(app, '/api/habit/wish', 'POST', { stage: 'generate', wish: item.text, purpose: '慢慢进步', effort: '每天十分钟', requestId: 'fixed-theme-' + item.tag });
    assert.equal(wish.ok, true);
    const frame = (await wish.text()).split('\n\n').find(value => value.startsWith('event: result\n'));
    assert.ok(frame);
    const result = JSON.parse(frame.slice(frame.indexOf('data: ') + 6));
    assert.deepEqual(result.pool.habits, material.pool.habits);
  }
  assert.deepEqual(app.network, []);
});

function legacyDemoState() {
  const stamp = '2026-10-20T08:00:00.000Z';
  const tags = ['用户标签', '想法', '待办', '灵感', '笔记', '问题'];
  const oldTags = ['想法', '想法', '待办', '灵感', '问题', '笔记'];
  const memo = (id, content, memoTags) => ({ id, content, tags: memoTags, createdAt: stamp, updatedAt: stamp });
  const daily = { summary: '用户保留的旧摘要', date: '2026-10-20', generatedAt: stamp };
  const weekly = { summary: '用户保留的旧周报', generatedAt: stamp, week: '2026-W43' };
  const suggestion = { generatedAt: stamp, suggestions: [{ action: 'check', tag: '用户标签', reason: '用户保存的旧建议' }] };
  const graph = { id: 'user-old-graph', nodes: [{ id: 'user-concept', label: '用户保存的图谱', memoIds: ['user-note'] }], edges: [], generatedAt: stamp };
  const state = {
    version: 1, initializedAt: stamp,
    settings: { agent: 'codex', theme: 'mintchoc', dailyDigestTime: '05:17', weeklyDigestDay: 'friday', weeklyDigestTime: '18:42', tags, tagOrder: [...tags], tagEmojis: { 用户标签: '🪴' }, tagTapes: { 用户标签: 'tape-7' } },
    memos: [memo('demo-memo-1', '用户修改过第一条，绝不能恢复原文', ['用户标签']), ...[3, 4, 5, 6].map(id => memo('demo-memo-' + id, '旧记录' + id, [oldTags[id - 1]])), memo('user-note', '用户自己添加的便签', ['用户标签'])],
    suggestions: { dailyDigest: daily, weeklyDigest: weekly, weeklyDigests: [weekly], tagSuggestions: suggestion.suggestions, tagSuggestionHistory: [suggestion], graphHistory: [graph] },
    pools: [{ id: 'demo-pool-daily', name: '用户改名的旧卡池', habits: ['用户自己编辑的小习惯'], createdAt: stamp }],
    logs: [{ id: 'user-log', date: '2026-10-20', poolId: 'demo-pool-daily', habit: '用户已完成的习惯', completed: true }],
    scheduled: { tasks: [{ id: 'user-reminder', date: null, time: '15:47', content: '用户的提醒' }], pending: [] },
    backups: [], task: { id: 'user-completed-task', agent: 'codex', name: '本周总结', status: 'completed', stage: '已完成并保存', startedAt: 100, finishedAt: 200, target: { type: 'weekly-digest', generatedAt: stamp }, messages: [] },
    job: null, drawIndex: 9, tests: { codex: { state: 'success', testedAt: stamp } }, fired: { 'user-reminder:2026-10-20': true }
  };
  state.backups.push({ name: 'legacy-backup.json', createdAt: stamp, size: 1, data: { application: 'memo-journal-offline-demo', version: 1, data: JSON.parse(JSON.stringify(state)) } });
  return state;
}

test('the same v1 store is enriched once while user edits, deletions, settings, history and task survive', async t => {
  const key = 'memo-journal:offline-demo:v1', old = legacyDemoState();
  const values = new Map([[key, JSON.stringify(old)], ['production-example', 'unrelated data']]);
  const app = runtime(t, values), enriched = stateOf(app);
  assert.equal(app.window.__MEMO_DEMO__.storageKey, key);
  assert.equal(enriched.version, 1);
  assert.equal(enriched.contentRevision, 2);
  assert.equal(enriched.initializedAt, old.initializedAt);
  for (const original of old.memos) assert.deepEqual(enriched.memos.find(note => note.id === original.id), original);
  assert.equal(enriched.memos.some(note => note.id === 'demo-memo-2'), false, 'a deleted original sample must not be resurrected');
  for (let id = 7; id <= 12; id++) assert.ok(enriched.memos.some(note => note.id === 'demo-memo-' + id));
  for (const [name, value] of Object.entries(old.settings)) {
    if (name === 'tags' || name === 'tagOrder') assert.deepEqual(enriched.settings[name].slice(0, value.length), value);
    else if (name === 'tagEmojis' || name === 'tagTapes') for (const [tag, setting] of Object.entries(value)) assert.equal(enriched.settings[name][tag], setting);
    else assert.deepEqual(enriched.settings[name], value);
  }
  assert.deepEqual(enriched.suggestions.dailyDigest, old.suggestions.dailyDigest);
  assert.ok(enriched.suggestions.weeklyDigests.some(entry => JSON.stringify(entry) === JSON.stringify(old.suggestions.weeklyDigests[0])));
  assert.ok(enriched.suggestions.tagSuggestionHistory.some(entry => JSON.stringify(entry) === JSON.stringify(old.suggestions.tagSuggestionHistory[0])));
  assert.deepEqual(enriched.suggestions.graphHistory.find(graph => graph.id === 'user-old-graph'), old.suggestions.graphHistory[0]);
  assert.deepEqual(enriched.task, old.task);
  assert.deepEqual(enriched.job, old.job);
  assert.deepEqual(enriched.pools.find(pool => pool.id === 'demo-pool-daily'), old.pools[0]);
  assert.deepEqual(enriched.logs.find(log => log.id === 'user-log'), old.logs[0]);
  assert.deepEqual(enriched.scheduled, old.scheduled);
  assert.deepEqual(enriched.tests, old.tests);
  assert.deepEqual(enriched.fired, old.fired);
  assert.ok(enriched.backups.some(backup => backup.name === 'legacy-backup.json'));

  await json(app, '/api/memos/demo-memo-7', 'DELETE');
  await json(app, '/api/memos/demo-memo-8', 'PUT', { content: '用户编辑了新增示例', tags: ['健康'] });
  await json(app, '/api/habit/pools/demo-pool-health', 'DELETE');
  await json(app, '/api/cc/graph/demo-graph-preview-v2', 'DELETE');
  const changed = stateOf(app);
  app.close();
  const reload = runtime(t, values), reloaded = stateOf(reload);
  assert.deepEqual(reloaded, changed, 'a refresh after revision migration neither appends duplicates nor repairs user deletions');
  assert.equal(values.get('production-example'), 'unrelated data');
  assert.deepEqual(reload.network, []);

  const destination = runtime(t), form = new FormData();
  form.append('backup', new File([JSON.stringify({ application: 'memo-journal-offline-demo', version: 1, data: changed })], 'revision-two-backup.json', { type: 'application/json' }));
  assert.equal((await destination.window.fetch('/api/storage/restore', { method: 'POST', body: form })).ok, true);
  const restored = stateOf(destination);
  assert.equal(restored.memos.some(note => note.id === 'demo-memo-7'), false);
  assert.equal(restored.memos.find(note => note.id === 'demo-memo-8').content, '用户编辑了新增示例');
  assert.equal(restored.pools.some(pool => pool.id === 'demo-pool-health'), false);
  assert.equal(restored.suggestions.graphHistory.some(graph => graph.id === 'demo-graph-preview-v2'), false);
  destination.close();
  assert.deepEqual(stateOf(runtime(t, destination.storage)), restored, 'restoring a revision-two backup must also preserve deleted examples after refresh');
});

test('a legacy v1 backup is still restorable and missing result examples are supplied only once', async t => {
  const old = legacyDemoState();
  old.suggestions = { dailyDigest: null, weeklyDigest: null, weeklyDigests: [], tagSuggestions: [], tagSuggestionHistory: [], graphHistory: [] };
  old.backups = [];
  const app = runtime(t), form = new FormData();
  form.append('backup', new File([JSON.stringify({ application: 'memo-journal-offline-demo', version: 1, data: old })], 'old-demo-backup.json', { type: 'application/json' }));
  const response = await app.window.fetch('/api/storage/restore', { method: 'POST', body: form });
  assert.equal(response.ok, true);
  const restored = stateOf(app);
  assert.equal(restored.version, 1);
  assert.equal(restored.contentRevision, 2);
  assert.equal(restored.settings.theme, 'mintchoc');
  assert.equal(restored.memos.find(note => note.id === 'demo-memo-1').content, old.memos[0].content);
  assert.equal(restored.memos.some(note => note.id === 'demo-memo-2'), false);
  assert.ok(restored.suggestions.dailyDigest);
  assert.ok(restored.suggestions.weeklyDigests.length > 0);
  assert.ok(restored.suggestions.tagSuggestionHistory.length > 0);
  assert.ok(restored.suggestions.graphHistory.length > 0);
  assert.equal(restored.task, null, 'restoring a backup keeps the existing restore behavior of clearing active task status');
  app.close();
  assert.deepEqual(stateOf(runtime(t, app.storage)), restored);
});

test('enriching an old running job in the room preserves its identity and inputs without starting another task', t => {
  const old = legacyDemoState();
  old.task = { ...old.task, status: 'running', stage: '正在等待回答', startedAt: Date.now(), finishedAt: null, stages: [{ stage: '正在等待回答', at: Date.now() }] };
  old.job = { kind: 'weekly-digest', input: { action: 'weekly-digest', params: { tags: ['用户标签'] } }, taskId: old.task.id };
  const values = new Map([['memo-journal:offline-demo:v1', JSON.stringify(old)]]);
  const room = runtime(t, values, { url: 'https://example.test/project/demo/cat-sanctuary.html' });
  const enriched = stateOf(room);
  assert.equal(enriched.contentRevision, 2);
  assert.deepEqual(enriched.task, old.task);
  assert.deepEqual(enriched.job, old.job);
  assert.equal(values.has('memo-journal:offline-demo:v1:runner'), false, 'the migration must not acquire the task lease from an observer page');
  assert.deepEqual(room.network, []);
});

function localDateKey(value) {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function dailySections(digest) {
  const summary = digest.summary.trim(), parts = summary.split(/\n\s*\n/);
  assert.equal(parts.length, 2, 'a daily summary has exactly yesterday and today, separated by a blank line');
  assert.ok(Array.from(summary).length <= 200, 'the entire daily summary stays short enough to scan');
  const today = new Date(), yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  assert.equal(digest.from, localDateKey(yesterday));
  assert.equal(digest.date, localDateKey(today));
  return parts.map((part, index) => {
    assert.match(part, /^· \d{4}年\d{1,2}月\d{1,2}日，/);
    const date = index === 0 ? yesterday : today;
    const prefix = `· ${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日，`;
    assert.ok(part.startsWith(prefix), 'each paragraph is labeled with the corresponding local calendar date');
    const content = part.slice(prefix.length).trim();
    assert.ok(content.length > 0);
    if (!/^暂无记录[。.!]?$/.test(content)) assert.ok(content.startsWith(index === 0 ? '昨天' : '今天'));
    return content;
  });
}

test('preset and generated daily summaries use two short dated paragraphs and repeated generation stays fixed', async t => {
  const app = runtime(t);
  const initial = (await json(app, '/api/cc/suggestions')).dailyDigest;
  const initialParts = dailySections(initial);
  assert.ok(initialParts.every(content => !content.includes('暂无记录')));
  const generated = (await json(app, '/api/cc/ask', 'POST', { action: 'daily-digest' })).digest;
  dailySections(generated);
  assert.notEqual(generated.summary, initial.summary, 'the generated fixed wording differs slightly from the preview');
  const repeated = (await json(app, '/api/cc/ask', 'POST', { action: 'daily-digest' })).digest;
  assert.equal(repeated.summary, generated.summary);
  assert.deepEqual(app.network, []);
});

test('deleting yesterday notes empties only yesterday in the daily summary', async t => {
  const app = runtime(t), original = (await json(app, '/api/cc/suggestions')).dailyDigest;
  const notes = await json(app, '/api/memos');
  const yesterday = notes.filter(note => localDateKey(note.createdAt) === original.from);
  assert.ok(yesterday.length > 0);
  assert.ok(notes.some(note => localDateKey(note.createdAt) === original.date));
  for (const note of yesterday) await json(app, '/api/memos/' + note.id, 'DELETE');
  const digest = (await json(app, '/api/cc/ask', 'POST', { action: 'daily-digest' })).digest;
  const [previous, current] = dailySections(digest);
  assert.match(previous, /^暂无记录[。.!]?$/);
  assert.ok(current.startsWith('今天'));
  assert.doesNotMatch(current, /暂无记录/);
  assert.equal(digest.empty, false);
  assert.equal((await json(app, '/api/cc/ask', 'POST', { action: 'daily-digest' })).digest.summary, digest.summary);
  assert.deepEqual(app.network, []);
});

test('known long daily fixtures in an existing cache are shortened without reseeding or replacing custom content', t => {
  const seedApp = runtime(t), cache = stateOf(seedApp), key = seedApp.window.__MEMO_DEMO__.storageKey;
  seedApp.close();
  cache.memos = cache.memos.filter(note => note.id !== 'demo-memo-7');
  cache.memos[0].content = '用户编辑的便签必须保留';
  cache.memos.push({ id: 'user-daily-note', content: '用户添加的内容', tags: ['想法'], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  cache.pools = cache.pools.filter(pool => pool.id !== 'demo-pool-health');
  cache.suggestions.graphHistory = cache.suggestions.graphHistory.filter(graph => graph.id !== 'demo-graph-preview-v2');
  cache.settings.theme = 'mintchoc';
  cache.task = { id: 'keep-completed-task', name: '原有任务', status: 'completed', target: { type: 'graph', id: 'keep-result' }, messages: [], startedAt: 100, finishedAt: 200 };
  const untouched = data => {
    const result = JSON.parse(JSON.stringify(data));
    delete result.suggestions.dailyDigest.summary;
    return result;
  };
  for (const prefix of [
    '昨天和今天的便签，记录了正在关心的几件事。',
    '最近的记录已经整理好，可以从今天的一小步继续。',
    '昨天，记录里留下了阅读和习惯养成的想法：'
  ]) {
    const previous = JSON.parse(JSON.stringify(cache));
    previous.suggestions.dailyDigest.summary = prefix + '\n\n' + '旧模拟摘要逐个展开所有主题，导致主页内容过长。'.repeat(14);
    const values = new Map([[key, JSON.stringify(previous)], ['production-example', 'unrelated data']]);
    const app = runtime(t, values), updated = stateOf(app);
    dailySections(updated.suggestions.dailyDigest);
    assert.equal(updated.contentRevision, 2, 'format migration must not bump the sample-content revision');
    assert.deepEqual(untouched(updated), untouched(previous), 'only the known daily fixture may change');
    assert.equal(values.get('production-example'), 'unrelated data');
    app.close();
    assert.deepEqual(stateOf(runtime(t, values)), updated, 'the targeted daily migration is idempotent');
  }
  const custom = JSON.parse(JSON.stringify(cache));
  custom.suggestions.dailyDigest.summary = '用户自定义摘要：' + '保留我自己写的内容，即使比较长也不要替换。'.repeat(14);
  const values = new Map([[key, JSON.stringify(custom)]]);
  const preserved = runtime(t, values);
  assert.deepEqual(stateOf(preserved), custom, 'custom daily summaries and all other cached data stay untouched');
  assert.deepEqual(preserved.network, []);
});
