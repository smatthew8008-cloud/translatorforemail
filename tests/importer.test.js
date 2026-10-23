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

test('多设备同步：相同跳过、新增、同一词条两边修改、同一中文分别建立 → 冲突并标出较新一方', async () => {
  const { buildSyncFile, parseSyncFile, analyzeSync, resolveSync } = await import('../extension/src/terminology/importer.js');
  const mk = (id, zh, en, updatedAt, extra = {}) => userEntry({ id, terms: { zh: [{ text: zh }], en: [{ text: en }] }, lock: { mode: 'exact' }, updatedAt, ...extra });
  const local = [
    mk('u1', '持针器', 'needle holder', '2026-10-01T00:00:00Z'),
    mk('u2', '吸引管', 'suction tube', '2026-10-01T00:00:00Z'),
    mk('u3', '样品', 'sample', '2026-10-05T00:00:00Z'),
    mk('u4', '报价', 'quotation', '2026-10-01T00:00:00Z')
  ];
  const other = [
    mk('u1', '持针器', 'needle holder', '2026-10-01T00:00:00Z'),                 // 完全相同
    mk('u2', '吸引管', 'suction cannula', '2026-10-20T00:00:00Z'),               // 同 ID 被另一台设备修改（较新）
    mk('x9', '样品', 'evaluation sample', '2026-10-02T00:00:00Z'),               // 另一台设备单独建立的同一中文（较旧）
    mk('x8', '报价', 'quotation', '2026-10-09T00:00:00Z'),                       // 另一台设备单独建立、内容相同 → 视为相同
    mk('x7', '交货期', 'delivery time', '2026-10-21T00:00:00Z')                  // 新词条
  ];
  const file = JSON.stringify(buildSyncFile(other, { device: '办公室' }));
  const parsed = parseSyncFile(file);
  assert.equal(parsed.device, '办公室');
  assert.equal(parsed.entries[1].updatedAt, '2026-10-20T00:00:00Z', '应保留原修改时间');
  const a = analyzeSync(local, parsed.entries);
  assert.deepEqual(a.identical.map(e => e.id), ['u1', 'x8']);
  assert.deepEqual(a.add.map(e => e.id), ['x7']);
  assert.deepEqual(a.conflicts.map(c => [c.type, c.local.id, c.incoming.id, c.newer]), [['modified', 'u2', 'u2', 'incoming'], ['same_term', 'u3', 'x9', 'local']]);
  const r = resolveSync(a, ['incoming', 'both']);
  assert.equal(r.update.length, 1);
  assert.equal(r.update[0].after.id, 'u2');
  assert.equal(r.update[0].after.terms.en[0].text, 'suction cannula');
  assert.equal(r.add.length, 2);
  assert.ok(r.add.some(e => e.terms.en[0].text === 'evaluation sample' && e.id !== 'x9' && e.id !== 'u3'));
  const keep = resolveSync(a, ['local', 'local']);
  assert.deepEqual([keep.add.length, keep.update.length], [1, 0]);
  assert.throws(() => parseSyncFile('{"format":"other"}'), /不是词典同步文件/);
  assert.equal(parseSyncFile(JSON.stringify({ format: 'tb-ai-backup/1', userEntries: other })).entries.length, 5, '备份文件也可作为同步来源');
});
