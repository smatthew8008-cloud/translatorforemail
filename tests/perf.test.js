// 性能基准（Node 中）：Thunderbird 内的实测由 ui/selftest.js 完成并记录在验收报告中。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TermIndex } from '../extension/src/terminology/engine.js';
import { normalizeEntry } from '../extension/src/terminology/model.js';

function synthetic(n) {
  const syl = ['钳', '剪', '镊', '夹', '针', '管', '器', '刀', '板', '钩', '环', '套', '袋', '杯', '盘'];
  return Array.from({ length: n }, (_, i) => normalizeEntry({
    id: `p${i}`, layer: 'source', sourceId: 'perf', status: 'verified_source',
    terms: { zh: [{ text: `测${syl[i % 15]}${syl[(i * 7) % 15]}${i.toString(36)}` }], en: [{ text: `test instrument ${i.toString(36)}` }], de: [{ text: `Testinstrument ${i.toString(36)}` }] }
  }).entry);
}
const p95 = a => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)];

test('100k 词条：查询 P95 < 200 ms', () => {
  const entries = synthetic(100000);
  const idx = new TermIndex(entries);
  idx.lookup('预热');
  const t = { lookup: [], prefix: [], infix: [], fuzzy: [], detect: [] };
  for (let i = 0; i < 200; i++) {
    const e = entries[(i * 997) % entries.length];
    const time = (k, fn) => { const s = performance.now(); fn(); t[k].push(performance.now() - s); };
    time('lookup', () => idx.lookup(e.terms.zh[0].text));
    time('prefix', () => idx.lookup(e.terms.en[0].text.slice(0, 12), { lang: 'en' }));
    time('infix', () => idx.lookup('instrument 1', { lang: 'en' }));
    time('fuzzy', () => idx.lookup(e.terms.en[0].text.replace('instrument', 'instrumnet'), { lang: 'en' }));
    time('detect', () => idx.detect(`请报价${e.terms.zh[0].text}和持针器，交货期四周。`, 'zh'));
  }
  const r = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, +p95(v).toFixed(2)]));
  console.log('P95 ms', r);
  for (const [k, v] of Object.entries(r)) assert.ok(v < 200, `${k} P95 ${v} ms`);
});
