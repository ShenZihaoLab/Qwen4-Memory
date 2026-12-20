import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { unlock } from './vault.js';
import { edition } from './edition.js';

const fact = '测试飞船代号为蓝松鼠';
let received;
const server = createServer(async (req,res) => {
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) body += chunk;
  received = JSON.parse(body);
  const content = received.tools ? 'OK' : JSON.stringify([{ category:'其他', content:fact }]);
  res.end(JSON.stringify({ model:received.model, choices:[{ message:{ content } }] }));
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
test.after(() => server.close());
process.env.Q4_PORT = String(server.address().port);
const { memoryTools, viewMemories, digestText, LOCAL_MODEL, LOCAL_PROVIDER, storeFile } = await import('./memory.js');
const { localTurn, retainTurn } = await import('./local-chat.js');
const { apply, install } = await import('./dsh.js');
const local = { model:LOCAL_MODEL, provider:LOCAL_PROVIDER };
const other = { ...local, provider:'different' };

test('edition ' + edition + ' | extract, reopen, recall, deduplicate, forget', async t => {
  assert.ok(storeFile().includes('.qwen4-memory-kit'));
  const dir = mkdtempSync(join(tmpdir(), 'q4test-'));
  t.after(() => rmSync(dir, { recursive:true }));
  const file = join(dir, 'synthetic');
  const config = { storePath:file };
  const password = randomUUID();
  if (edition > 1) {
    assert.throws(() => memoryTools(config), /locked/);
    assert.throws(() => digestText(config), /locked/);
    config.codec = unlock(file,password,true);
  }
  assert.equal(await retainTurn(fact,'OK',{ config }),1);
  assert.equal(await retainTurn(fact,'OK',{ config }),0);
  if (edition > 1) {
    const raw = readFileSync(file,'utf8');
    assert.ok(!raw.includes(fact));
    assert.throws(() => unlock(file,randomUUID()));
    assert.throws(() => config.codec.decode(raw.slice(0,-5)+'AAAAA'));
    config.codec = unlock(file,password);
  }
  await localTurn([], '飞船代号', { config });
  assert.ok(received.messages[0].content.includes(fact));
  assert.ok(!JSON.stringify(received).includes(password));
  const tools = Object.fromEntries(memoryTools(config).map(t => [t.name,t.execute]));
  const record = (await tools.memory_search({ query:'蓝松鼠' })).results[0];
  assert.equal((await tools.memory_recent({})).total,1);
  await tools.memory_forget({ id:record.id });
  assert.equal((await viewMemories(config)).length,0);
});

function fixture(events = []) {
  const hooks = {};
  const session = { seq:events.length, snapshotEvents:start => events.slice(start) };
  const agent = { session, model:{ select:x => x, current:() => local } };
  const ctx = { on:(key,fn) => { hooks[key] = fn; }, inject() {},
    tools:{ include() {}, guard() {} }, systemPrompt:{ section() {} } };
  apply(ctx);
  hooks['agent/created']?.({ agent });
  const step = modelSelection => hooks['agent/pre-step']({ agent, modelSelection },
    async () => ({ kind:'enter' }));
  return { agent, step };
}

test('model selection, pre-step and independent sessions', async () => {
  const { agent,step } = fixture();
  agent.model.select(other);
  await step(local);
  if (edition === 3) {
    assert.throws(() => agent.model.select(other), /locked/);
    await assert.rejects(step(other), /locked/);
    const resumed = fixture([{ type:'request/header',data:{ header:{ config:local } } }]);
    assert.throws(() => resumed.agent.model.select(other), /locked/);
  } else agent.model.select(other);
  agent.model.select(local);
  fixture().agent.model.select(other);
});

test('local route rejects non-loopback base', () => {
  const hooks = {};
  apply({ on:(k,f) => { hooks[k]=f; }, inject() {}, tools:{ include() {}, guard() {} }, systemPrompt:{ section() {} } });
  assert.throws(() => hooks['llm-pi-ai/request-headers']({ ...local,baseURL:'https://example.invalid/v1' },{},()=>{}));
});

test('root agent unlocks once per session and fails closed on cancel', async () => {
  if (edition === 1) return;
  const hooks = {};
  const ctx = { on:(k,f) => { hooks[k]=f; }, inject() {}, tools:{ include() {}, guard() {} }, systemPrompt:{ section() {} } };
  let prompts = 0;
  install(ctx, {}, () => {
    prompts++;
    if (prompts > 1) throw Error('cancelled');
    return {};
  });
  const root = id => ({ id, session:{ header:{ id,isSeeded:false },seq:0 }, model:{ current:()=>local } });
  const step = agent => hooks['agent/pre-step']({ agent,modelSelection:local },async () => ({ kind:'reject' }));
  const first = root('one');
  await step(first);
  await step(first);
  assert.equal(prompts,1);
  await assert.rejects(step(root('two')), /cancelled/);
});
