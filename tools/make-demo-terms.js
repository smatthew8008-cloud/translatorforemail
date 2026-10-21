// 生成演示词条（全部标记为 demo/待审核，仅用于功能演示和测试，不是已审校的生产术语）。
import { writeFileSync } from 'node:fs';
const rows = [
  // zh | en | de | domains | 备注
  ['手术器械', 'surgical instruments', 'chirurgische Instrumente', 'surgical_instruments'],
  ['持针器', 'needle holder', 'Nadelhalter', 'surgical_instruments'],
  ['组织镊', 'tissue forceps', 'Gewebepinzette', 'surgical_instruments'],
  ['镊子', 'forceps', 'Pinzette', 'surgical_instruments'],
  ['止血钳', 'hemostatic forceps', 'Arterienklemme', 'surgical_instruments'],
  ['手术剪', 'surgical scissors', 'chirurgische Schere', 'surgical_instruments'],
  ['显微剪', 'micro scissors', 'Mikroschere', 'neurosurgery|surgical_instruments'],
  ['胸骨牵开器', 'sternal retractor', 'Sternumspreizer', 'cardiothoracic'],
  ['肋骨撑开器', 'rib spreader', 'Rippenspreizer', 'cardiothoracic'],
  ['主动脉阻断钳', 'aortic clamp', 'Aortenklemme', 'cardiothoracic'],
  ['胸腔引流管', 'chest drainage tube', 'Thoraxdrainage', 'cardiothoracic|disposables'],
  ['脑压板', 'brain spatula', 'Hirnspatel', 'neurosurgery'],
  ['咬骨钳', 'rongeur', 'Rongeur', 'neurosurgery|surgical_instruments'],
  ['双极电凝镊', 'bipolar forceps', 'bipolare Pinzette', 'neurosurgery'],
  ['吸引管', 'suction tube', 'Saugrohr', 'surgical_instruments|disposables'],
  ['引流管', 'drainage tube', 'Drainageschlauch', 'disposables'],
  ['一次性使用', 'single-use', 'zum Einmalgebrauch', 'disposables'],
  ['无菌', 'sterile', 'steril', 'disposables'],
  ['报价', 'quotation', 'Angebot', 'business'],
  ['交货期', 'delivery time', 'Lieferzeit', 'business'],
  ['样品', 'sample', 'Muster', 'business'],
  ['心脏', 'heart', 'Herz', 'anatomy|cardiothoracic']
];
const entries = rows.map(([zh, en, de, dom], i) => ({
  id: `demo-${String(i + 1).padStart(3, '0')}`,
  layer: 'curated', sourceId: 'demo', sourceRef: '', status: 'demo',
  domains: dom.split('|'),
  terms: { zh: [{ text: zh, type: 'preferred' }], en: [{ text: en, type: 'preferred' }], de: [{ text: de, type: 'preferred' }] },
  notes: '演示词条：常见表达，未经领域审核，不得作为生产术语直接使用。',
  provenance: { method: 'demo', date: '2026-10-21', reviewer: '' }
}));
// 多义示例：“剥离子”对应两个不同概念，用于演示候选选择。
entries.push({
  id: 'demo-101', layer: 'curated', sourceId: 'demo', status: 'demo', domains: ['neurosurgery', 'surgical_instruments'],
  terms: { zh: [{ text: '骨膜剥离子', type: 'preferred' }, { text: '剥离子', type: 'synonym' }], en: [{ text: 'periosteal elevator', type: 'preferred' }], de: [{ text: 'Raspatorium', type: 'preferred' }] },
  definition: { zh: '用于剥离骨膜的器械（演示）' }, notes: '演示词条', provenance: { method: 'demo', date: '2026-10-21' }
}, {
  id: 'demo-102', layer: 'curated', sourceId: 'demo', status: 'demo', domains: ['neurosurgery'],
  terms: { zh: [{ text: '神经剥离子', type: 'preferred' }, { text: '剥离子', type: 'synonym' }], en: [{ text: 'nerve dissector', type: 'preferred' }], de: [{ text: 'Nervendissektor', type: 'preferred' }] },
  definition: { zh: '用于分离神经与周围组织的器械（演示）' }, notes: '演示词条', provenance: { method: 'demo', date: '2026-10-21' }
});
const pkg = {
  format: 'tb-ai-terms/1',
  source: { id: 'demo', name: '内置演示词条', version: '2026-10-21', license: '项目自编演示数据，可随扩展分发', attribution: '' },
  entries
};
writeFileSync(new URL('../extension/data/demo-terms.json', import.meta.url), JSON.stringify(pkg, null, 1));
console.log('demo entries:', entries.length);
