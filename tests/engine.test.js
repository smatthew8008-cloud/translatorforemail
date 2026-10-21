import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeIndex, userEntry, LOCKED_PRODUCT } from './helpers.js';
import { TIER } from '../extension/src/terminology/engine.js';
import { normalizeEntry } from '../extension/src/terminology/model.js';
import { normLatin, foldGermanDigraphs } from '../extension/src/lib/normalize.js';

test('中文最长匹配：胸骨牵开器优先于更短的词', () => {
  const idx = makeIndex();
  const occ = idx.detect('请报价胸骨牵开器和持针器各10把', 'zh', { targetLang: 'en' });
  assert.deepEqual(occ.map(o => o.text), ['报价', '胸骨牵开器', '持针器']);
  assert.equal(occ[1].start, 3);
});

test('A04 用户锁定中文词直接引用英/德固定译法', () => {
  const idx = makeIndex([LOCKED_PRODUCT()]);
  for (const [lang, expected] of [['en', 'XH-Sternal Retractor Pro'], ['de', 'XH-Sternumspreizer Pro']]) {
    const [occ] = idx.detect('星河胸骨牵开器', 'zh', { targetLang: lang });
    assert.equal(occ.decision.type, 'locked');
    assert.equal(occ.decision.targetText, expected);
    assert.equal(occ.candidates[0].tier, TIER.GLOBAL_LOCK);
  }
});

test('A05 一词多义：未选择时为 ambiguous，选择后采用', () => {
  const idx = makeIndex();
  const [occ] = idx.detect('需要剥离子', 'zh', { targetLang: 'en' }).filter(o => o.text === '剥离子');
  assert.equal(occ.decision.type, 'ambiguous');
  assert.equal(occ.candidates.length, 2);
  const [chosen] = idx.detect('需要剥离子', 'zh', { targetLang: 'en', sessionChoices: { '剥离子': 'demo-102' } });
  assert.equal(chosen.decision.type, 'chosen');
  assert.equal(chosen.decision.targetText, 'nerve dissector');
});

test('A06 客户专用译法优先，其他客户不受影响', () => {
  const global = userEntry({ id: 'g1', terms: { zh: [{ text: '样品' }], en: [{ text: 'sample' }] }, lock: { mode: 'exact' } });
  const scoped = userEntry({ id: 's1', terms: { zh: [{ text: '样品' }], en: [{ text: 'evaluation unit' }] }, lock: { mode: 'exact' }, scope: { customers: ['ACME'] } });
  const idx = makeIndex([global, scoped]);
  const [a] = idx.detect('样品', 'zh', { targetLang: 'en', customer: 'ACME' });
  assert.equal(a.decision.targetText, 'evaluation unit');
  assert.equal(a.candidates[0].tier, TIER.SCOPED_LOCK);
  const [b] = idx.detect('样品', 'zh', { targetLang: 'en', customer: 'Other' });
  assert.equal(b.decision.targetText, 'sample');
  assert.ok(!b.candidates.some(c => c.entry.id === 's1'));
});

test('同级全局锁定冲突要求选择', () => {
  const a = userEntry({ id: 'c1', terms: { zh: [{ text: '吸引管' }], en: [{ text: 'suction tube' }] }, lock: { mode: 'exact' } });
  const b = userEntry({ id: 'c2', terms: { zh: [{ text: '吸引管' }], en: [{ text: 'suction cannula' }] }, lock: { mode: 'exact' } });
  const [occ] = makeIndex([a, b]).detect('吸引管', 'zh', { targetLang: 'en' });
  assert.equal(occ.decision.type, 'ambiguous');
});

test('缺少德文译法时提示，不用英文填充', () => {
  const e = userEntry({ id: 'n1', terms: { zh: [{ text: '星光吸引头' }], en: [{ text: 'Starlight Suction Tip' }] }, lock: { mode: 'exact' } });
  const [occ] = makeIndex([e]).detect('星光吸引头', 'zh', { targetLang: 'de' });
  assert.equal(occ.decision.type, 'missing_target');
  assert.equal(e.terms.de.length, 0);
});

test('A08 德语变音符：检索不丢字符，ae 转写可命中', () => {
  const idx = makeIndex();
  assert.equal(normLatin('Nadelhalter'), 'nadelhalter');
  assert.equal(foldGermanDigraphs(normLatin('Rippenspreizer')), 'rippenspreizer');
  const e = userEntry({ id: 'd1', terms: { de: [{ text: 'Gefäßklemme' }], zh: [{ text: '血管夹' }] } });
  const idx2 = makeIndex([e]);
  assert.equal(idx2.lookup('Gefaessklemme', { lang: 'de' })[0]?.entry.id, 'd1');
  assert.equal(idx2.lookup('gefäßklemme', { lang: 'de' })[0]?.entry.id, 'd1');
  assert.equal(e.terms.de[0].text, 'Gefäßklemme'); // 展示保留原始拼写
  assert.ok(idx.lookup('Sternum', { lang: 'de' }).some(c => c.entry.id === 'demo-008'));
});

test('英文按词界匹配，不把型号片段误作术语', () => {
  const idx = makeIndex();
  const occ = idx.detect('Please quote 20 needle holders and the forceps-set FS200', 'en', { targetLang: 'zh' });
  const texts = occ.map(o => o.text);
  assert.ok(texts.includes('forceps'));
  assert.ok(!texts.includes('FS200'));
});

test('模糊查询与前缀查询', () => {
  const idx = makeIndex();
  assert.equal(idx.lookup('needle holdr', { lang: 'en' })[0]?.entry.id, 'demo-002');
  assert.equal(idx.lookup('needle holdr', { lang: 'en' })[0]?.tier, TIER.FUZZY);
  assert.ok(idx.lookup('牵开', { lang: 'zh' }).some(c => c.entry.id === 'demo-008'));
  assert.equal(idx.lookup('不存在的词').length, 0);
});

test('非用户层词条不能锁定', () => {
  const { entry, problems } = normalizeEntry({ layer: 'source', terms: { en: ['x'] }, lock: { mode: 'exact' } });
  assert.equal(entry.lock.mode, 'none');
  assert.ok(problems.length);
});
