// Export measurements only. Never publish raw model responses or machine inventories.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const r = JSON.parse(readFileSync(process.argv[2], 'utf8'));
assert.equal(r.schema, 'qwen4-memory-benchmark/1');
assert.equal(r.syntheticDataOnly, true);
const { recall, unrelated } = r.retrieval;
const { fullHistory, memoryEnabled } = r.promptLoad.usage;
const { plainWrite, encryptedWrite, plainRead, encryptedRead, unlockExistingEncrypted } = r.encryptionOverhead;
const timings = {};
for (const [edition, { rows }] of Object.entries(r.ingestion)) {
  const attempts = rows.filter(x => Number.isFinite(x.extractionWriteMs));
  const ms = attempts.filter(x => x.newlySaved > 0 && !x.extractionFailed).map(x => x.extractionWriteMs);
  timings[edition] = {
    facts: rows.length, inline: rows.filter(x => x.changedMemoryInline).length,
    attempts: attempts.length, failures: attempts.filter(x => x.extractionFailed).length, saved: rows.reduce((n,x) => n+x.newlySaved,0),
    successfulPostReplyMs: ms,
    meanMs: ms.length ? +(ms.reduce((a,b) => a+b)/ms.length).toFixed(3) : null,
    maxMs: ms.length ? Math.max(...ms) : null
  };
}
assert.ok(recall.rows.every(x => x.newSessionHistoryLength === 0));
const count = (xs,prop) => xs.filter(x => x[prop]).length;
console.log(JSON.stringify({
  timings,
  related: { n: recall.rows.length, top1: count(recall.rows,'searchTop1Hit'),
    answerKeyword: count(recall.rows,'answerHit') },
  unrelated: { n: unrelated.rows.length, falseHits: count(unrelated.rows,'keywordSearchFalseHit'),
    injectedWithoutHit: count(unrelated.rows,'digestInjectedWhenNoKeywordHit'),
    mentions: count(unrelated.rows,'replyMentionsSyntheticMemory') },
  promptTokens: { history:fullHistory.prompt_tokens, digest:memoryEnabled.prompt_tokens,
    reductionPercent:+(100*(1-memoryEnabled.prompt_tokens/fullHistory.prompt_tokens)).toFixed(2) },
  ioMs:[plainWrite,encryptedWrite,plainRead,encryptedRead,unlockExistingEncrypted]
    .map(({n,avgMs}) => ({n,avgMs}))
}, null, 2));
