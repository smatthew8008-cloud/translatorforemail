import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parsePackage, diffSource, userEntriesFromCsv, previewUserImport, entriesToCsv, filterExportable } from '../extension/src/terminology/importer.js';
import { parseCsv, guardFormula } from '../extension/src/lib/csv.js';
import { userEntry } from './helpers.js';

const demoText = readFileSync(new URL('../extension/data/demo-terms.json', import.meta.url), 'utf8');

test('来源包解析：强制来源层、禁止锁定', () => {
  const pkg = JSON.parse(demoText);
  pkg.entries[0].layer = 'user';
  pkg.entries[0].lock = { mode: 'exact' };
  const r = parsePackage(JSON.stringify(pkg));
  assert.equal(r.entries[0].layer, 'source');
  assert.equal(r.entries[0].lock.mode, 'none');
  assert.equal(r.stats.trilingual, r.entries.length);
  assert.throws(() => parsePackage('{"format":"x"}'), /不支持/);
  assert.throws(() => parsePackage(JSON.stringify({ ...pkg, source: { id: 'user' } })), /不能为 user/);
});

test('A15 来源差异：新增/修改/删除', () => {
  const a = parsePackage(demoText).entries;
  const b = a.slice(1).map(e => ({ ...e }));
  b[0] = { ...b[0], terms: { ...b[0].terms, en: [{ text: 'changed', type: 'preferred' }] } };
  const d = diffSource(a, b);
  assert.equal(d.removed.length, 1);
  assert.equal(d.updated.length, 1);
  assert.equal(d.unchanged.length, a.length - 2);
});

test('A14 CSV 导入：重复、冲突、缺译文、乱码、公式注入', () => {
  const csv = [
    'zh,en,de,domain,product_scope,customer_scope,lock_mode,status,source,notes',
    '持针器,needle holder,Nadelhalter,surgical_instruments,,,exact,approved,产品目录,',
    '持针器,needle driver,,surgical_instruments,,,exact,approved,,与已有译法冲突',
    '吸引头|吸头,suction tip,,,,,bogus,approved,,缺德文',
    ',,,,,,,,,',
    'æ¸©åº¦æ,abc,,,,,none,pending,,',
    '"=HYPERLINK(""x"")",formula,,,,,none,pending,,'
  ].join('\n');
  const { entries, problems } = userEntriesFromCsv(csv);
  assert.equal(entries.length, 5);
  assert.ok(problems.some(p => /lock_mode/.test(p)));
  assert.ok(problems.some(p => /编码/.test(p)));
  assert.equal(entries[2].terms.zh[1].type, 'synonym');
  assert.equal(entries[2].terms.de.length, 0);

  const existing = [userEntry({ id: 'e1', terms: { zh: [{ text: '持针器' }], en: [{ text: 'needle holder' }], de: [{ text: 'Nadelhalter' }] } })];
  const p = previewUserImport(existing, entries);
  assert.equal(p.duplicates.length, 1);
  assert.equal(p.conflicts.length, 1);
  assert.equal(p.add.length, 3);
  const pu = previewUserImport(existing, entries, { onDuplicate: 'update' });
  assert.equal(pu.update[0].after.id, 'e1');

  const out = entriesToCsv(entries);
  assert.ok(out.includes(`'=HYPERLINK`));
  assert.equal(guardFormula('@SUM(1)'), `'@SUM(1)`);
  const back = parseCsv(out);
  assert.equal(back[1][0], '持针器');
});

test('A16 导出按许可过滤来源数据', () => {
  const entries = [userEntry({ id: 'u1', terms: { zh: [{ text: 'a' }] } }), { id: 's1', layer: 'source', sourceId: 'mesh-2026' }, { id: 's2', layer: 'source', sourceId: 'demo' }];
  const r = filterExportable(entries, [{ id: 'mesh-2026', license: { redistribution: 'conditional' } }, { id: 'demo', license: { redistribution: 'allowed' } }]);
  assert.deepEqual(r.kept.map(e => e.id), ['u1', 's2']);
  assert.deepEqual(r.excluded, [{ sourceId: 'mesh-2026', count: 1 }]);
});

test('示例 CSV 可无问题导入，客户作用域与变体正确', () => {
  const { entries, problems } = userEntriesFromCsv(readFileSync(new URL('../data/samples/my-dictionary-sample.csv', import.meta.url), 'utf8'));
  assert.deepEqual(problems, []);
  assert.equal(entries.length, 4);
  assert.equal(entries[1].lock.mode, 'approved_variants');
  assert.equal(entries[3].layer, 'scoped');
  assert.deepEqual(entries[3].scope.customers, ['示例客户GmbH']);
});
