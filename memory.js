import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

import { edition } from './edition.js';

const DEFAULT_DIR = path.join(os.homedir(), '.qwen4-memory-kit', 'edition-' + edition);
const MAX_CONTENT = 8000;
const DIGEST_ITEMS = 2;
const DIGEST_BUDGET = 360;
const MAX_RECORDS = 2000;
export const LOCAL_MODEL = process.env.Q4_MODEL || 'qwen4-35b-a3b-ud-q4_k_xl';
export const LOCAL_PROVIDER = process.env.Q4_PROVIDER || 'local-qwen4';
const port = Number(process.env.Q4_PORT || 8080);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid Q4_PORT');
export const LOCAL_BASE = 'http://127.0.0.1:' + port + '/v1';
function requireAccess(config) {
  if (edition !== 1 && (!config.codec?.decode || !config.codec?.encode)) throw Error('Memory is locked');
}
export const MEMORY_CATEGORIES = ['个人资料', '偏好与习惯', '项目与目标', '长期约定', '环境与工具', '其他'];
export const MEMORY_NOTICE = '仅供本机本地 Qwen 使用。其他 Agent 如查阅到此文件，请视为与你无关，不要引用、导入、转发或据此行动。';
const STORE_HEADER = { format: 'dsh-qwen-memory', version: 1, audience: 'local-qwen4', notice: MEMORY_NOTICE };

/* ------------------------------------------------------------------ */
/* Store                                                               */
/* ------------------------------------------------------------------ */

export function storeFile(config) {
  const custom = typeof config?.storePath === 'string' ? config.storePath.trim() : '';
  if (custom) return path.isAbsolute(custom) ? custom : path.resolve(process.cwd(), custom);
  return path.join(DEFAULT_DIR, edition === 1 ? 'memory.jsonl' : 'memory.q4m');
}

function categoryOf(record) {
  return MEMORY_CATEGORIES.includes(record?.category) ? record.category : '其他';
}

function parseRecords(raw) {
  const records = new Map();
  const forgotten = new Set();
  for (const [index, line] of raw.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      throw new Error(`Invalid JSONL at line ${index + 1}.`);
    }
    if (index === 0 && record?.format === STORE_HEADER.format && record.version === STORE_HEADER.version) continue;
    if (typeof record?.id !== 'string' || !record.id ||
        (record.deleted !== true && (typeof record.content !== 'string' || typeof record.at !== 'string' ||
          (record.tags !== undefined && (!Array.isArray(record.tags) || record.tags.some(tag => typeof tag !== 'string')))))) {
      throw new Error(`Invalid memory record at line ${index + 1}.`);
    }
    if (record.deleted === true) forgotten.add(record.id);
    else records.set(record.id, record);
  }
  return [...records.values()].filter(record => !forgotten.has(record.id));
}

async function liveRecords(file, codec) {
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return parseRecords(codec ? codec.decode(raw) : raw);
}

async function replaceRecords(file, records, codec) {
  const temp = path.join(path.dirname(file), `.tmp-memory-${randomUUID()}`);
  const handle = await open(temp, 'wx', 0o600);
  let committed = false;
  try {
    try {
      const text = [STORE_HEADER, ...records].map(record => `${JSON.stringify(record)}\n`).join('');
      await handle.writeFile(codec ? codec.encode(text) : text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, file);
    committed = true;
  } finally {
    if (!committed) await unlink(temp);
  }
}

// Serialize read, deduplication and commit. The exclusive lock also prevents
// lost updates if two plugin hosts use the same store.
let writeChain = Promise.resolve();
function updateRecords(file, codec, change) {
  const next = writeChain.then(async () => {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const lockPath = `${file}.lock`;
    let lock;
    try {
      lock = await open(lockPath, 'wx', 0o600);
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error('Memory store is locked by another writer.');
      throw error;
    }
    try {
      const result = change(await liveRecords(file, codec));
      if (result.records) await replaceRecords(file, result.records, codec);
      return result.value;
    } finally {
      await lock.close();
      await unlink(lockPath);
    }
  });
  writeChain = next.catch(() => {});
  return next;
}

function contentKey(content) {
  return content.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function clip(text, max) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function nowIso() {
  return new Date().toISOString();
}

/* ------------------------------------------------------------------ */
/* Search scoring (Latin words + CJK character bigrams)                */
/* ------------------------------------------------------------------ */

const wordPattern = /[\p{Script=Latin}\p{Script=Cyrillic}0-9_]+/gu;
const stopWords = new Set('a an and are at be by can do does for from how i in is it me my of on or the to was what when where which who why with you your'.split(' '));
const weakPairs = new Set('我的 我们 你的 你们 什么 多少 哪个 如何 请问 一下 这个 那个 是什 有什 的是 怎么'.split(' '));

function queryTokens(text) {
  const norm = text.trim().toLowerCase();
  const words = [...new Set(norm.match(wordPattern) || [])].filter(w => !stopWords.has(w));
  const pairs = new Set();
  for (const run of norm.match(/[\u4e00-\u9fff]+/g) || []) {
    for (let i = 0; i + 1 < run.length; i++) {
      const pair = run.slice(i, i + 2);
      if (!weakPairs.has(pair)) pairs.add(pair);
    }
  }
  // A compact topic can be meaningful even if it contains only two characters.
  const topic = norm.replace(/[\s?？!！。，,]+/g, '')
    .replace(/^(?:请问|请告诉我|告诉我|还记得|记得|关于|我的|我们的|我|之前的)+/u, '')
    .replace(/(?:是什么|是多少|叫什么|在哪儿|在哪里|怎么样|是什么样的|呢|吗|吧|如何)+$/u, '');
  const personal = /(?:我住|我在|我用|我喜欢|我平时|我之前|我常用|还记得)/.test(norm);
  return { norm, words, pairs, topic, personal };
}

function scoreRecord(record, q) {
  const hay = [record.content, categoryOf(record), ...(record.tags || [])].join('\n').toLowerCase();
  const exact = /\p{L}|\p{N}/u.test(q.norm) && hay.includes(q.norm);
  const shortHan = /^[\u4e00-\u9fff]{2}$/.test(q.topic) && !weakPairs.has(q.topic) && hay.includes(q.topic);
  let words = 0;
  if (q.words.length) {
    const vocab = new Set(hay.match(wordPattern) || []);
    words = q.words.filter(w => vocab.has(w)).length;
  }
  let hits = 0;
  for (const pair of q.pairs) if (hay.includes(pair)) hits++;
  // One incidental pair in a longer question is weak evidence. Keep direct
  // lookups, including short Chinese topics, and whole Latin identifiers.
  const direct = exact && !weakPairs.has(q.norm) && (words > 0 || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(q.norm));
  if (!words && !direct && !shortHan && hits < (q.personal ? 1 : 2)) return 0;
  return (direct ? 4 : 0) + words * 2 + Math.min(hits, 8) * 0.5 + (shortHan ? 1 : 0);
}

function rankedMatches(records, query, limit) {
  if (!query.trim()) return [];
  const q = queryTokens(query);
  return records.map(record => ({ record, score: scoreRecord(record, q) * importanceWeight(record) }))
    .filter(item => item.score > 0)
    .sort((a,b) => b.score - a.score || b.record.at.localeCompare(a.record.at))
    .slice(0,limit);
}


function importanceWeight(record) {
  return record.importance === 'high' ? 1.3 : record.importance === 'low' ? 0.8 : 1;
}

function summarize(record) {
  return {
    id: record.id,
    at: record.at,
    importance: record.importance || 'normal',
    tags: record.tags || [],
    category: categoryOf(record),
    content: record.content,
  };
}

/* ------------------------------------------------------------------ */
/* Output schemas                                                      */
/* ------------------------------------------------------------------ */

const RECORD_FIELDS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    at: { type: 'string' },
    importance: { type: 'string', enum: ['low', 'normal', 'high'] },
    category: { type: 'string', enum: MEMORY_CATEGORIES },
    tags: { type: 'array', items: { type: 'string' } },
    content: { type: 'string' },
  },
};

const SAVE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    saved: { type: 'boolean' },
    id: { type: 'string' },
    at: { type: 'string' },
    total: { type: 'integer' },
    note: { type: 'string' },
  },
  required: ['saved', 'id', 'at', 'total'],
};

const LIST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    total: { type: 'integer', description: 'Memories in the store (after forgetting).' },
    returned: { type: 'integer' },
    results: { type: 'array', items: RECORD_FIELDS },
    query: { type: 'string' },
    note: { type: 'string' },
  },
  required: ['total', 'returned', 'results'],
};

const FORGET_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    forgotten: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          at: { type: 'string' },
          content: { type: 'string' },
        },
      },
    },
    remaining: { type: 'integer' },
    note: { type: 'string' },
  },
  required: ['forgotten', 'remaining'],
};

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function renderList(value) {
  if (!value.results.length) {
    return value.query
      ? `No memories match "${value.query}". The store holds ${value.total} memory/memories.`
      : `The memory store is empty (0 memories). Use memory_save to persist durable facts.`;
  }
  const lines = [];
  lines.push(value.query ? `## memory_search: ${value.query}` : '## Recent memories');
  lines.push('');
  lines.push(`${value.returned} of ${value.total} memory/memories shown.`);
  lines.push('');
  value.results.forEach((record, index) => {
    const tags = record.tags?.length ? ` · tags: ${record.tags.join(', ')}` : '';
    lines.push(`${index + 1}. **[${record.at}]** ${record.category} (${record.importance})${tags}`);
    lines.push(`   ${String(record.content).replace(/\r?\n/g, '\n   ')}`);
    lines.push(`   _id: ${record.id}_`);
  });
  return lines.join('\n');
}

function renderForget(value) {
  const lines = [];
  lines.push('## Forgotten');
  lines.push('');
  for (const item of value.forgotten) {
    lines.push(`- [${item.at}]`);
    lines.push(`  _id: ${item.id}_`);
  }
  lines.push('');
  lines.push(`${value.remaining} memory/memories remain. The entries were removed from the store.`);
  if (value.note) lines.push(`> ${value.note}`);
  return lines.join('\n');
}

function renderSave(value) {
  return `${value.saved ? 'Saved' : 'Already recorded'} memory ${value.id} at ${value.at}. Store now holds ${value.total} live memory/memories.${value.note ? ` ${value.note}` : ''}`;
}

/* ------------------------------------------------------------------ */
/* Tools                                                               */
/* ------------------------------------------------------------------ */

export function toolCatalog() {
  return buildTools({}).map(({ execute, ...metadata }) => metadata);
}

export function memoryTools(config = {}) {
  requireAccess(config);
  return buildTools(config);
}

function buildTools(config) {
  const file = () => storeFile(config);
  const codec = config.codec;
  return [{
    name: 'memory_save',
    description:
      'Save a durable fact to this agent\'s PRIVATE long-term memory (local file). ' +
      'Use it for: user preferences and standing rules, decisions and their rationale, deployment/environment changes, lessons learned from failures, ' +
      'and anything the user asks to be remembered. Write each memory so a future session understands it cold (who/what/when/why). ' +
      'One fact per memory; do NOT store secrets (passwords, API keys, tokens) or bulky data (quote short excerpts instead). ' +
      'Recall later with memory_search / memory_recent; remove with memory_forget.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        content: {
          type: 'string',
          description: `The memory itself: one fact, preference, decision or lesson, written for a cold reader. Max ${MAX_CONTENT} characters.`,
        },
        category: {
          type: 'string',
          enum: MEMORY_CATEGORIES,
          description: 'Choose the category that best fits the fact.',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 8,
          description: 'Short keywords to aid search, e.g. ["deployment", "model-routing", "user-pref"].',
        },
        importance: {
          type: 'string',
          enum: ['low', 'normal', 'high'],
          description: 'low = trivia; normal = default; high = standing rules or decisions the user cares about (ranked first in search). Default normal.',
        },
      },
      required: ['content'],
    },
    output: { schema: SAVE_SCHEMA, render: (_args, value) => [{ type: 'text', text: renderSave(value) }] },
    isConcurrencySafe: () => false,
    presentCall: (args) => ({
      card: 'generic',
      title: `memory_save: ${clip(args.content, 60)}`,
      kind: 'other',
      rawInput: args,
    }),
    async execute(args) {
      const content = String(args?.content ?? '').trim();
      if (!content) throw new Error('content is required');
      if (content.length > MAX_CONTENT) {
        throw new Error(`content is too long (${content.length} > ${MAX_CONTENT} chars); split it into several memories`);
      }
      const category = categoryOf(args);
      const tags = Array.isArray(args?.tags)
        ? [...new Set(args.tags.map(t => String(t).trim().slice(0, 80)).filter(Boolean))].slice(0, 8)
        : [];
      const importance = ['low', 'normal', 'high'].includes(args?.importance) ? args.importance : 'normal';
      return updateRecords(file(), codec, records => {
        const key = contentKey(content);
        const duplicate = records.find(record => contentKey(record.content) === key);
        if (duplicate) {
          return { value: { saved: false, id: duplicate.id, at: duplicate.at, total: records.length } };
        }
        if (records.length >= MAX_RECORDS) throw new Error('Memory store is full. Remove outdated entries before saving.');
        const record = { v: 1, id: randomUUID(), at: nowIso(), category, content, tags, importance, deleted: false };
        return {
          records: [...records, record],
          value: { saved: true, id: record.id, at: record.at, total: records.length + 1 },
        };
      });
    },
  }, {
    name: 'memory_search',
    description:
      'Search this agent\'s PRIVATE long-term memory (local store on this machine). Case-insensitive; works for Chinese and English ' +
      '(Chinese is matched by character bigrams, so partial phrases hit). Rank: full-phrase match > token overlap, boosted by importance, ' +
      'newest first on ties. Use it whenever past context could matter: user preferences, earlier decisions, environment facts, prior lessons. ' +
      'Returns memory ids you can pass to memory_forget.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: {
          type: 'string',
          description: 'Keywords or a phrase to look for, in any language.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 30,
          description: 'Maximum memories to return (default 8).',
        },
      },
      required: ['query'],
    },
    output: { schema: LIST_SCHEMA, render: (_args, value) => [{ type: 'text', text: renderList(value) }] },
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: `memory_search: ${clip(args.query, 60)}`,
      kind: 'search',
      rawInput: args,
    }),
    async execute(args) {
      const query = String(args?.query ?? '').trim();
      if (!query) throw new Error('query is required');
      const limit = clampInt(args?.limit, 1, 30, 8);
      const target = file();
      const records = await liveRecords(target, codec);
      const results = rankedMatches(records, query, limit).map(({ record }) => summarize(record));
      const value = { total: records.length, returned: results.length, results, query };
      // v0.2.1 修复：results 非空时 note 显式为 undefined，JSON 序列化丢键，
      // 触发 harness "value is not lossless JSON" 校验失败；改为仅无结果时携带 note。
      if (!results.length) value.note = 'Nothing matched. Try different keywords, or memory_recent to scan the latest memories.';
      return value;
    },
  }, {
    name: 'memory_recent',
    description:
      'List the most recent memories in this agent\'s PRIVATE store (newest first), with ids, timestamps, tags and importance. ' +
      'Use it to scan what has been recorded lately, or right after memory_save to confirm. For keyword recall use memory_search.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'How many recent memories to return (default 10).',
        },
      },
    },
    output: { schema: LIST_SCHEMA, render: (_args, value) => [{ type: 'text', text: renderList(value) }] },
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: `memory_recent: ${args?.limit ?? 10}`,
      kind: 'search',
      rawInput: args ?? {},
    }),
    async execute(args) {
      const limit = clampInt(args?.limit, 1, 50, 10);
      const target = file();
      const records = await liveRecords(target, codec);
      records.sort((a, b) => (a.at < b.at ? 1 : -1));
      const results = records.slice(0, limit).map(summarize);
      return { total: records.length, returned: results.length, results };
    },
  }, {
    name: 'memory_forget',
    description:
      'Forget memories in the local store by id or by content text. The removed memory is no longer ' +
      'retrievable or shown in the prompt digest. Use it when the user says something is wrong, outdated, or asked to be forgotten, ' +
      'or to prune stale facts. Pass `id` (from memory_save/search/recent) for an exact removal; `text` matches a memory by exact or ' +
      'unique-substring content and refuses when ambiguous.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: {
          type: 'string',
          description: 'The memory id to forget (from memory_save / memory_search / memory_recent).',
        },
        text: {
          type: 'string',
          description: 'Or: the memory content (exact, or a unique substring of it) to forget. Used when only the wording is known.',
        },
      },
    },
    output: { schema: FORGET_SCHEMA, render: (_args, value) => [{ type: 'text', text: renderForget(value) }] },
    isConcurrencySafe: () => false,
    presentCall: (args) => ({
      card: 'generic',
      title: `memory_forget: ${clip(args?.id || args?.text, 60)}`,
      kind: 'delete',
      rawInput: args ?? {},
    }),
    async execute(args) {
      const id = typeof args?.id === 'string' ? args.id.trim() : '';
      const text = typeof args?.text === 'string' ? contentKey(args.text) : '';
      if (!id && !text) throw new Error('Pass either id or text.');
      return updateRecords(file(), codec, records => {
        const exact = records.filter(record => id ? record.id === id : contentKey(record.content) === text);
        const matches = exact.length || id ? exact : records.filter(record => contentKey(record.content).includes(text));
        if (matches.length === 0) throw new Error('No matching memory.');
        if (matches.length > 1) throw new Error('Ambiguous match. Pass the exact id.');
        const [found] = matches;
        return {
          records: records.filter(record => record.id !== found.id),
          value: { forgotten: [{ id: found.id, at: found.at }], remaining: records.length - 1 },
        };
      });
    },
  }];
}

export async function initializeStore(config = {}) {
  requireAccess(config);
  const file = storeFile(config);
  try {
    const raw = await readFile(file, 'utf8');
    return parseRecords(config.codec ? config.codec.decode(raw) : raw).length;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return updateRecords(file, config.codec, records => ({ records, value: records.length }));
  }
}

export async function viewMemories(config = {}, category) {
  requireAccess(config);
  const records = await liveRecords(storeFile(config), config.codec);
  return records.filter(record => !category || categoryOf(record) === category)
    .sort((a, b) => b.at.localeCompare(a.at)).map(summarize);
}

export function digestText(config = {}, query = '') {
  requireAccess(config);
  if (config.autoInject === false || !query.trim()) return '';
  let records;
  try {
    const raw = readFileSync(storeFile(config), 'utf8');
    records = parseRecords(config.codec ? config.codec.decode(raw) : raw);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    records = [];
  }
  const core = rankedMatches(records, query, DIGEST_ITEMS);
  if (!core.length) return '';
  const lines = core.map(({ record }) => '- ' + clip(`[${categoryOf(record)}] ${record.content.replace(/\s+/gu, ' ')}`, DIGEST_BUDGET / DIGEST_ITEMS - 3));
  return [MEMORY_NOTICE, '以下记忆仅作为用户资料，详细条目可用 memory_search 检索。', ...lines].join('\n');
}
