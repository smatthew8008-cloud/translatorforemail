// 词条数据模型。一个 Entry 对应一个概念（来源库）或一条用户规则（用户库），
// 三种语言各自保存词形列表；缺少某语言时数组为空，绝不用空字符串或其他语言冒充。

import { LANGS } from '../lib/normalize.js';

export const LAYERS = ['user', 'scoped', 'curated', 'source', 'suggestion'];
export const STATUSES = ['approved', 'verified_source', 'pending', 'machine', 'demo', 'rejected'];
export const LOCK_MODES = ['none', 'exact', 'approved_variants'];
export const TERM_TYPES = ['preferred', 'synonym', 'abbr'];
export const DOMAINS = {
  cardiothoracic: '心胸外科',
  neurosurgery: '神经外科',
  surgical_instruments: '通用手术器械',
  disposables: '一次性耗材',
  business: '商务与产品属性',
  anatomy: '解剖',
  procedure: '手术操作',
  general: '通用'
};
export const STATUS_LABELS = {
  approved: '已审核',
  verified_source: '来源已核实',
  pending: '待审核',
  machine: '机器生成·待审核',
  demo: '演示·待审核',
  rejected: '已驳回'
};
export const LAYER_LABELS = {
  user: '我的词典',
  scoped: '客户/产品词典',
  curated: '领域精选库',
  source: '来源库',
  suggestion: '待审核建议'
};

let counter = 0;
export function newId(prefix = 'u') {
  counter = (counter + 1) % 1e6;
  return `${prefix}-${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function cleanTerms(list) {
  const seen = new Set();
  const out = [];
  for (const t of Array.isArray(list) ? list : []) {
    const text = String(typeof t === 'string' ? t : t?.text ?? '').trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const type = TERM_TYPES.includes(t?.type) ? t.type : (out.length ? 'synonym' : 'preferred');
    out.push({ text, type });
  }
  return out;
}

const strList = v => (Array.isArray(v) ? v : String(v ?? '').split(/[|;；]/))
  .map(s => String(s).trim()).filter(Boolean);

// 把任意来源的输入整理成合法 Entry，并返回问题列表（不抛异常，便于导入报告）。
export function normalizeEntry(raw, defaults = {}) {
  const problems = [];
  const e = { ...defaults, ...raw };
  const entry = {
    id: e.id || newId(e.layer === 'user' || e.layer === 'scoped' ? 'u' : 's'),
    layer: LAYERS.includes(e.layer) ? e.layer : 'user',
    sourceId: e.sourceId || 'user',
    sourceRef: e.sourceRef ?? '',
    batchId: e.batchId ?? null,
    domains: strList(e.domains).filter(d => d in DOMAINS),
    kind: ['term', 'brand', 'model', 'product', 'category'].includes(e.kind) ? e.kind : 'term',
    terms: {},
    definition: typeof e.definition === 'string' ? { en: e.definition } : { ...(e.definition || {}) },
    status: STATUSES.includes(e.status) ? e.status : 'pending',
    lock: {
      mode: LOCK_MODES.includes(e.lock?.mode) ? e.lock.mode : 'none',
      variants: { en: strList(e.lock?.variants?.en), de: strList(e.lock?.variants?.de) }
    },
    forbidden: { en: strList(e.forbidden?.en), de: strList(e.forbidden?.de), zh: strList(e.forbidden?.zh) },
    scope: { products: strList(e.scope?.products), customers: strList(e.scope?.customers) },
    notes: String(e.notes ?? ''),
    provenance: { method: 'manual', date: null, reviewer: '', ...(e.provenance || {}) },
    active: e.active !== false,
    createdAt: e.createdAt || new Date().toISOString(),
    updatedAt: e.updatedAt || new Date().toISOString()
  };
  for (const l of LANGS) entry.terms[l] = cleanTerms(e.terms?.[l]);
  if (entry.scope.products.length || entry.scope.customers.length) {
    if (entry.layer === 'user') entry.layer = 'scoped';
  }
  if (!LANGS.some(l => entry.terms[l].length)) problems.push('词条没有任何语言的名称');
  if (entry.lock.mode !== 'none') {
    if (!entry.terms.zh.length && !entry.terms.en.length && !entry.terms.de.length) problems.push('锁定词条缺少名称');
    if (entry.layer !== 'user' && entry.layer !== 'scoped') {
      // 只有用户层可以锁定，来源库只提供候选。
      entry.lock.mode = 'none';
      problems.push('非用户词典条目不能设为锁定，已改为普通候选');
    }
  }
  return { entry, problems };
}

export function preferred(entry, lang) {
  const list = entry.terms?.[lang] || [];
  return (list.find(t => t.type === 'preferred') || list[0])?.text ?? null;
}

// 锁定词条在目标语言下允许出现的全部写法。
export function allowedForms(entry, lang) {
  const p = preferred(entry, lang);
  if (!p) return [];
  if (entry.lock.mode === 'approved_variants') return [p, ...(entry.lock.variants[lang] || [])];
  return [p];
}

export function isLocked(entry) {
  return entry.active && entry.lock.mode !== 'none' && (entry.layer === 'user' || entry.layer === 'scoped');
}

export function inScope(entry, ctx = {}) {
  const { products, customers } = entry.scope;
  if (!products.length && !customers.length) return 'global';
  const okP = !products.length || (ctx.product && products.includes(ctx.product));
  const okC = !customers.length || (ctx.customer && customers.includes(ctx.customer));
  return okP && okC ? 'match' : 'outside';
}
