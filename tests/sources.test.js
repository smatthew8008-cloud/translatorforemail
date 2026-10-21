import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRecord, domainsFor, loadGerman } from '../tools/import-mesh.js';
import { domainsForCode } from '../tools/import-emdn.js';
import { parsePackage } from '../extension/src/terminology/importer.js';
import { TermIndex, decide } from '../extension/src/terminology/engine.js';
import { normalizeEntry } from '../extension/src/terminology/model.js';

const REC = ` DescriptorClass = "1">
  <DescriptorUI>D013523</DescriptorUI>
  <DescriptorName><String>Surgical Instruments</String></DescriptorName>
  <TreeNumberList><TreeNumber>E07.858.700</TreeNumber></TreeNumberList>
  <ConceptList>
   <Concept PreferredConceptYN="Y"><ConceptUI>M1</ConceptUI><ScopeNote>Hand-held tools &amp; implements.
   </ScopeNote><TermList>
     <Term ConceptPreferredTermYN="Y"><TermUI>T1</TermUI><String>Surgical Instruments</String></Term>
     <Term ConceptPreferredTermYN="N"><TermUI>T2</TermUI><String>Instruments, Surgical</String></Term>
     <Term ConceptPreferredTermYN="N"><TermUI>T3</TermUI><String>Surgical Instrument</String></Term>
   </TermList></Concept>
  </ConceptList>`;

test('MeSH 记录解析：去除倒装同义词，解码实体', () => {
  const r = parseRecord(REC);
  assert.equal(r.ui, 'D013523');
  assert.equal(r.name, 'Surgical Instruments');
  assert.deepEqual(r.synonyms, ['Surgical Instrument']);
  assert.equal(r.scope, 'Hand-held tools & implements.');
  assert.deepEqual(domainsFor(r.trees).domains, ['surgical_instruments']);
  assert.deepEqual(domainsFor(['C14.280']).domains, []);
});

test('德语 MeSH 映射：按列名读取，缺列时报错', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tbai-'));
  const f = join(dir, 'de.tsv');
  writeFileSync(f, 'DescriptorUI\tGerman\nD013523\tChirurgische Instrumente\nD013523\tOP-Instrumente\nbad\tx\n');
  const { map } = loadGerman(f);
  assert.deepEqual(map.get('D013523'), ['Chirurgische Instrumente', 'OP-Instrumente']);
  assert.throws(() => loadGerman(f, 'UI', 'Term'), /缺少列/);
});

test('EMDN 代码前缀映射', () => {
  assert.deepEqual(domainsForCode('L1101').domains, ['surgical_instruments', 'neurosurgery']);
  assert.deepEqual(domainsForCode('C0601').domains, ['cardiothoracic', 'disposables']);
  assert.equal(domainsForCode('W0101'), null);
});

test('器械分类名只作参考，不自动成为约束', () => {
  const cat = normalizeEntry({ id: 'emdn-L0801', layer: 'source', kind: 'category', status: 'verified_source', terms: { en: [{ text: 'RIB SPREADERS' }] } }).entry;
  const idx = new TermIndex([cat]);
  const [occ] = idx.detect('two rib spreaders', 'en', { targetLang: 'de' });
  assert.equal(occ.decision.type, 'reference');
  assert.equal(decide(occ.candidates, { targetLang: 'de', sessionChoices: { 'rib spreaders': 'emdn-L0801' } }, 'rib spreaders').type, 'missing_target');
});

// 真实数据包（由 tools/import-*.js 从已下载原始文件生成；未生成时跳过）。
for (const [file, minEntries] of [['data/build/mesh-2026-medtech.json', 1000], ['data/build/emdn-2026-medtech.json', 900]]) {
  test(`真实来源包可解析：${file}`, { skip: !existsSync(file) && '未生成' }, () => {
    const pkg = parsePackage(readFileSync(file, 'utf8'));
    assert.ok(pkg.entries.length >= minEntries, `${pkg.entries.length}`);
    assert.ok(pkg.source.attribution && pkg.source.rawSha256 && pkg.source.license);
    assert.ok(pkg.entries.every(e => e.layer === 'source' && e.lock.mode === 'none'));
  });
}

test('真实数据检索抽样（MeSH + EMDN）', { skip: !existsSync('data/build/mesh-2026-medtech.json') && '未生成' }, () => {
  const all = ['data/build/mesh-2026-medtech.json', 'data/build/emdn-2026-medtech.json']
    .filter(existsSync).flatMap(f => parsePackage(readFileSync(f, 'utf8')).entries);
  const idx = new TermIndex(all);
  const top = q => idx.lookup(q, { lang: 'en' })[0]?.entry;
  assert.equal(top('Surgical Instruments')?.terms.en[0].text, 'Surgical Instruments');
  assert.equal(top('Surgical Instruments')?.sourceRef, 'D013525'); // desc2026 实际 ID
  assert.ok(idx.lookup('retractor', { lang: 'en' }).length > 0);
  assert.ok(idx.lookup('Sutures', { lang: 'en' }).some(c => c.entry.sourceId === 'mesh-2026' || c.entry.sourceRef.startsWith('H')));
});
