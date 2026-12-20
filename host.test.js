import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

const dir = mkdtempSync(join(tmpdir(), 'q4-host-'));
process.env.USERPROFILE = process.env.HOME = dir;
after(() => rmSync(dir, {recursive:true,force:true}));
const { install } = await import('./dsh.js');
const { edition } = await import('./edition.js');
const { unlock } = await import('./vault.js');
const { memoryTools, storeFile, LOCAL_MODEL, LOCAL_PROVIDER } = await import('./memory.js');
assert.ok(storeFile().startsWith(dir + sep));
const key = randomUUID();
const config = edition === 1 ? {} : { codec:unlock(storeFile(),key,true) };
const save = memoryTools(config).find(t => t.name === 'memory_save');
await save.execute({content:'备份目录的代号是白桦仓'});
await save.execute({content:'测试飞船的代号是蓝松鼠'});
const local = {provider:LOCAL_PROVIDER, model:LOCAL_MODEL};
const other = {...local, model:'different-model'};

function harness() {
  const hooks = new Map();
  let section, tools, sent = 0;
  const stream = request => hooks.get('llm/stream')(request, () => {
    sent++;
    return request;
  });
  const ctx = {
    on(k,f){ hooks.set(k,f); }, inject(){}, llm:{stream},
    tools:{include(o){tools=o;}, guard(){}},
    systemPrompt:{section(o){section=o;}}
  };
  install(ctx,{autoRetain:false},file=>unlock(file,key));
  function session(id) {
    const agent = {id,model:{current:()=>local,select:x=>x},session:{seq:0,header:{id,isSeeded:false}}};
    hooks.get('agent/created')?.({agent});
    const toolStep = {agent,declarations:tools.getAll(agent)};
    const history = [];
    const start = async (text, signal = new AbortController().signal, kind='enter', modelSelection=local) => {
      // Actual desktop order: assemble first, admit input second, dispatch last.
      const system = section.text({agent,modelSelection:local,toolStep});
      assert.doesNotMatch(system,/白桦仓|蓝松鼠/);
      history.push(system);
      const messages = text ? [{source:{kind:'user'},content:[{type:'text',text}]}] : [];
      await hooks.get('agent/pre-step')({agent,modelSelection,turn:{},messages,signal},
        async()=>({kind,messages}));
      return Object.freeze({...local,signal,sessionId:id,system:'base',messages:Object.freeze([...history])});
    };
    const stop = request => hooks.get('agent/turn-stopping')({agent,signal:request.signal});
    return {start,stop,agent};
  }
  return {session,stream,sent:()=>sent};
}

test('desktop order: request-local notes, no mutation, no history replay',async()=>{
  const h=harness(), a=h.session('A');
  const hit=await a.start('备份目录');
  const outbound=h.stream(hit);
  assert.match(outbound.system,/^base\n\n[\s\S]*白桦仓/);
  assert.equal(h.sent(),1);
  assert.equal(hit.system,'base');
  assert.equal(outbound.messages,hit.messages);
  a.stop(hit);
  assert.equal(h.stream(hit),hit);
  const miss=await a.start('足球比赛的越位规则是什么？');
  assert.equal(h.stream(miss),miss);
  assert.doesNotMatch(JSON.stringify(miss.messages),/白桦仓|蓝松鼠/);
});

test('concurrent sessions, routing and signal isolation',async()=>{
  const h=harness(), a=h.session('A'), b=h.session('B');
  const [x,y]=await Promise.all([a.start('备份目录'),b.start('测试飞船')]);
  assert.match(h.stream(x).system,/白桦仓/);
  assert.doesNotMatch(h.stream(x).system,/蓝松鼠/);
  for(const change of [{sessionId:'B'},other,{signal:new AbortController().signal}]) {
    const req={...x,...change};
    assert.equal(h.stream(req),req);
  }
  a.stop(x);
  assert.match(h.stream(y).system,/蓝松鼠/);
  assert.doesNotMatch(h.stream(y).system,/白桦仓/);
});

test('empty step, rejected input and cancellation cannot reuse a digest',async()=>{
  const h=harness(),a=h.session('A'),c=new AbortController();
  const q=await a.start('备份目录',c.signal);
  await a.start('',c.signal);
  assert.equal(h.stream(q),q);
  await a.start('备份目录',c.signal,'reject');
  assert.equal(h.stream(q),q);
  await a.start('备份目录',c.signal);
  c.abort();
  assert.equal(h.stream(q),q);
});

test('model.select and pre-step enforce the same edition policy after a real-order turn',async()=>{
  const h=harness(),a=h.session('A');
  const q=await a.start('测试飞船');
  assert.match(h.stream(q).system,/蓝松鼠/);
  a.stop(q);
  const select=()=>a.agent.model.select(other);
  const step=()=>a.start('another',undefined,'enter',other);
  if(edition===3){
    assert.throws(select,/locked/);
    await assert.rejects(step(),/locked/);
  }else{
    assert.doesNotThrow(select);
    await step();
  }
});
