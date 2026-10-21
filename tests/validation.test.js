import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeIndex, userEntry, LOCKED_PRODUCT } from './helpers.js';
import { buildConstraints, protectSource, restorePlaceholders, checkTerms, isNegated } from '../extension/src/validation/terms.js';
import { checkFacts, extractCodes, extractNumbers } from '../extension/src/validation/facts.js';

function constraintsFor(text, targetLang, extra = []) {
  const idx = makeIndex(extra);
  const occ = idx.detect(text, 'zh', { targetLang });
  return buildConstraints(occ, { sourceText: text, sourceLang: 'zh', targetLang, entryLookup: id => idx.entries.get(id) });
}

test('A07 模型改写锁定名称 → 阻止应用', () => {
  const { constraints } = constraintsFor('星河胸骨牵开器两套', 'en', [LOCKED_PRODUCT()]);
  const ok = checkTerms('Two sets of XH-Sternal Retractor Pro.', constraints, 'en');
  assert.equal(ok.filter(i => i.severity === 'error').length, 0);
  const altered = checkTerms('Two sets of XH-sternal retractor pro.', constraints, 'en');
  assert.equal(altered[0].type, 'lock_altered');
  const missing = checkTerms('Two sets of sternal retractors.', constraints, 'en');
  assert.equal(missing[0].type, 'lock_missing');
});

test('出现次数不足判为缺失；词出现在别的词内部不算命中', () => {
  const e = userEntry({ id: 'k1', terms: { zh: [{ text: '阻断钳' }], de: [{ text: 'Klemme' }] }, lock: { mode: 'exact' } });
  const { constraints } = constraintsFor('阻断钳和阻断钳', 'de', [e]);
  assert.equal(constraints[0].count, 2);
  const issues = checkTerms('Eine Klemme und eine Gefäßklemme.', constraints, 'de');
  assert.equal(issues[0].type, 'lock_missing');
});

test('approved_variants 允许批准的复数形式', () => {
  const e = userEntry({ id: 'v1', terms: { zh: [{ text: '持针钳' }], en: [{ text: 'needle driver' }] },
    lock: { mode: 'approved_variants', variants: { en: ['needle drivers'] } } });
  const { constraints } = constraintsFor('持针钳', 'en', [e]);
  assert.equal(checkTerms('We need needle drivers.', constraints, 'en').length, 0);
  assert.equal(checkTerms('We need Needle Drivers.', constraints, 'en')[0].severity, 'error');
});

test('禁用译法被检测', () => {
  const e = userEntry({ id: 'f1', terms: { zh: [{ text: '吸引头' }], en: [{ text: 'suction tip' }] },
    lock: { mode: 'exact' }, forbidden: { en: ['sucker'] } });
  const { constraints } = constraintsFor('吸引头', 'en', [e]);
  const issues = checkTerms('The suction tip (sucker) is ready.', constraints, 'en');
  assert.ok(issues.some(i => i.type === 'forbidden'));
});

test('否定语境：非无菌 vs 无菌', () => {
  assert.equal(isNegated('产品为非无菌', 4, 'zh'), true);
  assert.equal(isNegated('产品为无菌', 3, 'zh'), false);
  assert.equal(isNegated('The product is non-sterile', 19, 'en'), true);
  const { constraints } = constraintsFor('该批次为非无菌产品', 'en');
  const c = constraints.find(x => x.target === 'sterile');
  assert.equal(c.negatedCount, 1);
  const issues = checkTerms('This batch is sterile.', constraints, 'en');
  assert.ok(issues.some(i => i.type === 'negation'));
  assert.ok(!checkTerms('This batch is non-sterile.', constraints, 'en').some(i => i.type === 'negation'));
});

test('占位符保护与还原', () => {
  const { constraints } = constraintsFor('星河胸骨牵开器报价，星河胸骨牵开器样品', 'en', [LOCKED_PRODUCT()]);
  const p = protectSource('星河胸骨牵开器报价，星河胸骨牵开器样品', constraints);
  assert.equal(p.text, '⟦T1⟧报价，⟦T1⟧样品');
  const ok = restorePlaceholders('Quote for ⟦T1⟧ and sample of ⟦T1⟧.', p.tokens);
  assert.equal(ok.text, 'Quote for XH-Sternal Retractor Pro and sample of XH-Sternal Retractor Pro.');
  assert.equal(ok.issues.length, 0);
  assert.equal(restorePlaceholders('Quote for ⟦T1⟧.', p.tokens).issues[0].type, 'placeholder');
  assert.equal(restorePlaceholders('⟦T1⟧ ⟦T1⟧ ⟦T9⟧', p.tokens).issues[0].type, 'placeholder');
});

test('A10 型号、数字、价格、日期保留', () => {
  assert.deepEqual(extractCodes('型号 XH-200/5 共 3个，REF A12'), ['XH-200/5', 'A12']);
  assert.deepEqual(extractNumbers('October 21, 2026', 'en'), [10, 21, 2026]);
  assert.deepEqual(extractNumbers('1.250,50 EUR', 'de'), [1250.5]);
  assert.deepEqual(extractNumbers('1,250.50 EUR', 'en'), [1250.5]);
  assert.deepEqual(extractNumbers('数量2万件', 'zh'), [20000]);
  const src = '型号 XH-200 共 50 把，单价 12.5 欧元，2026年11月30日前交货';
  const good = 'Model XH-200, 50 pcs, unit price EUR 12.50, delivery by November 30, 2026.';
  assert.equal(checkFacts(src, good, { sourceLang: 'zh', targetLang: 'en' }).length, 0);
  const bad = 'Model XH-201, 60 pcs, unit price USD 12.50, delivery by November 30, 2026.';
  const types = checkFacts(src, bad, { sourceLang: 'zh', targetLang: 'en' }).map(i => i.type);
  for (const t of ['code_missing', 'number_missing', 'number_added', 'currency', 'currency_added']) assert.ok(types.includes(t), t);
});

test('回复时来信中的数字可引用，不算新增事实', () => {
  const issues = checkFacts('同意', 'We confirm order 4711.', { sourceLang: 'zh', targetLang: 'en', reference: 'Our order 4711' });
  assert.equal(issues.length, 0);
});
