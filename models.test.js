import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolveModel, chooseModel } from './start.js';

test('explicit aliases, ambiguous lists and wrong families', async () => {
  const a = { id:'org/Qwen4-35B-A3B-Q2_K.gguf' };
  const b = { id:'qwen4-35b-a3b-custom-modelscope-q4-xl-t2' };
  assert.throws(() => chooseModel([a,b]), /Q4_MODEL/);
  assert.throws(() => chooseModel([{id:'Qwen4-35B-A3B0'}, {id:'Qwen3-35B-A3B'}]));
  assert.equal(chooseModel([a,{...b,status:{value:'loaded'}}]), b.id);
  assert.equal(await resolveModel({Q4_MODEL:'my-local-alias'}),'my-local-alias');
  await assert.rejects(resolveModel({Q4_PORT:65536}));
});

for (const quant of ['Q2_K','Q3_K_M','UD-Q4_K_XL','Q6_K','Q8_0']) {
  test('loopback discovery and chat: ' + quant, async t => {
    const id = 'Qwen4-35B-A3B-' + quant + '.gguf';
    let actual;
    const server = createServer(async (req,res) => {
      if (req.url === '/v1/models') return res.end(JSON.stringify({ data:[{id}] }));
      let s = '';
      req.setEncoding('utf8');
      for await (const chunk of req) s += chunk;
      actual = JSON.parse(s).model;
      res.end(JSON.stringify({ model:id, choices:[{message:{content:'OK'}}] }));
    });
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    t.after(() => server.close());
    const port = String(server.address().port);
    const selected = await resolveModel({ Q4_PORT:port });
    assert.equal(selected,id);
    // A fresh process loads its own pinned model, just like start.js.
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const { mkdtemp,rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = await mkdtemp(join(tmpdir(),'q4-route-'));
    t.after(() => rm(dir,{recursive:true,force:true}));
    const code = [
      "import { localTurn } from './local-chat.js';",
      "import { codecFor } from './vault.js';",
      "const config = { storePath:process.env.TEST_FILE, codec:codecFor(crypto.randomUUID()) };",
      "await localTurn([], 'synthetic', {config});"
    ].join('\n');
    await promisify(execFile)(process.execPath,['--input-type=module','-e',code],{
      cwd:new URL('.',import.meta.url),
      env:{...process.env,Q4_PORT:port,Q4_MODEL:selected,TEST_FILE:join(dir,'isolated')}
    });
    assert.equal(actual,id);
  });
}
