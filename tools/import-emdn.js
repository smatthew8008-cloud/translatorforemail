// 欧盟 EMDN XLSX → 领域精选来源包（tb-ai-terms/1）。分类名作为“category”类词条：仅供查询参考，不自动成为翻译约束。
// 用法：tools/node.sh tools/import-emdn.js data/raw/emdn/2026/EMDN_v2026_EN.xlsx [--out data/build/emdn-2026-medtech.json]

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, basename } from 'node:path';
import { readSheet } from './xlsx.js';

// 代码前缀 → 领域（按顺序匹配，越具体越靠前）。
export const CODE_RULES = [
  ['L07', ['surgical_instruments', 'cardiothoracic']],
  ['L08', ['surgical_instruments', 'cardiothoracic']],
  ['L12', ['surgical_instruments', 'cardiothoracic']],
  ['L10', ['surgical_instruments', 'neurosurgery']],
  ['L11', ['surgical_instruments', 'neurosurgery']],
  ['L01', ['surgical_instruments']], ['L02', ['surgical_instruments']], ['L03', ['surgical_instruments']],
  ['L18', ['surgical_instruments']], ['L21', ['surgical_instruments']], ['L80', ['surgical_instruments']], ['L99', ['surgical_instruments']],
  ['C06', ['cardiothoracic', 'disposables']],
  ['C', ['cardiothoracic']],
  ['N', ['neurosurgery']],
  ['H', ['surgical_instruments', 'disposables']],
  ['A03', ['disposables']], ['A06', ['disposables']],
  ['T', ['disposables']]
];

export function domainsForCode(code) {
  for (const [p, d] of CODE_RULES) if (code.startsWith(p)) return { prefix: p, domains: d };
  return null;
}

function main() {
  const args = process.argv.slice(2);
  const input = args[0];
  const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : 'data/build/emdn-2026-medtech.json';
  const raw = readFileSync(input);
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const rows = readSheet(raw);
  const version = (rows[0].join(' ').match(/v\.?\s*(\d{4})/) || [])[1] || 'unknown';
  const header = rows[1].map(h => h.trim());
  const col = name => header.findIndex(h => h.startsWith(name));
  const iCode = col('CODE'), iTerm = col('TERM EMDN'), iLevel = col('LEVEL'), iTerminal = col('TERMINAL');
  if ([iCode, iTerm, iLevel].some(i => i < 0)) throw new Error(`列名不符合预期：${header.join(' | ')}`);
  const entries = [];
  const byRule = {};
  const seen = new Set();
  for (const r of rows.slice(2)) {
    const code = (r[iCode] || '').trim();
    const term = (r[iTerm] || '').trim();
    if (!code || !term || seen.has(code)) continue;
    seen.add(code);
    const m = domainsForCode(code);
    if (!m) continue;
    // 过于泛化的“其他/各类”条目不作为可匹配名称
    if (/- (OTHER|VARIOUS)\b|^OTHER\b/.test(term)) continue;
    byRule[m.prefix] = (byRule[m.prefix] || 0) + 1;
    entries.push({
      id: `emdn-${code}`,
      layer: 'source',
      kind: 'category',
      sourceRef: code,
      status: 'verified_source',
      domains: m.domains,
      terms: { zh: [], en: [{ text: term, type: 'preferred' }], de: [] },
      notes: `EMDN v${version} ${code}，层级 ${r[iLevel]}${r[iTerminal] === 'YES' ? '（末级）' : ''}。器械分类名称，不等于具体产品名称或官方分类结论。`,
      provenance: { method: 'emdn-xlsx-import', date: new Date().toISOString().slice(0, 10) }
    });
  }
  const registry = JSON.parse(readFileSync(new URL('../extension/data/sources.json', import.meta.url), 'utf8'));
  const reg = registry.sources.find(s => s.id === 'emdn-2026');
  const pkg = {
    format: 'tb-ai-terms/1',
    source: {
      id: `emdn-${version}`, registryId: 'emdn-2026', name: `EMDN v${version} – 手术器械/心胸/神经/耗材子集`, version: `v${version}`,
      rawFile: basename(input), rawSha256: sha256, generatedAt: new Date().toISOString(),
      selection: { method: 'EMDN 代码前缀筛选', rules: CODE_RULES.map(([p, d]) => ({ prefix: p, domains: d })), totalRows: rows.length - 2 },
      attribution: reg.attribution, license: reg.license,
      modifications: '按代码前缀筛选子集；去除“其他/各类”泛化条目；名称原样保留（全大写）。'
    },
    entries
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(pkg));
  const report = { out, rawFile: input, rawSha256: sha256, version, totalRows: rows.length - 2, selected: entries.length, byRule };
  mkdirSync('data/manifests', { recursive: true });
  writeFileSync(`data/manifests/emdn-${version}-import-report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) main();
