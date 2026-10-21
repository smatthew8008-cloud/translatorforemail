// 术语约束：由识别结果生成约束 → 占位符保护 → 生成后校验（次数、改写、禁用译法、否定语境）。

import { preferred, allowedForms, isLocked } from '../terminology/model.js';
import { escapeRegExp } from '../lib/normalize.js';

const NEG = {
  zh: /(不|无|非|未|没有|免)$/,
  en: /\b(no|not|non|without|never|neither|nor)\W+(\S+\W+){0,2}$/i,
  de: /\b(kein\w*|nicht|ohne|weder|noch)\W+(\S+\W+){0,2}$/i
};
const NEG_PREFIX = { en: /(non|un)-?$/i, de: /(nicht|un)-?$/i, zh: /$^/ };

export function isNegated(text, start, lang) {
  const before = text.slice(Math.max(0, start - (lang === 'zh' ? 2 : 40)), start);
  if (lang === 'zh') return NEG.zh.test(before);
  return NEG[lang].test(before) || NEG_PREFIX[lang].test(before);
}

// occurrences: TermIndex.detect() 的结果（其中 decision 已含 targetText）。
export function buildConstraints(occurrences, { sourceText, sourceLang, targetLang, entryLookup }) {
  const map = new Map();
  const unresolved = [];
  for (const occ of occurrences) {
    const d = occ.decision;
    if (d.type === 'ambiguous' || d.type === 'missing_target') {
      unresolved.push({ surface: occ.text, start: occ.start, end: occ.end, reason: d.reason, type: d.type });
      continue;
    }
    if (!d.entryId) continue;
    const entry = entryLookup(d.entryId);
    if (!entry) continue;
    let c = map.get(entry.id);
    if (!c) {
      const locked = isLocked(entry) || d.type === 'chosen';
      const mode = isLocked(entry) ? entry.lock.mode : (d.type === 'chosen' ? 'exact' : 'preferred');
      c = {
        entryId: entry.id,
        surfaces: [],
        target: preferred(entry, targetLang),
        allowed: mode === 'approved_variants' ? allowedForms(entry, targetLang) : [preferred(entry, targetLang)],
        forbidden: entry.forbidden?.[targetLang] || [],
        mode,
        locked,
        protect: isLocked(entry) && entry.lock.mode === 'exact' && ['brand', 'model', 'product'].includes(entry.kind),
        count: 0,
        negatedCount: 0,
        occurrences: []
      };
      map.set(entry.id, c);
    }
    c.count++;
    if (!c.surfaces.includes(occ.text)) c.surfaces.push(occ.text);
    const neg = isNegated(sourceText, occ.start, sourceLang);
    if (neg) c.negatedCount++;
    c.occurrences.push({ start: occ.start, end: occ.end, negated: neg });
  }
  return { constraints: [...map.values()], unresolved };
}

// 把需要逐字保护的品牌/型号替换为占位符，生成后再还原。
export function protectSource(text, constraints) {
  const tokens = {};
  const edits = [];
  let n = 0;
  for (const c of constraints) {
    if (!c.protect || !c.target) continue;
    const tok = `⟦T${++n}⟧`;
    tokens[tok] = { target: c.target, count: c.count, entryId: c.entryId };
    for (const o of c.occurrences) edits.push({ ...o, tok });
  }
  edits.sort((a, b) => b.start - a.start);
  let out = text;
  for (const e of edits) out = out.slice(0, e.start) + e.tok + out.slice(e.end);
  return { text: out, tokens };
}

export function restorePlaceholders(output, tokens) {
  const issues = [];
  let text = String(output ?? '');
  for (const [tok, info] of Object.entries(tokens)) {
    const found = text.split(tok).length - 1;
    if (found !== info.count) {
      issues.push({ severity: 'error', type: 'placeholder', detail: `受保护名称“${info.target}”应出现 ${info.count} 次，结果中为 ${found} 次` });
    }
    text = text.split(tok).join(info.target);
  }
  const stray = text.match(/⟦T\d+⟧/g);
  if (stray) issues.push({ severity: 'error', type: 'placeholder', detail: `结果包含未知占位符 ${[...new Set(stray)].join(', ')}` });
  return { text, issues };
}

function findAll(text, form, flags, lang) {
  if (lang === 'zh') return [...text.matchAll(new RegExp(escapeRegExp(form), flags + 'gu'))].map(m => m.index);
  // 词界只看拉丁字母和数字：紧挨汉字也算边界，但 Gefäßklemme 中的 Klemme 不算命中。
  const re = new RegExp(`(?<![\\p{Script=Latin}\\p{N}])${escapeRegExp(form)}(?![\\p{Script=Latin}\\p{N}])`, flags + 'gu');
  return [...text.matchAll(re)].map(m => m.index);
}

export function checkTerms(output, constraints, targetLang) {
  const issues = [];
  const text = String(output ?? '');
  for (const c of constraints) {
    if (!c.target) continue;
    const label = `“${c.surfaces.join('/')}” → “${c.target}”`;
    const strictFlags = c.mode === 'preferred' ? 'i' : '';
    const positions = [...new Set(c.allowed.flatMap(f => findAll(text, f, strictFlags, targetLang)))];
    const sev = c.locked ? 'error' : 'warn';
    if (positions.length < c.count) {
      const loose = c.allowed.flatMap(f => findAll(text, f, 'i', targetLang)).length;
      if (c.locked && loose > positions.length) {
        issues.push({ severity: 'error', type: 'lock_altered', entryId: c.entryId, detail: `固定译法被改写（大小写或形式不符）：${label}` });
      } else {
        issues.push({ severity: sev, type: c.locked ? 'lock_missing' : 'term_missing', entryId: c.entryId,
          detail: `${c.locked ? '固定译法' : '推荐译法'}出现 ${positions.length}/${c.count} 次：${label}` });
      }
    }
    for (const f of c.forbidden) {
      if (findAll(text, f, 'i', targetLang).length) issues.push({ severity: sev, type: 'forbidden', entryId: c.entryId, detail: `结果使用了禁用译法“${f}”（应为 ${c.target}）` });
    }
    const negOut = positions.filter(p => isNegated(text, p, targetLang)).length;
    if (positions.length >= c.count && negOut !== c.negatedCount) {
      issues.push({ severity: 'warn', type: 'negation', entryId: c.entryId,
        detail: `否定语境不一致：原文 ${c.negatedCount} 处否定，结果 ${negOut} 处（${label}），请复核如“无菌/非无菌”` });
    }
  }
  return issues;
}

export function hasBlocking(issues) {
  return issues.some(i => i.severity === 'error');
}
