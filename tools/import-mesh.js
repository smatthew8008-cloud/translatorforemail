// NLM MeSH 描述符 XML → 领域精选来源包（tb-ai-terms/1）。
// 只读取用户自行（或经许可）下载的官方原始文件；原始文件不修改、不入库、不打包。
// 用法：tools/node.sh tools/import-mesh.js data/raw/mesh/2026/desc2026.gz [--de 德语MeSH映射.tsv] [--out data/build/mesh-2026-medtech.json]

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { dirname, basename } from 'node:path';
import { parseCsv } from '../extension/src/lib/csv.js';

// 树号前缀 → 领域。按顺序匹配，记录在数据包中作为筛选依据。
// 树号已用 desc2026 实际数据核对（运行报告中的 heads 字段给出每个前缀对应的描述符名称）。
export const TREE_RULES = [
  ['E07.858', ['surgical_instruments']],             // Surgical Equipment（含 Surgical Instruments E07.858.700、Sutures、Sponges、Drapes）
  ['E07.252', ['disposables']],                      // Disposable Equipment
  ['E07.132', ['disposables']],                      // Catheters
  ['E07', ['general']],                              // Equipment and Supplies（其余）
  ['E04.100', ['cardiothoracic', 'procedure']],      // Cardiovascular Surgical Procedures
  ['E04.928', ['cardiothoracic', 'procedure']],      // Thoracic Surgical Procedures
  ['E04.525', ['neurosurgery', 'procedure']],        // Neurosurgical Procedures
  ['E04.494', ['neurosurgery', 'procedure']],        // Microsurgery
  ['E04.237', ['disposables', 'procedure']],         // Drainage（含 Suction）
  ['A07', ['anatomy', 'cardiothoracic']],            // Cardiovascular System
  ['A01.923.761', ['anatomy', 'cardiothoracic']],    // Thorax
  ['A02.835.232.570', ['anatomy', 'cardiothoracic']], // Thoracic skeleton（Ribs、Sternum）
  ['A04.411', ['anatomy', 'cardiothoracic']],        // Lung
  ['A04.716', ['anatomy', 'cardiothoracic']],        // Pleura
  ['A02.835.232.781', ['anatomy', 'neurosurgery']],  // Skull
  ['A08', ['anatomy', 'neurosurgery']]               // Nervous System
];

const decode = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const one = (xml, tag) => { const m = xml.match(new RegExp(`<${tag}>\\s*([\\s\\S]*?)\\s*</${tag}>`)); return m ? decode(m[1].trim()) : ''; };
const all = (xml, re) => [...xml.matchAll(re)].map(m => decode(m[1].trim()));

export function domainsFor(trees) {
  const out = new Set();
  const matched = [];
  for (const t of trees) {
    for (const [prefix, doms] of TREE_RULES) {
      if (t === prefix || t.startsWith(prefix + '.')) { doms.forEach(d => out.add(d)); matched.push(prefix); break; }
    }
  }
  return { domains: [...out], matched: [...new Set(matched)] };
}

// 倒装形式（“Instruments, Surgical”）作为检索噪声去掉，保留正常语序。
const isInverted = s => /^[^,]+, [^,]+$/.test(s) && !/\d/.test(s);

export function parseRecord(rec) {
  const ui = one(rec, 'DescriptorUI');
  const name = one(rec.match(/<DescriptorName>[\s\S]*?<\/DescriptorName>/)?.[0] ?? '', 'String');
  const trees = all(rec, /<TreeNumber>([^<]+)<\/TreeNumber>/g);
  const concepts = [...rec.matchAll(/<Concept PreferredConceptYN="([YN])">([\s\S]*?)<\/Concept>/g)];
  const synonyms = [];
  let scope = '';
  for (const [, pref, c] of concepts) {
    if (pref === 'Y') scope = one(c, 'ScopeNote');
    for (const t of all(c, /<Term [^>]*>[\s\S]*?<String>([^<]+)<\/String>/g)) {
      if (t !== name && !isInverted(t) && !synonyms.includes(t)) synonyms.push(t);
    }
  }
  return { ui, name, trees, synonyms: synonyms.slice(0, 12), scope: scope.replace(/\s+/g, ' ').slice(0, 400) };
}

// 德语 MeSH 映射：TSV/CSV，需含描述符 ID 列与德语词列（列名可用 --de-ui-col / --de-term-col 指定）。
// 真实文件格式需在下载后核实，本函数只做列映射，不猜测语义。
export function loadGerman(path, uiCol = 'DescriptorUI', termCol = 'German') {
  const text = readFileSync(path, 'utf8');
  const rows = parseCsv(text);
  const header = rows[0].map(h => h.trim());
  const ui = header.indexOf(uiCol), term = header.indexOf(termCol);
  if (ui < 0 || term < 0) throw new Error(`德语映射文件缺少列 ${uiCol} / ${termCol}，实际列：${header.join(', ')}`);
  const map = new Map();
  for (const r of rows.slice(1)) {
    const id = (r[ui] || '').trim(), t = (r[term] || '').trim();
    if (!/^D\d{6,9}$/.test(id) || !t) continue;
    if (!map.has(id)) map.set(id, []);
    if (!map.get(id).includes(t)) map.get(id).push(t);
  }
  return { map, sha256: createHash('sha256').update(text).digest('hex'), file: basename(path) };
}

function main() {
  const args = process.argv.slice(2);
  const input = args.find(a => !a.startsWith('--') && !/^--/.test(args[args.indexOf(a) - 1] || ''));
  const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  if (!input) { console.error('用法：import-mesh.js <desc20XX.gz|.xml> [--de file.tsv] [--out path]'); process.exit(1); }
  const raw = readFileSync(input);
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const xml = (input.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8');
  const year = (basename(input).match(/(\d{4})/) || [])[1] || 'unknown';
  const german = opt('--de') ? loadGerman(opt('--de'), opt('--de-ui-col') || 'DescriptorUI', opt('--de-term-col') || 'German') : null;

  const entries = [];
  const byRule = {};
  const heads = {};
  let total = 0;
  for (const rec of xml.split('<DescriptorRecord ').slice(1)) {
    total++;
    const r = parseRecord(rec);
    for (const [prefix] of TREE_RULES) if (r.trees.includes(prefix)) heads[prefix] = r.name;
    const { domains, matched } = domainsFor(r.trees);
    if (!domains.length) continue;
    matched.forEach(p => { byRule[p] = (byRule[p] || 0) + 1; });
    const de = german?.map.get(r.ui) || [];
    entries.push({
      id: `mesh-${r.ui}`,
      layer: 'source',
      sourceRef: r.ui,
      status: 'verified_source',
      domains,
      terms: {
        zh: [],
        en: [{ text: r.name, type: 'preferred' }, ...r.synonyms.map(text => ({ text, type: 'synonym' }))],
        de: de.map((text, i) => ({ text, type: i ? 'synonym' : 'preferred' }))
      },
      definition: r.scope ? { en: r.scope } : {},
      notes: `MeSH tree: ${r.trees.join(', ')}`,
      provenance: { method: `mesh-xml-import${german ? '+de-mapping' : ''}`, date: new Date().toISOString().slice(0, 10) }
    });
  }

  const registry = JSON.parse(readFileSync(new URL('../extension/data/sources.json', import.meta.url), 'utf8'));
  const reg = registry.sources.find(s => s.id === 'mesh-2026');
  const regDe = registry.sources.find(s => s.id === 'mesh-de');
  const pkg = {
    format: 'tb-ai-terms/1',
    source: {
      id: `mesh-${year}`,
      registryId: 'mesh-2026',
      name: `NLM MeSH ${year} – 医疗器械相关子集${german ? ' + 德语 MeSH' : ''}`,
      version: `desc${year}`,
      rawFile: basename(input), rawSha256: sha256,
      generatedAt: new Date().toISOString(),
      selection: { method: 'MeSH 树号前缀筛选', rules: TREE_RULES.map(([p, d]) => ({ prefix: p, head: heads[p] || '(未找到)', domains: d })), totalDescriptors: total },
      attribution: reg.attribution + (german ? ` German terms: ${regDe.attribution}` : ''),
      license: german ? Object.fromEntries(Object.keys(reg.license).map(k => [k, worse(reg.license[k], regDe.license[k])])) : reg.license,
      german: german ? { file: german.file, sha256: german.sha256, mapped: entries.filter(e => e.terms.de.length).length } : null,
      modifications: '按树号筛选子集；去除倒装同义词；ScopeNote 截断至 400 字符；未修改名称本身。'
    },
    entries
  };
  const out = opt('--out') || `data/build/mesh-${year}-medtech.json`;
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(pkg));
  const report = { out, rawFile: input, rawSha256: sha256, totalDescriptors: total, selected: entries.length, byRule, heads, german: pkg.source.german };
  mkdirSync('data/manifests', { recursive: true });
  writeFileSync(`data/manifests/mesh-${year}-import-report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

const ORDER = ['not_allowed', 'unconfirmed', 'conditional', 'allowed'];
function worse(a, b) {
  if (!a) return b; if (!b) return a;
  return ORDER.indexOf(a.status) <= ORDER.indexOf(b.status) ? a : b;
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) main();
