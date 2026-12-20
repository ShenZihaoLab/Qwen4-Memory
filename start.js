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
  // Identify the base model independently of vendor and quantization names.
  const family = /(?:^|[^a-z0-9])qwen[-_. ]?4[-_. ]*35b[-_. ]*a3b(?:$|[^a-z0-9])/i;
  const auxiliary = /(?:^|[^a-z0-9])(?:mmproj|projection|embeddings?|reranker|rerank)(?:$|[^a-z0-9])/i;
  const candidates = data.filter(x => validId(x?.id) && family.test(x.id) && !auxiliary.test(x.id));
  const loaded = data.filter(x => (x?.status?.value ?? x?.status) === 'loaded');
  const available = candidates.filter(x => loaded.length ? loaded.includes(x) : x.status == null);
  const ids = [...new Set(available.map(x => x.id))];
  if (ids.length !== 1) throw Error('Run node start.js --models and set Q4_MODEL to the exact local chat model ID. Candidates: ' + JSON.stringify(ids));
  return ids[0];
}

function servicePort(env) {
  const port = Number(env.Q4_PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid Q4_PORT');
  return port;
}

export async function listModels(env) {
  const port = servicePort(env);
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
  const data = JSON.parse(body)?.data;
  if (!Array.isArray(data)) throw Error('Invalid /v1/models response');
  return data.filter(x => validId(x?.id));
}

export async function resolveModel(env) {
  servicePort(env);
  if (env.Q4_MODEL) return chooseModel(null, env.Q4_MODEL);
  return chooseModel(await listModels(env));
}

async function start(args) {
  if (args.length === 1 && args[0] === '--models') {
    const models = await listModels(process.env);
    console.log(JSON.stringify(models.map(x => x.id), null, 2));
    return;
  }
  if (args[0] !== '--list') {
    if (args.length && (args.length !== 1 || args[0] !== '--check'))
      throw Error('Usage: node start.js [--models | --check | --list [category]]');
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
