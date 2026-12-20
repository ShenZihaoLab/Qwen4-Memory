import { get } from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

function validId(id) {
  return typeof id === 'string' && id.trim() === id && id.length > 0 && id.length <= 512 &&
    !/[\x00-\x1f\x7f-\x9f]/.test(id);
}

export function chooseModel(data, explicit) {
  if (explicit) {
    if (!validId(explicit)) throw Error('Invalid Q4_MODEL');
    return explicit;
  }
  if (!Array.isArray(data)) throw Error('Expected /v1/models to return a data array.');
  const family = /(?:^|[^a-z0-9])qwen[-_. ]?4[-_. ]*35b[-_. ]*a3b(?:$|[^a-z0-9])/i;
  const candidates = data.filter(x => validId(x?.id) && family.test(x.id));
  const loaded = candidates.filter(x => (x.status?.value ?? x.status) === 'loaded');
  const ids = [...new Set((loaded.length ? loaded : candidates).map(x => x.id))];
  if (ids.length !== 1) throw Error('Set Q4_MODEL to the exact local model ID. Candidates: ' + JSON.stringify(ids));
  return ids[0];
}

export async function resolveModel(env) {
  const port = Number(env.Q4_PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid Q4_PORT');
  if (env.Q4_MODEL) return chooseModel(null, env.Q4_MODEL);
  const body = await new Promise((resolve, reject) => {
    const req = get({ hostname:'127.0.0.1', port, path:'/v1/models', agent:false,
      signal:AbortSignal.timeout(10000) }, response => {
      if (response.statusCode !== 200) {
        response.destroy();
        reject(Error('Model discovery returned HTTP ' + response.statusCode));
        return;
      }
      let text = '';
      response.setEncoding('utf8');
      response.on('error', reject);
      response.on('data', chunk => {
        text += chunk;
        if (text.length > 2000000) req.destroy(Error('Model list too large'));
      });
      response.on('end', () => resolve(text));
    });
    req.on('error', reject);
  });
  return chooseModel(JSON.parse(body)?.data);
}

async function start(args) {
  if (args[0] !== '--list') {
    if (args.length && (args.length !== 1 || args[0] !== '--check'))
      throw Error('Usage: node start.js [--check | --list [category]]');
    const id = await resolveModel(process.env);
    console.log('Q4_MODEL = ' + id);
    if (args[0] === '--check') return;
    process.env.Q4_MODEL = id;
  }
  // Resolve before the core reads its environment. No shell or persistent settings.
  const file = fileURLToPath(new URL('./local-chat.js', import.meta.url));
  const child = spawnSync(process.execPath, [file,...args], { stdio:'inherit' });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  start(process.argv.slice(2)).catch(error => {
    console.error(error.message, '\nCheck the local service, Q4_PORT and Q4_MODEL.');
    process.exitCode = 1;
  });
}
