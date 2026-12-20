import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { edition } from './edition.js';
import { unlock } from './vault.js';

// Redirect the test worker's home before any store paths are resolved.
const dir = mkdtempSync(join(tmpdir(),'q4-replay-'));
process.env.USERPROFILE = process.env.HOME = dir;
after(() => rmSync(dir,{recursive:true,force:true}));
const { storeFile, memoryTools, digestText, LOCAL_MODEL, LOCAL_PROVIDER } = await import('./memory.js');
assert.ok(storeFile().startsWith(dir + (process.platform === 'win32' ? '\\' : '/')));
const config = edition === 1 ? {} : { codec:unlock(storeFile(),randomUUID(),true) };
const tools = Object.fromEntries(memoryTools(config).map(t => [t.name,t.execute]));
const data = JSON.parse(readFileSync(new URL('./retrieval-fixture.json',import.meta.url)));
const facts = new Map();
for (const [key,category,content] of data.facts) {
  facts.set(key,content);
  await tools.memory_save({category,content});
}
async function expectHit(query,key) {
  const { results } = await tools.memory_search({query});
  assert.equal(results[0]?.content,facts.get(key),query);
  const digest = digestText(config,query);
  assert.ok(digest.includes(facts.get(key)),query);
  assert.equal(digest.split('\n- ').length-1,Math.min(results.length,2));
}
async function expectMiss(query) {
  assert.equal((await tools.memory_search({query})).returned,0,query);
  assert.equal(digestText(config,query),'',query);
}

test('10 synthetic questions retrieve the intended record first and include it in the digest', async () => {
  for (const [q,id] of data.related) await expectHit(q,id);
});
test('10 unrelated questions produce no results and no digest', async () => {
  for (const q of data.unrelated) await expectMiss(q);
});
test('short lookups, personal questions, exact terms and single-result digests', async () => {
  for (const [q,id] of [
    ['职业','Z1'], ['我的职业是什么？','Z1'], ['我住在哪座城市？','Z2'],
    ['飞船呢？','O1'], ['白桦仓','E2'], ['蓝鲸计划','J1'], ['饮料','O2'],
    ['每周复盘','H1'], ['编辑器','E1'], ['松果计划','J2']
  ]) await expectHit(q,id);
  assert.equal(digestText(config,'白桦仓').split('\n- ').length,2);
  assert.equal(digestText(config),'');
  assert.equal(digestText(config,'   '),'');
  assert.equal(digestText({...config,autoInject:false},'白桦仓'),'');
});
test('incidental overlap and English substrings do not promote high-priority memories', async () => {
  facts.set('EN','Preferred editor is LunarWorkbench.');
  await tools.memory_save({content:facts.get('EN'),importance:'high',tags:['DevKit']});
  await expectHit('What is my preferred editor?', 'EN');
  await expectHit('devkit','EN');
  for (const query of ['What is an edit?', 'What is the weather?', '规则规则规则？','请介绍篮球的计分规则。','如何拍摄城市夜景？','!!!']) await expectMiss(query);
});
test('DSH mock uses only the current user input and clears it at turn end', async () => {
  const { install } = await import('./dsh.js');
  const hooks = {};
  let section, tools;
  const ctx = {
    on(name,fn) { hooks[name]=fn; }, inject() {},
    tools:{ include(o){ tools=o; },guard(){} },
    systemPrompt:{ section(o){section=o;} }
  };
  install(ctx,{autoRetain:false},()=>config.codec);
  const modelSelection = {provider:LOCAL_PROVIDER,model:LOCAL_MODEL};
  const agent = {id:'test',model:{current:()=>modelSelection},session:{seq:0,header:{id:'test',isSeeded:false}}};
  const toolStep={agent,declarations:tools.getAll(agent)};
  const prompt=()=>section.text({agent,modelSelection,toolStep});
  const step=text=>hooks['agent/pre-step']({agent,modelSelection,turn:{},messages:[
    {source:{kind:'user'},content:[{type:'text',text}]}
  ]},async()=>({kind:'enter'}));
  assert.doesNotMatch(prompt(),/\n- /);
  await step('白桦仓');
  assert.match(prompt(),/白桦仓/);
  await step('足球比赛的越位规则是什么？');
  assert.doesNotMatch(prompt(),/\n- /);
  await step('飞船');
  hooks['agent/turn-stopping']({agent});
  assert.doesNotMatch(prompt(),/\n- /);
});
