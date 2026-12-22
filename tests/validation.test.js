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

test('型号必须完整匹配', () => {
  for (const changed of ['A123', 'BA12', 'A12-3', 'A12/5', 'A12.1']) {
    assert.ok(checkFacts('型号A12', changed).some(i => i.type === 'code_missing'), changed);
  }
  assert.deepEqual(checkFacts('型号A12', 'Model A12.'), []);
});

test('小数尺寸允许单位前加空格，数值变更仍提示', () => {
  assert.deepEqual(checkFacts('长度2.5mm', 'Length 2.5 mm'), []);
  assert.deepEqual(checkFacts('长度2.5mm', 'Länge 2,5 mm', { targetLang: 'de' }), []);
  assert.ok(checkFacts('长度2.5mm', 'Length 3 mm').some(i => i.type === 'number_missing'));
});

test('报价保留金额与币种的对应关系，兼容德文日期和千位符', () => {
  const src = '2026年11月30日交货，1250.50欧元，运费20美元';
  const opts = { targetLang: 'de' };
  assert.deepEqual(checkFacts(src, 'Lieferung am 30.11.2026, EUR1.250,50, Versand 20USD', opts), []);
  const swapped = checkFacts(src, '30.11.2026, USD 1.250,50, EUR 20', opts);
  assert.equal(swapped.filter(i => i.type === 'price').length, 2);
});

test('尺寸、剂量及百分比与原数值配对', () => {
  assert.deepEqual(checkFacts('5毫米，10毫克，20％', '5 mm, 10mg, 20%'), []);
  assert.equal(checkFacts('5毫米，10毫克，20％', '10 mm, 5 mg, 20').filter(i => i.type === 'measurement').length, 3);
});

test('月日颠倒时即使数字集合不变也要提示', () => {
  const src = '2026年3月4日';
  assert.deepEqual(checkFacts(src, 'March 4, 2026'), []);
  assert.ok(checkFacts(src, 'April 3, 2026').some(i => i.type === 'date'));
  assert.ok(checkFacts(src, '03.04.2026', { targetLang: 'de' }).some(i => i.type === 'date'));
});

test('新增型号提示复核，回复可引用来信型号', () => {
  assert.ok(checkFacts('确认', 'Confirmed XH-002').some(i => i.type === 'code_added'));
  assert.deepEqual(checkFacts('确认', 'Confirmed XH-002', { reference: 'Order XH-002' }), []);
});
