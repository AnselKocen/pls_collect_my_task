const test = require('node:test');
const assert = require('node:assert/strict');
const { testConnection } = require('../agents/connection-test');

const printHelp = '--tools --strict-mcp-config --setting-sources --settings --no-session-persistence --system-prompt --max-turns';
const success = extra => ({ type:'result', subtype:'success', is_error:false, result:'OK', ...extra });

async function printTest(output, { id = 'codebuddy', code = 0, stderr = '', ...state } = {}) {
  return testConnection(id, 'synthetic-cli-never-spawned', {
    env:{}, help:printHelp,
    runner:{ async run() {
      return { code, stdout:typeof output === 'string' ? output : JSON.stringify(output), stderr, ...state };
    } }
  });
}

test('CodeBuddy JSON histories use the final result, including when successful metadata mentions quota', async () => {
  const outcome = await printTest([
    { type:'message', role:'user', content:'Synthetic history containing authentication, billing and 429' },
    { type:'message', role:'assistant', content:[{ type:'output_text', text:'OK' }] },
    success({ uuid:'synthetic-429-identifier', usage:{ quota:'synthetic usage metadata', billing:0 } })
  ]);
  assert.equal(outcome.success, true);
  assert.match(outcome.message, /连接成功/);
});

test('Claude single-object JSON results remain supported', async () => {
  const outcome = await printTest(success(), { id:'cc' });
  assert.equal(outcome.success, true);
});

test('a terminal success replaces older errors in an output history', async () => {
  const outcome = await printTest([
    { type:'result', subtype:'error_during_execution', is_error:true, errors:['HTTP 429 rate limit'] },
    success()
  ]);
  assert.equal(outcome.success, true);
});

test('terminal CodeBuddy authentication and quota errors are classified from actual error fields', async t => {
  for (const [name, detail, expected] of [
    ['authentication', 'HTTP 401 unauthorized', /登录|认证/],
    ['quota', 'HTTP 429 rate limit exceeded', /额度|使用限制/]
  ]) {
    await t.test(name, async () => {
      const outcome = await printTest([
        success(),
        { type:'result', subtype:'error_during_execution', is_error:true, errors:[detail] }
      ], { code:1 });
      assert.equal(outcome.success, false);
      assert.match(outcome.message, expected);
    });
  }
});

test('unrelated history and result metadata cannot turn a generic error into an account or quota diagnosis', async () => {
  const outcome = await printTest([
    { type:'message', role:'user', content:'Synthetic history: authentication billing quota 401 429' },
    {
      type:'result', subtype:'error_during_execution', is_error:true,
      uuid:'synthetic-401-429-identifier',
      usage:{ quota:'metadata only', billing:0 },
      errors:['The upstream response ended before completion.']
    }
  ], { code:1 });
  assert.equal(outcome.success, false);
  assert.doesNotMatch(outcome.message, /登录|认证|额度|余额|使用限制/);
  assert.doesNotMatch(outcome.message, /请确认对应 CLI 可以正常使用/);
});

test('exit zero and assistant history without a terminal result do not prove connectivity', async t => {
  for (const [name, output] of [
    ['assistant history only', [{ type:'message', role:'assistant', content:[{ type:'output_text', text:'OK' }] }]],
    ['empty history', []],
    ['untyped object', { result:'OK' }],
    ['non-JSON stdout', 'OK']
  ]) {
    await t.test(name, async () => {
      assert.equal((await printTest(output)).success, false);
    });
  }
});

test('a terminal result must contain a nonblank actual reply', async t => {
  for (const [name, row] of [
    ['blank reply', success({ result:' \n\t' })],
    ['missing reply', { type:'result', subtype:'success', is_error:false }],
    ['nonstring reply', success({ result:{ text:'OK' } })]
  ]) {
    await t.test(name, async () => {
      assert.equal((await printTest([row])).success, false);
    });
  }
});

test('timeouts and cancellation remain failures even if output includes a successful-looking result', async t => {
  for (const [name, state, expected] of [
    ['timeout', { timedOut:true }, /超时/],
    ['cancelled', { cancelled:true }, /停止/]
  ]) {
    await t.test(name, async () => {
      const outcome = await printTest([success()], state);
      assert.equal(outcome.success, false);
      assert.match(outcome.message, expected);
    });
  }
});

test('Codex completed answers establish connectivity despite a nonzero shutdown exit', async () => {
  let calls = 0;
  const runner = {
    async run(_command, _args, { onLine }) {
      const preflight = ++calls === 1;
      const queued = [];
      const io = {
        send(row) {
          if (row.method === 'initialize') queued.push({ id:row.id, result:{} });
          else if (row.method === 'config/read') queued.push({ id:row.id, result:{ config:{ model_provider:'synthetic-provider' } } });
          else if (row.method === 'configRequirements/read') queued.push({ id:row.id, result:{ requirements:null } });
          else if (row.method === 'thread/start') queued.push({ id:row.id, result:{ thread:{ id:'synthetic-thread' } } });
          else if (row.method === 'turn/start') queued.push(
            { id:row.id, result:{ turn:{ id:'synthetic-turn' } } },
            { method:'item/completed', params:{ item:{ type:'agentMessage', text:'OK' } } },
            { method:'turn/completed', params:{ turn:{ id:'synthetic-turn', status:'completed' } } }
          );
        },
        end() {},
        stop() {}
      };
      onLine(null, io);
      while (queued.length) onLine(JSON.stringify(queued.shift()), io);
      return { code:preflight ? 0 : 75, stdout:'', stderr:'' };
    }
  };
  const outcome = await testConnection('codex', 'synthetic-cli-never-spawned', {
    runner, env:{}, help:'Commands:\n  app-server  Run an app server'
  });
  assert.equal(calls, 2);
  assert.equal(outcome.success, true);
});
