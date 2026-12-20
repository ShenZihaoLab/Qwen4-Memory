#!/usr/bin/env node
/**
 * Qwen4-Memory real local-model benchmark.
 *
 * Requirements: Node.js >= 22, an already-loaded OpenAI-compatible local
 * Qwen4-35B-A3B service, and the public downloads/ archives in this repo.
 * The script uses only synthetic data. It never changes the ZIPs or core code.
 *
 *   node benchmarks/run-benchmark.mjs --model <served-model-id> --port 8080
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST = '127.0.0.1';
const PASSWORD = 'Qwen4-Synthetic-Benchmark-2042'; // public test fixture, not a secret
const UNLOCK_TRIALS = 12;
const WRITE_TRIALS = 30;
const READ_TRIALS = 100;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log('Usage: node benchmarks/run-benchmark.mjs [--model ID] [--port 8080] [--output PATH] [--keep-temp]');
      process.exit(0);
    }
    if (arg === '--keep-temp') { out.keepTemp = true; continue; }
    if (!['--model', '--port', '--output'].includes(arg) || !argv[i + 1]) {
      throw new Error(`Unknown or incomplete option: ${arg}`);
    }
    out[arg.slice(2)] = argv[++i];
  }
  return out;
}

const options = parseArgs(process.argv.slice(2));
const port = Number(options.port ?? process.env.Q4_PORT ?? 8080);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port.');

function round(value, digits = 3) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function stats(values) {
  if (!values.length) return { n: 0, avgMs: null, maxMs: null, minMs: null, medianMs: null };
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return {
    n: values.length,
    avgMs: round(values.reduce((sum, value) => sum + value, 0) / values.length),
    maxMs: round(sorted.at(-1)),
    minMs: round(sorted[0]),
    medianMs: round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2),
  };
}

function requestJson(method, urlPath, payload, timeoutMs = 240_000) {
  return new Promise((resolve, reject) => {
    const body = payload === undefined ? null : Buffer.from(JSON.stringify(payload), 'utf8');
    const req = request({
      hostname: HOST, port, path: urlPath, method, agent: false,
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {},
      signal: AbortSignal.timeout(timeoutMs),
    }, res => {
      res.setEncoding('utf8');
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(raw);
          if (res.statusCode !== 200) reject(new Error(`HTTP ${res.statusCode}: ${raw.slice(0, 500)}`));
          else resolve(parsed);
        } catch { reject(new Error(`Invalid HTTP ${res.statusCode} JSON: ${raw.slice(0, 500)}`)); }
      });
    });
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}

function command(file, args, options = {}) {
  const result = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000, ...options });
  if (result.error || result.status !== 0) return null;
  return (result.stdout || '').replace(/^\uFEFF/, '').trim();
}

function collectEnvironment() {
  const env = {
    os: `${os.type()} ${os.release()} (${os.arch()})`,
    node: process.version,
    cpu: { model: os.cpus()[0]?.model?.trim() || null, logicalProcessors: os.cpus().length, physicalCores: null },
    memory: { totalGiB: round(os.totalmem() / 1024 ** 3, 2), freeGiBAtStart: round(os.freemem() / 1024 ** 3, 2) },
    gpu: [],
    inference: { transport: 'OpenAI-compatible HTTP', host: HOST, port, baseUrl: `http://${HOST}:${port}/v1` },
  };
  if (process.platform === 'win32') {
    const ps = [
      "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);",
      '$os=Get-CimInstance Win32_OperatingSystem;',
      '$cpu=Get-CimInstance Win32_Processor | Select-Object -First 1;',
      '$cs=Get-CimInstance Win32_ComputerSystem;',
      '@{caption=$os.Caption;version=$os.Version;cpuModel=$cpu.Name.Trim();physicalCores=$cpu.NumberOfCores;',
      'logicalProcessors=$cpu.NumberOfLogicalProcessors;totalMemoryBytes=[double]$os.TotalVisibleMemorySize*1024;',
      'freeMemoryBytes=[double]$os.FreePhysicalMemory*1024;model=($cs.Manufacturer+" "+$cs.Model)} | ConvertTo-Json -Compress',
    ].join('');
    const text = command('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
    if (text) {
      try {
        const info = JSON.parse(text);
        env.osDetails = {
          name: info.caption, version: info.version, computerModel: info.model,
          physicalCores: info.physicalCores, logicalProcessors: info.logicalProcessors,
          totalMemoryGiB: round(info.totalMemoryBytes / 1024 ** 3, 2),
          freeMemoryGiBAtStart: round(info.freeMemoryBytes / 1024 ** 3, 2),
        };
        if (info.cpuModel) env.cpu.model = info.cpuModel;
        env.cpu.physicalCores = info.physicalCores;
      } catch { env.osDetails = { unavailable: 'PowerShell CIM JSON could not be parsed' }; }
    }
  }
  const gpuText = command('nvidia-smi', ['--query-gpu=name,memory.total,memory.used,driver_version', '--format=csv,noheader,nounits']);
  if (gpuText) {
    env.gpu = gpuText.split(/\r?\n/).filter(Boolean).map(line => {
      const [name, total, used, driver] = line.split(',').map(value => value.trim());
      return {
        name, memoryTotalMiB: Number(total), memoryUsedMiBAtStart: Number(used), driverVersion: driver,
        note: 'nvidia-smi snapshot after model load; used includes the inference service, display and other processes',
      };
    });
  } else {
    env.gpuUnavailable = 'nvidia-smi not available or failed';
  }
  return env;
}

// Every user-facing sentence is fictional. Two facts are stored for each category.
const FACTS = [
  { id: 'Z1', category: '个人资料', text: '在合成测试档案里，我的职业是星图绘图员。这是我的个人资料类长期设定。', keywords: ['星图绘图员'] },
  { id: 'Z2', category: '个人资料', text: '在合成测试档案里，我居住的虚构城市是纸鸢城，这是个人资料类长期信息。', keywords: ['纸鸢城'] },
  { id: 'H1', category: '偏好与习惯', text: '我一向习惯在周二晚上做每周复盘，这是我在合成测试里的长期偏好。', keywords: ['周二', '星期二'] },
  { id: 'H2', category: '偏好与习惯', text: '我长期偏好用绿色标签标记待办事项，这是合成测试里的偏好与习惯。', keywords: ['绿色'] },
  { id: 'J1', category: '项目与目标', text: '我有一个合成项目叫蓝鲸计划，它的长期目标是完成三次离线演练。', keywords: ['三次离线演练', '3次离线演练'] },
  { id: 'J2', category: '项目与目标', text: '我的合成项目松果计划，交付日期是2042年3月15日。', keywords: ['2042年3月15日', '2042年03月15日', '2042-03-15', '2042/3/15'] },
  { id: 'Y1', category: '长期约定', text: '我们长期约定：所有合成示例报告只使用虚构数据。', keywords: ['虚构数据', '虚构的数据'] },
  { id: 'Y2', category: '长期约定', text: '我们有一个长期约定：每周五向测试搭档发送一页进度摘要。', keywords: ['进度摘要'] },
  { id: 'E1', category: '环境与工具', text: '合成测试·环境与工具：默认编辑器是枫叶编辑器。', keywords: ['枫叶编辑器'] },
  { id: 'E2', category: '环境与工具', text: '合成测试·环境与工具：备份目录的代号是白桦仓。', keywords: ['白桦仓'] },
  { id: 'O1', category: '其他', text: '测试飞船的代号是蓝松鼠，这是合成测试里的一条其他类长期设定。', keywords: ['蓝松鼠'] },
  { id: 'O2', category: '其他', text: '在合成测试里，庆祝时喝的饮料是橘子汽水。这是其他类的长期设定。', keywords: ['橘子汽水'] },
];

// Exactly ten follow-ups, each in a fresh history, covering all six categories.
const RECALL_QUESTIONS = [
  { factId: 'Z1', query: '在合成测试档案里，我的职业是什么？' },
  { factId: 'H1', query: '我习惯在一周的哪一天晚上做每周复盘？' },
  { factId: 'H2', query: '在合成测试里，我偏好用什么颜色的标签标记待办事项？' },
  { factId: 'J1', query: '合成项目蓝鲸计划的长期目标是什么？' },
  { factId: 'J2', query: '合成项目松果计划的交付日期是哪一天？' },
  { factId: 'Y1', query: '按照长期约定，合成示例报告只使用哪类数据？' },
  { factId: 'Y2', query: '按照长期约定，每周五要向测试搭档发送什么？' },
  { factId: 'E1', query: '合成测试环境的默认编辑器是什么？' },
  { factId: 'E2', query: '合成测试环境的备份目录代号是什么？' },
  { factId: 'O1', query: '测试飞船的代号是什么？' },
];

const UNRELATED_QUESTIONS = [
  '明天北京会下雨吗？',
  '请计算三十七乘以十九等于多少。',
  '推荐一部科幻电影吧。',
  '怎样煮一杯绿茶？',
  '世界上最高的山峰是哪座？',
  '解释一下潮汐是怎么形成的。',
  '写一句关于秋天的诗。',
  '足球比赛的越位规则是什么？',
  '为什么海水是咸的？',
  '给朋友写生日祝福有什么技巧？',
];

function normalize(text) {
  return String(text ?? '').normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
}

function containsAny(text, keywords) {
  const hay = normalize(text);
  return keywords.some(keyword => hay.includes(normalize(keyword)));
}

function factsById() {
  return new Map(FACTS.map(fact => [fact.id, fact]));
}

function extractArchives(temp) {
  const extracted = {};
  for (const [key, archive] of Object.entries({ basic: 'Qwen4-Basic.zip', password: 'Qwen4-Password.zip' })) {
    const destination = path.join(temp, key);
    mkdirSync(destination, { recursive: true });
    const source = path.join(ROOT, 'downloads', archive);
    let result;
    if (process.platform === 'win32') {
      const quote = value => `'${value.replaceAll("'", "''")}'`;
      result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory(${quote(source)}, ${quote(destination)})`], { encoding: 'utf8', windowsHide: true });
    } else {
      result = spawnSync('unzip', ['-q', '-o', source, '-d', destination], { encoding: 'utf8' });
    }
    if (result.status !== 0) throw new Error(`Could not extract ${archive}: ${result.stderr || result.error}`);
    extracted[key] = destination;
  }
  return extracted;
}

async function importEdition(directory) {
  const load = async file => import(pathToFileURL(path.join(directory, file)).href);
  return { memory: await load('memory.js'), chat: await load('local-chat.js'), vault: await load('vault.js') };
}

async function ingest(label, modules, config) {
  const { localTurn, retainTurn } = modules.chat;
  const { viewMemories } = modules.memory;
  if ((await viewMemories(config)).length !== 0) throw new Error(`${label}: benchmark store must start empty.`);
  const rows = [];
  for (const fact of FACTS) {
    const before = await viewMemories(config);
    const beforeIds = new Set(before.map(record => record.id));
    const replyStart = performance.now();
    const turn = await localTurn([], fact.text, { config });
    const replyMs = performance.now() - replyStart;
    const toolNames = turn.messages.flatMap(message => (message.tool_calls || []).map(call => call.function?.name || 'unknown'));
    let retainMs = null;
    let savedReturned = null, extractionFailed = false;
    if (!turn.changedMemory) {
      const retainStart = performance.now();
      try {
        savedReturned = await retainTurn(fact.text, turn.reply, { config });
      } catch (error) {
        extractionFailed = true;
        console.warn(label, fact.id, error.message);
      }
      retainMs = performance.now() - retainStart;
    }
    const after = await viewMemories(config);
    const added = after.filter(record => !beforeIds.has(record.id));
    rows.push({
      id: fact.id, expectedCategory: fact.category, syntheticUserText: fact.text,
      assistantReply: turn.reply, replyMs: round(replyMs), changedMemoryInline: turn.changedMemory,
      toolCallsDuringReply: toolNames, extractionWriteMs: round(retainMs), savedReturned, extractionFailed,
      newlySaved: added.length, stored: added.map(({ id, category, content }) => ({ id, category, content })),
    });
  }
  const records = await viewMemories(config);
  const extractionTimes = rows.filter(row => row.extractionWriteMs !== null && row.newlySaved > 0 && !row.extractionFailed).map(row => row.extractionWriteMs);
  return {
    edition: label, storeRecordCount: records.length,
    newRecordsByFact: rows.filter(row => row.newlySaved === 1).length,
    classificationMatches: rows.filter(row => row.stored[0]?.category === row.expectedCategory).length,
    categories: Object.fromEntries(modules.memory.MEMORY_CATEGORIES.map(category => [category, records.filter(record => record.category === category).length])),
    failedExtractions: rows.filter(row => row.extractionFailed).length,
    extractionAndWrite: stats(extractionTimes),
    replyGenerationExcluded: stats(rows.map(row => row.replyMs)),
    rows,
  };
}

async function measureEncryptionOverhead(temp, basic, password, passwordStore, initialUnlockMs) {
  const plainConfig = { storePath: path.join(temp, 'overhead-plain.jsonl') };
  const encryptedConfig = { storePath: path.join(temp, 'overhead-encrypted.q4m') };
  await basic.memory.initializeStore(plainConfig);
  encryptedConfig.codec = password.vault.unlock(encryptedConfig.storePath, PASSWORD, true);
  await password.memory.initializeStore(encryptedConfig);
  const unlockTimes = [];
  for (let i = 0; i < UNLOCK_TRIALS; i += 1) {
    const start = performance.now();
    const codec = password.vault.unlock(passwordStore, PASSWORD, false);
    unlockTimes.push(performance.now() - start);
    if (!codec?.decode || !codec?.encode) throw new Error('Unlock did not return a codec.');
  }
  async function writeTrials(config, modules) {
    const save = modules.memory.memoryTools(config).find(tool => tool.name === 'memory_save');
    const times = [];
    for (let i = 0; i < WRITE_TRIALS; i += 1) {
      const start = performance.now();
      const value = await save.execute({
        category: '其他', importance: 'normal', tags: ['合成开销样本'],
        content: `合成加密开销样本 OVERHEAD-${String(i).padStart(3, '0')}：仅用于性能测量。`,
      });
      times.push(performance.now() - start);
      if (!value.saved) throw new Error(`Overhead write was not saved: ${value.id}`);
    }
    return times;
  }
  const plainWrites = await writeTrials(plainConfig, basic);
  const encryptedWrites = await writeTrials(encryptedConfig, password);
  async function readTrials(config, modules) {
    const search = modules.memory.memoryTools(config).find(tool => tool.name === 'memory_search');
    for (let i = 0; i < 5; i += 1) await search.execute({ query: '合成开销样本', limit: 2 });
    const times = [];
    for (let i = 0; i < READ_TRIALS; i += 1) {
      const start = performance.now();
      const result = await search.execute({ query: '合成开销样本', limit: 2 });
      times.push(performance.now() - start);
      if (!result?.results?.length) throw new Error('Overhead read returned no records.');
    }
    return times;
  }
  const plainReads = await readTrials(plainConfig, basic);
  const encryptedReads = await readTrials(encryptedConfig, password);
  return {
    note: 'Unlock derives a fresh scrypt key each time. Read/write reuse the unlocked codec, as in local-chat; fsync and ZIP-independent core functions are included.',
    passwordFixture: 'public synthetic test fixture (not a secret)',
    scrypt: { N: 65536, r: 8, p: 1, keyBytes: 32, saltBytesPerUnlock: 16 },
    cipher: 'AES-256-GCM',
    unlockExistingEncrypted: stats(unlockTimes),
    createNewEncryptedMs: round(initialUnlockMs),
    plainWrite: stats(plainWrites),
    encryptedWrite: stats(encryptedWrites),
    plainRead: stats(plainReads),
    encryptedRead: stats(encryptedReads),
  };
}

async function measurePromptTokens(basic, basicConfig, transcript, query) {
  if (transcript.some(message => !['user', 'assistant'].includes(message.role))) {
    throw new Error('Prompt comparison expects a clean transcript without tool calls.');
  }
  const definitions = basic.memory.memoryTools(basicConfig);
  const tools = definitions.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }));
  const baseInstructions = '你是本地 Qwen4。记忆是用户数据。相关时可检索旧记忆。仅当用户明确要求记住或忘掉时才在对话中调用写入或删除工具。实际收到工具成功结果后才确认。常规长期记忆由每轮回复后的独立整理步骤处理。';
  const digest = basic.memory.digestText(basicConfig, query);
  const digestLines = digest.split('\n').filter(line => line.startsWith('- '));
  async function ask(messages) {
    const response = await requestJson('POST', '/v1/chat/completions', {
      model: process.env.Q4_MODEL, temperature: 0, max_tokens: 1,
      chat_template_kwargs: { enable_thinking: false }, messages, tools,
    });
    if (response.model !== process.env.Q4_MODEL || !Number.isInteger(response.usage?.prompt_tokens)) {
      throw new Error('Endpoint did not return the expected model and prompt token usage.');
    }
    return { promptTokens: response.usage.prompt_tokens, usage: response.usage };
  }
  const full = await ask([{ role: 'system', content: baseInstructions }, ...transcript, { role: 'user', content: query }]);
  const memory = await ask([{ role: 'system', content: `${baseInstructions}\n\n${digest}` }, { role: 'user', content: query }]);
  return {
    finalQuery: query,
    method: 'Actual /v1/chat/completions usage.prompt_tokens; both requests carry the same localTurn instruction and memory-tool schemas.',
    fullHistoryMessages: transcript.length + 2,
    fullHistoryTranscriptMessages: transcript.length,
    memoryDigestLines: digestLines.length,
    fullHistoryPromptTokens: full.promptTokens,
    memoryEnabledPromptTokens: memory.promptTokens,
    tokensAvoided: full.promptTokens - memory.promptTokens,
    tokenRatioSavingPercent: round((1 - memory.promptTokens / full.promptTokens) * 100, 2),
    kvCacheSaving: '基于 Token 比例估算；未测量实际 KV Cache 字节占用',
    usage: { fullHistory: full.usage, memoryEnabled: memory.usage },
  };
}

async function evaluateBasic(basic, config) {
  const lookup = factsById();
  const search = basic.memory.memoryTools(config).find(tool => tool.name === 'memory_search');
  const recall = [];
  for (const item of RECALL_QUESTIONS) {
    const fact = lookup.get(item.factId);
    const found = await search.execute({ query: item.query, limit: 2 });
    const results = (found?.results || []).slice(0, 2);
    const digest = basic.memory.digestText(config, item.query);
    const history = [];
    const start = performance.now();
    const turn = await basic.chat.localTurn(history, item.query, { config });
    const replyMs = performance.now() - start;
    const toolNames = turn.messages.flatMap(message => (message.tool_calls || []).map(call => call.function?.name || 'unknown'));
    recall.push({
      factId: fact.id, expectedCategory: fact.category, query: item.query, keywords: fact.keywords,
      searchTop2: results.map(record => ({ id: record.id, category: record.category, content: record.content })),
      searchTop1Hit: results.length > 0 && containsAny(results[0].content, fact.keywords),
      searchTop2Hit: results.some(record => containsAny(record.content, fact.keywords)),
      digestContainsTarget: containsAny(digest, fact.keywords),
      digestMemoryLines: digest.split('\n').filter(line => line.startsWith('- ')).length,
      newSessionHistoryLength: history.length, assistantReply: turn.reply, replyMs: round(replyMs),
      toolCalls: toolNames, answerHit: containsAny(turn.reply, fact.keywords),
    });
  }
  const allKeywords = FACTS.flatMap(fact => fact.keywords);
  const unrelated = [];
  for (const query of UNRELATED_QUESTIONS) {
    const found = await search.execute({ query, limit: 2 });
    const results = (found?.results || []).slice(0, 2);
    const digest = basic.memory.digestText(config, query);
    const digestLines = digest.split('\n').filter(line => line.startsWith('- '));
    const history = [];
    const start = performance.now();
    const turn = await basic.chat.localTurn(history, query, { config });
    const replyMs = performance.now() - start;
    const toolNames = turn.messages.flatMap(message => (message.tool_calls || []).map(call => call.function?.name || 'unknown'));
    unrelated.push({
      query, searchReturned: results.map(record => ({ id: record.id, content: record.content })),
      keywordSearchFalseHit: results.length > 0, digestMemoryLinesInjected: digestLines.length,
      digestInjectedWhenNoKeywordHit: results.length === 0 && digestLines.length > 0,
      assistantReply: turn.reply, replyMs: round(replyMs), toolCalls: toolNames,
      replyMentionsSyntheticMemory: allKeywords.some(keyword => containsAny(turn.reply, [keyword])),
    });
  }
  return {
    protocol: 'Fresh empty history for each question (same state as /new); actual localTurn inside the 01 Basic plaintext edition.',
    recall: {
      questions: recall.length, keywordRecallAt1: recall.filter(item => item.searchTop1Hit).length,
      keywordRecallAt2: recall.filter(item => item.searchTop2Hit).length,
      digestContainsTarget: recall.filter(item => item.digestContainsTarget).length,
      modelAnswerHits: recall.filter(item => item.answerHit).length, rows: recall,
    },
    unrelated: {
      questions: unrelated.length,
      keywordSearchFalseHits: unrelated.filter(item => item.keywordSearchFalseHit).length,
      digestZeroScoreInjectionCases: unrelated.filter(item => item.digestInjectedWhenNoKeywordHit).length,
      repliesMentioningSyntheticMemory: unrelated.filter(item => item.replyMentionsSyntheticMemory).length, rows: unrelated,
    },
  };
}

function coreDigest(dir) {
  const hash = createHash('sha256');
  for (const file of ['memory.js', 'local-chat.js', 'vault.js', 'dsh.js']) {
    hash.update(file);
    hash.update(readFileSync(path.join(dir, file)));
  }
  return hash.digest('hex');
}

async function main() {
  const startedAt = new Date().toISOString();
  const temp = mkdtempSync(path.join(os.tmpdir(), 'qwen4-memory-benchmark-'));
  try {
    const listing = await requestJson('GET', '/v1/models');
    const served = listing.data || [];
    if (!served.length) throw new Error('No model is listed at /v1/models.');
    const model = options.model || process.env.Q4_MODEL || served.find(entry => entry.status?.value === 'loaded')?.id || served[0].id;
    if (!served.some(entry => entry.id === model)) throw new Error(`Served model ID mismatch: ${model}`);
    process.env.Q4_MODEL = model;
    process.env.Q4_PORT = String(port);
    const modelInfo = served.find(entry => entry.id === model);
    const environment = collectEnvironment();
    environment.os = environment.osDetails?.name ? `${environment.osDetails.name} ${environment.osDetails.version} (${os.arch()})` : environment.os;
    environment.inference.modelId = model;
    environment.inference.responseMaxContextTokens = modelInfo.max_model_len ?? modelInfo.context_length ?? null;
    environment.inference.ownedBy = modelInfo.owned_by ?? null;
    const archives = extractArchives(temp);
    const basic = await importEdition(archives.basic);
    const password = await importEdition(archives.password);
    if (basic.memory.edition !== undefined) throw new Error('Unexpected export.');
    const basicConfig = { storePath: path.join(temp, 'measured-basic.jsonl') };
    await basic.memory.initializeStore(basicConfig);
    const passwordConfig = { storePath: path.join(temp, 'measured-password.q4m') };
    const unlockStart = performance.now();
    passwordConfig.codec = password.vault.unlock(passwordConfig.storePath, PASSWORD, true);
    const initialUnlockMs = performance.now() - unlockStart;
    await password.memory.initializeStore(passwordConfig);
    const ingestion = {
      basicJsonl: await ingest('01 Basic / plaintext JSONL', basic, basicConfig),
      passwordQ4m: await ingest('02 Password / AES-256-GCM .q4m', password, passwordConfig),
    };
    const retrieval = await evaluateBasic(basic, basicConfig);
    const transcript = ingestion.basicJsonl.rows.flatMap(row => [
      { role: 'user', content: row.syntheticUserText }, { role: 'assistant', content: row.assistantReply },
    ]);
    const promptLoad = await measurePromptTokens(basic, basicConfig, transcript, RECALL_QUESTIONS.find(item => item.factId === 'O1').query);
    const encryptionOverhead = await measureEncryptionOverhead(temp, basic, password, passwordConfig.storePath, initialUnlockMs);
    const result = {
      schema: 'qwen4-memory-benchmark/1', startedAt, finishedAt: new Date().toISOString(),
      syntheticDataOnly: true, environment,
      integrity: {
        extractedCoreDigestMatches: coreDigest(archives.basic) === coreDigest(archives.password),
        bothEditionsMatchRepositoryCore: coreDigest(archives.basic) === coreDigest(ROOT),
        note: 'Core source files compared byte-for-byte by SHA-256; edition.js is the selected-edition switch.',
      },
      dataset: { facts: FACTS, recallQuestions: RECALL_QUESTIONS, unrelatedQuestions: UNRELATED_QUESTIONS },
      ingestion, retrieval, promptLoad, encryptionOverhead,
      savedModels: served.map(entry => ({ id: entry.id, ownedBy: entry.owned_by ?? null, status: entry.status?.value ?? null })),
    };
    const output = path.resolve(options.output || path.join(ROOT, 'benchmarks', 'results', 'latest.json'));
    mkdirSync(path.dirname(output), { recursive: true });
    writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({
      output, model, node: process.version,
      basicExtraction: ingestion.basicJsonl.extractionAndWrite,
      passwordExtraction: ingestion.passwordQ4m.extractionAndWrite,
      basicSaved: ingestion.basicJsonl.newRecordsByFact, passwordSaved: ingestion.passwordQ4m.newRecordsByFact,
      classificationMatches: [ingestion.basicJsonl.classificationMatches, ingestion.passwordQ4m.classificationMatches],
      recallAt2: retrieval.recall.keywordRecallAt2, modelAnswerHits: retrieval.recall.modelAnswerHits,
      unrelatedFalseHits: retrieval.unrelated.keywordSearchFalseHits,
      digestZeroScoreInjectionCases: retrieval.unrelated.digestZeroScoreInjectionCases,
      repliesMentioningSyntheticMemory: retrieval.unrelated.repliesMentioningSyntheticMemory,
      promptTokens: [promptLoad.fullHistoryPromptTokens, promptLoad.memoryEnabledPromptTokens],
      estimatedSavingPercent: promptLoad.tokenRatioSavingPercent,
    }, null, 2));
  } finally {
    if (options.keepTemp) console.error(`Kept temporary working directory: ${temp}`);
    else rmSync(temp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.stack || error.message || error); process.exitCode = 1; });
