// 本地术语引擎：内存索引、文本中术语识别（中文最长匹配 / 英德按词界）、
// 查询与确定性候选排序。纯函数实现，不依赖浏览器 API，可在 Node 中测试。

import { LANGS, norm, normLatin, normZh, foldGermanDigraphs, tokenize, boundedLevenshtein } from '../lib/normalize.js';
import { preferred, isLocked, inScope, STATUS_LABELS, LAYER_LABELS } from './model.js';

// 优先级档位：数字越小越优先（与需求文档 5.3 节顺序一致）。
export const TIER = {
  SESSION: 0,          // 当前邮件中用户已做的选择
  SCOPED_LOCK: 1,      // 匹配客户/产品的固定译法
  GLOBAL_LOCK: 2,      // 全局固定译法
  CURATED: 3,          // 已审核领域优选词 / 用户未锁定词条
  SOURCE: 4,           // 已核实来源词
  FUZZY: 5,            // 模糊候选
  SUGGESTION: 6        // AI/机器/演示建议
};
const TIER_REASON = {
  0: '本封邮件已选择',
  1: '客户/产品固定译法',
  2: '全局固定译法',
  3: '已审核优选词',
  4: '已核实来源词',
  5: '模糊匹配候选',
  6: '待审核建议'
};

const MIN_ZH_LEN = 2;
const MAX_LATIN_TOKENS = 8;

export class TermIndex {
  constructor(entries = []) {
    this.entries = new Map();
    this.keys = { zh: new Map(), en: new Map(), de: new Map() };
    this.maxZhLen = 0;
    for (const e of entries) this.add(e);
  }

  add(entry) {
    if (!entry?.active) return;
    this._aux = null;
    this.entries.set(entry.id, entry);
    for (const lang of LANGS) {
      for (const t of entry.terms[lang] || []) {
        for (const k of keysFor(t.text, lang)) {
          let list = this.keys[lang].get(k);
          if (!list) this.keys[lang].set(k, (list = []));
          if (!list.some(x => x.id === entry.id)) list.push({ id: entry.id, text: t.text, type: t.type });
          if (lang === 'zh') this.maxZhLen = Math.max(this.maxZhLen, k.length);
        }
      }
    }
  }

  get size() { return this.entries.size; }

  // 给定概念候选列表打分排序。match: 'exact' | 'synonym' | 'prefix' | 'fuzzy'
  rank(hits, ctx = {}) {
    const byId = new Map();
    for (const h of hits) {
      const entry = this.entries.get(h.id);
      if (!entry) continue;
      const scope = inScope(entry, ctx);
      if (scope === 'outside') continue; // 其他客户/产品的规则不污染当前邮件
      const tier = tierOf(entry, scope, h.match, ctx);
      const prev = byId.get(entry.id);
      const cand = { entry, tier, match: h.match, matchedText: h.text, scope };
      if (!prev || cand.tier < prev.tier) byId.set(entry.id, cand);
    }
    const list = [...byId.values()];
    for (const c of list) {
      c.score = scoreOf(c, ctx);
      c.reason = reasonOf(c, ctx);
    }
    list.sort((a, b) => a.tier - b.tier || b.score - a.score || a.entry.id.localeCompare(b.entry.id));
    return list;
  }

  // 辅助索引（首次查询时构建）：有序键（前缀二分查找）、中文二字索引、拉丁词首索引、模糊匹配分桶。
  #aux(lang) {
    this._aux ??= {};
    if (this._aux[lang]) return this._aux[lang];
    const keys = [...this.keys[lang].keys()].sort();
    const aux = { sorted: keys, grams: new Map(), tokens: [], buckets: new Map() };
    for (const k of keys) {
      if (lang === 'zh') {
        for (let i = 0; i + 2 <= k.length; i++) {
          const g = k.slice(i, i + 2);
          let s = aux.grams.get(g);
          if (!s) aux.grams.set(g, (s = []));
          if (s[s.length - 1] !== k) s.push(k);
        }
      } else {
        const toks = k.split(' ');
        for (let i = 1; i < toks.length; i++) aux.tokens.push([toks.slice(i).join(' '), k]);
        const b = `${k[0]}|${k.length}`;
        if (!aux.buckets.has(b)) aux.buckets.set(b, []);
        aux.buckets.get(b).push(k);
      }
    }
    aux.tokens.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return (this._aux[lang] = aux);
  }

  // 查询框：精确 / 前缀 / 包含 / 同义 / 有限模糊匹配。
  lookup(query, { lang, ctx = {}, limit = 20 } = {}) {
    const q = String(query ?? '').trim();
    if (!q) return [];
    const langs = lang ? [lang] : guessLangs(q);
    const CAP = 400;
    const hits = [];
    for (const l of langs) {
      const nq = norm(q, l);
      if (!nq) continue;
      const found = new Map(); // key → match
      for (const k of keysFor(q, l)) if (this.keys[l].has(k)) found.set(k, 'exact');
      const aux = this.#aux(l);
      if (nq.length >= (l === 'zh' ? 1 : 2)) {
        for (let i = lowerBound(aux.sorted, nq); i < aux.sorted.length && aux.sorted[i].startsWith(nq) && found.size < CAP; i++) {
          if (!found.has(aux.sorted[i])) found.set(aux.sorted[i], 'prefix');
        }
      }
      if (l === 'zh' && nq.length >= 2) {
        for (const k of aux.grams.get(nq.slice(0, 2)) || []) {
          if (found.size >= CAP) break;
          if (!found.has(k) && k.includes(nq)) found.set(k, 'prefix');
        }
      } else if (l !== 'zh' && nq.length >= 3) {
        // 从词首开始的包含匹配：holder → needle holder
        for (let i = lowerBound(aux.tokens, nq, x => x[0]); i < aux.tokens.length && aux.tokens[i][0].startsWith(nq) && found.size < CAP; i++) {
          if (!found.has(aux.tokens[i][1])) found.set(aux.tokens[i][1], 'prefix');
        }
      }
      if (l !== 'zh' && nq.length >= 5 && found.size < 5) {
        // 限定范围的模糊匹配：首字母相同、长度相差不超过 max，且单次最多耗时约 60 ms。
        const max = nq.length >= 9 ? 2 : 1;
        const deadline = Date.now() + 60;
        let n = 0;
        scan: for (let len = nq.length - max; len <= nq.length + max; len++) {
          for (const k of aux.buckets.get(`${nq[0]}|${len}`) || []) {
            if (!found.has(k) && boundedLevenshtein(k, nq, max) <= max) found.set(k, 'fuzzy');
            if (++n % 2000 === 0 && Date.now() > deadline) break scan;
          }
        }
      }
      for (const [k, match] of found) {
        for (const h of this.keys[l].get(k)) {
          hits.push({ id: h.id, text: h.text, match: match === 'exact' && h.type !== 'preferred' ? 'synonym' : match });
        }
      }
    }
    return this.rank(hits, ctx).slice(0, limit);
  }

  // 在一段文本中识别术语出现位置，返回不重叠的匹配（最长优先）。
  detect(text, lang, ctx = {}) {
    if (lang === 'zh') return this.#detectZh(text, ctx);
    return this.#detectLatin(text, lang, ctx);
  }

  #detectZh(text, ctx) {
    const { normed, map } = normWithOffsets(text);
    const out = [];
    let i = 0;
    while (i < normed.length) {
      let found = null;
      const maxL = Math.min(this.maxZhLen, normed.length - i);
      for (let L = maxL; L >= MIN_ZH_LEN; L--) {
        const list = this.keys.zh.get(normed.slice(i, i + L));
        if (list) { found = { L, list }; break; }
      }
      if (found) {
        const start = map[i];
        const end = map[i + found.L - 1] + 1;
        out.push(this.#occurrence(text, start, end, found.list, ctx));
        i += found.L;
      } else i++;
    }
    return out;
  }

  #detectLatin(text, lang, ctx) {
    const tokens = [];
    const re = /[\p{L}\p{N}]+/gu;
    let m;
    while ((m = re.exec(text))) tokens.push({ raw: m[0], start: m.index, end: m.index + m[0].length, n: normLatin(m[0]) });
    const out = [];
    let i = 0;
    while (i < tokens.length) {
      let found = null;
      for (let n = Math.min(MAX_LATIN_TOKENS, tokens.length - i); n >= 1; n--) {
        const slice = tokens.slice(i, i + n);
        const key = slice.map(t => t.n).join(' ');
        let list = this.keys[lang].get(key);
        if (!list && lang === 'de') list = this.keys.de.get(foldGermanDigraphs(key));
        if (!list) continue;
        // 型号/货号片段（含数字）只在词条本身也含数字时匹配。
        if (/\d/.test(key) && !list.some(h => /\d/.test(h.text))) continue;
        found = { n, list };
        break;
      }
      if (found) {
        out.push(this.#occurrence(text, tokens[i].start, tokens[i + found.n - 1].end, found.list, ctx, lang));
        i += found.n;
      } else i++;
    }
    return out;
  }

  #occurrence(text, start, end, list, ctx) {
    const hits = list.map(h => ({ id: h.id, text: h.text, match: h.type === 'preferred' ? 'exact' : 'synonym' }));
    const candidates = this.rank(hits, ctx);
    return { start, end, text: text.slice(start, end), candidates, decision: decide(candidates, ctx, text.slice(start, end)) };
  }
}

// 自动决策：唯一且适用的锁定映射直接采用；同级冲突或多个概念时要求用户选择。
export function decide(allCandidates, ctx = {}, surface = '') {
  if (!allCandidates.length) return { type: 'none' };
  const target = ctx.targetLang;
  const chosen = ctx.sessionChoices?.[surface];
  if (chosen) {
    const c = allCandidates.find(x => x.entry.id === chosen);
    if (c) return withTarget({ type: 'chosen', entryId: c.entry.id }, c.entry, target);
  }
  // 器械分类名（如 EMDN）只作参考，不自动成为翻译约束；用户可手动“本封邮件采用”。
  const candidates = allCandidates.filter(c => c.entry.kind !== 'category');
  if (!candidates.length) return { type: 'reference', reason: '仅有器械分类名称（参考，不自动采用）' };
  const top = candidates[0];
  if (top.tier <= TIER.GLOBAL_LOCK) {
    const rivals = candidates.filter(c => c.tier === top.tier && c.entry.id !== top.entry.id &&
      (!target || preferred(c.entry, target) !== preferred(top.entry, target)));
    if (rivals.length) return { type: 'ambiguous', reason: '同级固定译法冲突，请选择' };
    return withTarget({ type: 'locked', entryId: top.entry.id }, top.entry, target);
  }
  const distinctTargets = new Set(candidates.map(c => (target ? preferred(c.entry, target) : c.entry.id)).filter(Boolean));
  if (candidates.length === 1 || distinctTargets.size === 1) {
    return withTarget({ type: 'suggested', entryId: top.entry.id }, top.entry, target);
  }
  return { type: 'ambiguous', reason: `${candidates.length} 个候选概念，请选择` };
}

function withTarget(decision, entry, target) {
  if (!target) return decision;
  const t = preferred(entry, target);
  if (!t) return { ...decision, type: 'missing_target', reason: `缺少${target === 'de' ? '德文' : target === 'en' ? '英文' : '中文'}译法` };
  return { ...decision, targetText: t };
}

function tierOf(entry, scope, match, ctx) {
  if (match === 'fuzzy') return TIER.FUZZY;
  if (isLocked(entry)) return scope === 'match' ? TIER.SCOPED_LOCK : TIER.GLOBAL_LOCK;
  if (entry.layer === 'suggestion' || ['machine', 'demo', 'pending'].includes(entry.status) && entry.layer !== 'user' && entry.layer !== 'scoped') {
    return TIER.SUGGESTION;
  }
  if (entry.layer === 'user' || entry.layer === 'scoped' || entry.layer === 'curated' || entry.status === 'approved') return TIER.CURATED;
  if (entry.status === 'verified_source') return TIER.SOURCE;
  return TIER.SUGGESTION;
}

function scoreOf(c, ctx) {
  let s = 0;
  if (c.match === 'exact') s += 30; else if (c.match === 'synonym') s += 20; else if (c.match === 'prefix') s += 10;
  const prefDomains = ctx.domains || [];
  if (prefDomains.length && c.entry.domains.some(d => prefDomains.includes(d))) s += 15;
  if (ctx.targetLang && preferred(c.entry, ctx.targetLang)) s += 10;
  if (c.scope === 'match') s += 5;
  if (c.entry.status === 'approved') s += 4;
  return s;
}

function reasonOf(c, ctx) {
  const parts = [TIER_REASON[c.tier]];
  if (c.match === 'synonym') parts.push(`同义词“${c.matchedText}”`);
  if (c.match === 'prefix') parts.push('前缀/包含匹配');
  if (ctx.domains?.length && c.entry.domains.some(d => ctx.domains.includes(d))) parts.push('领域相符');
  if (ctx.targetLang && !preferred(c.entry, ctx.targetLang)) parts.push(`缺少${ctx.targetLang.toUpperCase()}译法`);
  return parts.join('；');
}

export function describeCandidate(c) {
  const e = c.entry;
  return {
    id: e.id,
    zh: preferred(e, 'zh'), en: preferred(e, 'en'), de: preferred(e, 'de'),
    definition: e.definition?.zh || e.definition?.en || e.definition?.de || '',
    domains: e.domains,
    source: e.sourceId + (e.sourceRef ? ` · ${e.sourceRef}` : ''),
    layer: LAYER_LABELS[e.layer],
    status: STATUS_LABELS[e.status],
    locked: isLocked(e) ? e.lock.mode : null,
    reason: c.reason,
    tier: c.tier
  };
}

function lowerBound(arr, target, get = x => x) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (get(arr[mid]) < target) lo = mid + 1; else hi = mid;
  }
  return lo;
}

function keysFor(text, lang) {
  const k = norm(text, lang);
  if (!k) return [];
  if (lang === 'de') {
    const f = foldGermanDigraphs(k);
    return f === k ? [k] : [k, f];
  }
  // 英文规则复数（holder → holders, box → boxes）；不规则复数需由用户添加同义词。
  if (/[a-z]$/.test(k) && !/s$/.test(k)) return [k, /(x|ch|sh)$/.test(k) ? `${k}es` : `${k}s`];
  return [k];
}

function guessLangs(q) {
  if (/[㐀-鿿]/.test(q)) return ['zh'];
  return /[äöüß]/i.test(q) ? ['de', 'en'] : ['en', 'de'];
}

// 中文按字符规范化并记录原文偏移，保证返回位置对应原始文本。
function normWithOffsets(text) {
  let normed = '';
  const map = [];
  for (let i = 0; i < text.length; i++) {
    const n = normZh(text[i]);
    for (let j = 0; j < n.length; j++) { normed += n[j]; map.push(i); }
  }
  return { normed, map };
}

export { tokenize };
