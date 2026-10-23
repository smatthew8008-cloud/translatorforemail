// 分段实时翻译：把原文切成行/段，只翻译新出现或改动过的段（按内容缓存），
// 每段内的受保护名称换成占位符，整篇拼回后统一做术语与事实校验。

import { analyze, callWithPolicy, PROVIDERS } from './pipeline.js';
import { buildSegmentPrompt, parseSegmentOutput } from './prompt.js';
import { AiError } from './errors.js';
import { checkTerms, hasBlocking } from '../validation/terms.js';
import { checkFacts } from '../validation/facts.js';

// mode 'line'：用户自己写的内容，按行切分（与输入习惯一致，左右逐行对齐）；
// mode 'paragraph'：收到的邮件常有硬换行，按空行分段，段内换行保留。
export function segmentize(text, mode = 'line') {
  const src = String(text ?? '').replace(/\r\n?/g, '\n');
  const out = [];
  if (mode === 'line') {
    let pos = 0;
    for (const line of src.split('\n')) {
      out.push({ start: pos, end: pos + line.length, text: line, blank: !line.trim() });
      pos += line.length + 1;
    }
  } else {
    const re = /\n[ \t]*\n+/g;
    let pos = 0, m;
    const push = (s, e) => { const t = src.slice(s, e); out.push({ start: s, end: e, text: t, blank: !t.trim() }); };
    while ((m = re.exec(src))) { push(pos, m.index); out.push({ start: m.index, end: m.index + m[0].length, text: m[0], blank: true, separator: true }); pos = m.index + m[0].length; }
    push(pos, src.length);
  }
  return out;
}

// 缓存键：原文、语言、语气、以及影响这段译法的术语约束。不含服务：用强模型“重新生成”的译文
// 之后不会被实时翻译（便宜模型）覆盖。缓存值记录是哪个服务译的。
function cacheKey(seg, constraintsSig, opts) {
  return JSON.stringify([seg.text, opts.sourceLang, opts.targetLang, opts.tone, opts.mode, constraintsSig]);
}

function constraintsIn(seg, constraints) {
  return constraints.filter(c => c.occurrences.some(o => o.start >= seg.start && o.end <= seg.end));
}

function protectSegment(seg, constraints, tokenOf) {
  const edits = [];
  for (const c of constraints) {
    const tok = tokenOf.get(c.entryId);
    if (!tok) continue;
    for (const o of c.occurrences) if (o.start >= seg.start && o.end <= seg.end) edits.push({ start: o.start - seg.start, end: o.end - seg.start, tok });
  }
  edits.sort((a, b) => b.start - a.start);
  let text = seg.text;
  const counts = {};
  for (const e of edits) { text = text.slice(0, e.start) + e.tok + text.slice(e.end); counts[e.tok] = (counts[e.tok] || 0) + 1; }
  return { text, counts };
}

/**
 * req: {mode:'new'|'reply'|'incoming', text, sourceLang, targetLang, tone, context, subject}
 * opts: {index, ctx, settings(含 provider/profileId), cache: Map, overrides: Map, signal, canShare, force, timeoutMs, retries}
 * 返回 {segments:[{i, source, target, key, state:'cached'|'new'|'edited'|'blank'}], target, subject, issues, blocking, analysis, prompt, model, translatedCount}
 */
export async function translateSegments(req, opts) {
  const { index, ctx = {}, settings, cache, overrides = new Map(), force = false } = opts;
  const segMode = req.mode === 'incoming' ? 'paragraph' : 'line';
  const analysis = analyze({ task: 'translate', text: req.text, sourceLang: req.sourceLang, targetLang: req.targetLang }, index, ctx);
  const segs = segmentize(req.text, segMode);
  const keyOpts = req;
  const tokenOf = new Map();
  let n = 0;
  for (const c of analysis.constraints) if (c.protect && c.target) tokenOf.set(c.entryId, `⟦T${++n}⟧`);

  const rows = segs.map((seg, i) => {
    if (seg.blank) return { i, seg, state: 'blank' };
    const cs = constraintsIn(seg, analysis.constraints);
    const key = cacheKey(seg, cs.map(c => [c.entryId, c.target, c.mode]), keyOpts);
    return { i, seg, cs, key };
  });
  const todo = rows.filter(r => r.key && !overrides.has(r.key) && (force || !cache.has(r.key)));

  let prompt = null, model = null, notes = [], subjectOut = '';
  const issues = [];
  // 只改了主题（正文无改动）时也要翻译主题。
  if (todo.length || req.subject) {
    const provider = PROVIDERS[settings.provider];
    if (!provider) throw new AiError('bad_request', `未知服务类型 ${settings.provider}`);
    const shareable = c => !opts.canShare || opts.canShare(index.entries.get(c.entryId));
    const protectedDoc = rows.map(r => (r.key ? protectSegment(r.seg, r.cs, tokenOf).text : r.seg.text)).join(segMode === 'line' ? '\n' : '');
    const items = todo.map((r, k) => {
      const p = protectSegment(r.seg, r.cs, tokenOf);
      r.counts = p.counts;
      return { id: `s${k + 1}`, text: p.text, row: r };
    });
    const termSet = new Set(items.flatMap(it => it.row.cs.map(c => c.entryId)));
    // 主题里的术语也作为约束（不做占位符替换，主题只校验显示）
    const subjectConstraints = req.subject
      ? analyze({ task: 'translate', text: req.subject, sourceLang: req.sourceLang, targetLang: req.targetLang }, index, ctx).constraints.filter(c => !termSet.has(c.entryId))
      : [];
    prompt = buildSegmentPrompt({
      mode: req.mode, sourceLang: req.sourceLang, targetLang: req.targetLang, tone: req.tone,
      document: protectedDoc, segments: items.map(({ id, text }) => ({ id, text })),
      subject: req.subject, context: req.context ? String(req.context).slice(0, 6000) : '',
      constraints: [...analysis.constraints.filter(c => termSet.has(c.entryId)), ...subjectConstraints.map(c => ({ ...c, protect: false }))].filter(shareable)
    });
    const response = await callWithPolicy(provider, prompt, settings, opts);
    model = response.model;
    let parsed;
    try { parsed = parseSegmentOutput(response.text, items.map(it => it.id)); } catch (e) {
      throw new AiError('parse_error', '', { raw: e.raw ?? response.text });
    }
    notes = parsed.notes;
    subjectOut = parsed.subject;
    for (const it of items) {
      let t = parsed.texts.get(it.id);
      if (t == null) continue;
      for (const [tok, count] of Object.entries(it.row.counts)) {
        const found = t.split(tok).length - 1;
        const target = analysis.constraints.find(c => tokenOf.get(c.entryId) === tok)?.target;
        if (found !== count) issues.push({ severity: 'error', type: 'placeholder', detail: `第 ${it.row.i + 1} 行：受保护名称“${target}”应出现 ${count} 次，译文中为 ${found} 次` });
        t = t.split(tok).join(target);
      }
      if (/⟦T\d+⟧/.test(t)) issues.push({ severity: 'error', type: 'placeholder', detail: `第 ${it.row.i + 1} 行：译文含未知占位符` });
      cache.set(it.row.key, { text: t, by: settings.profileId || settings.provider });
    }
    if (parsed.missing.length) {
      issues.push({ severity: 'warn', type: 'segment_missing', detail: `${parsed.missing.length} 段没有返回译文，已保留原状，可稍后重试` });
    }
  }

  const sep = segMode === 'line' ? '\n' : '';
  const out = rows.map(r => {
    if (!r.key) return { i: r.i, source: r.seg.text, target: segMode === 'line' ? '' : r.seg.text, state: 'blank' };
    if (overrides.has(r.key)) return { i: r.i, source: r.seg.text, target: overrides.get(r.key), key: r.key, state: 'edited' };
    const c = cache.get(r.key);
    return { i: r.i, source: r.seg.text, target: c?.text ?? '', by: c?.by, key: r.key, state: c == null ? 'pending' : (todo.includes(r) ? 'new' : 'cached') };
  });
  const target = out.map(r => r.target).join(sep);
  const validation = validateAssembled(analysis, req, target);
  const all = [...issues, ...validation];
  for (const u of analysis.unresolved) all.push({ severity: 'warn', type: 'unresolved', detail: `未确认术语“${u.surface}”：${u.reason}` });
  return {
    segments: out, target, subject: subjectOut, notes, issues: all, blocking: hasBlocking(all),
    analysis, prompt, model, translatedCount: todo.length
  };
}

// 整篇校验（也用于用户手改右侧译文之后）。
export function validateAssembled(analysis, req, target) {
  const pending = !target.trim();
  if (pending) return [];
  return [
    ...checkTerms(target, analysis.constraints, req.targetLang),
    ...checkFacts(req.text, target, { sourceLang: req.sourceLang, targetLang: req.targetLang, reference: req.mode === 'reply' ? req.context : '' })
  ];
}
