// 词典侧栏：识别到的术语与候选、离线查询、快速加入词典（选中文字自动填入）。

import { h, toast } from '../src/app.js';
import { describeCandidate } from '../src/terminology/engine.js';
import { DOMAINS, normalizeEntry } from '../src/terminology/model.js';
import { editEntry } from './entry-editor.js';

const $ = id => document.getElementById(id);

const DECISION_CHIP = {
  locked: ['lock', '固定译法'], chosen: ['lock', '本封已选'], suggested: ['ok', '建议'],
  ambiguous: ['warn', '需选择'], missing_target: ['err', '缺译法'], reference: ['', '分类参考'], none: ['', '未收录']
};

/**
 * app: { store, dlg, getIndex(), targetLang(), ctx(), sessionChoices, onDictionaryChanged(), onChoice() }
 */
export function createTermPanel(app) {
  let lookupTimer = null;
  let composing = false;

  function renderOccurrences(occurrences) {
    const groups = new Map();
    for (const o of occurrences) {
      if (!groups.has(o.text)) groups.set(o.text, { ...o, count: 0 });
      groups.get(o.text).count++;
    }
    const list = $('termList');
    list.replaceChildren();
    if (!groups.size) list.append(h('p', { class: 'muted' }, '未识别到词库中的术语。选中文字可在上方加入词典。'));
    for (const g of groups.values()) list.append(termCard(g));
  }

  function termCard(occ) {
    const d = occ.decision;
    const [cls, label] = DECISION_CHIP[d.type] || ['', d.type];
    const open = d.type === 'ambiguous' || d.type === 'missing_target';
    const cands = h('div', { hidden: !open }, ...occ.candidates.slice(0, 3).map(c => candCard(c, occ.text)),
      occ.candidates.length > 3 ? h('div', { class: 'muted' }, `另有 ${occ.candidates.length - 3} 个候选，可在下方查询`) : null);
    return h('div', { class: 'term' },
      h('div', { class: 'head' },
        h('span', { class: 'surface' }, occ.text), occ.count > 1 ? h('span', { class: 'muted' }, `×${occ.count}`) : null,
        h('span', { class: `chip ${cls}` }, label),
        d.targetText ? h('span', {}, '→ ', h('b', {}, d.targetText)) : h('span', { class: 'muted' }, d.reason || ''),
        occ.candidates.length ? h('button', { onclick: () => { cands.hidden = !cands.hidden; } }, `候选 ${occ.candidates.length}`) : null),
      cands);
  }

  function candCard(c, surface) {
    const info = describeCandidate(c);
    const target = app.targetLang();
    const name = (lang, label) => [h('b', {}, label), info[lang] ? h('span', {}, info[lang]) : h('span', { class: 'missing' }, `缺少${label}译法`)];
    return h('div', { class: 'cand' },
      h('div', { class: 'names' }, ...name('zh', '中'), ...name('en', '英'), ...name('de', '德')),
      info.definition ? h('div', { class: 'muted' }, info.definition.slice(0, 140)) : null,
      h('div', {},
        ...info.domains.map(dm => h('span', { class: 'chip' }, DOMAINS[dm] || dm)),
        h('span', { class: `chip ${info.locked ? 'lock' : ''}` }, info.locked ? `锁定:${info.locked}` : info.status),
        h('span', { class: 'muted' }, ` ${info.source}`)),
      h('div', { class: 'muted' }, info.reason),
      h('div', { class: 'actions row' },
        surface ? h('button', { onclick: () => { app.sessionChoices[surface] = info.id; app.onChoice(); } }, '本封采用') : null,
        h('button', { onclick: () => navigator.clipboard.writeText(info[target] || info.en || info.zh || '').then(() => toast('已复制', 'ok')) }, '复制'),
        h('button', { onclick: () => fill({ zh: info.zh || '', en: info.en || '', de: info.de || '' }) }, '填入快速添加')));
  }

  function runLookup() {
    const q = $('lookup').value;
    const box = $('lookupResults');
    box.replaceChildren();
    if (!q.trim()) return;
    const res = app.getIndex().lookup(q, { ctx: { ...app.ctx(), targetLang: app.targetLang() } });
    if (!res.length) {
      box.append(h('p', { class: 'muted' }, `本地词库未收录“${q}”。`),
        h('button', { onclick: () => fill(/[㐀-鿿]/.test(q) ? { zh: q } : { [app.targetLang()]: q }) }, '填入快速添加'));
      return;
    }
    for (const c of res.slice(0, 8)) box.append(candCard(c, null));
  }

  // 选中文字自动填入：lang 为 zh/en/de
  function fill(values) {
    for (const [lang, text] of Object.entries(values)) {
      const el = $({ zh: 'qaZh', en: 'qaEn', de: 'qaDe' }[lang]);
      if (!el || text == null) continue;
      el.value = String(text).trim().slice(0, 120);
      el.classList.add('filled');
      setTimeout(() => el.classList.remove('filled'), 900);
    }
    app.showSide();
  }

  async function save() {
    const raw = {
      layer: 'user', status: 'approved', kind: 'term',
      terms: { zh: [{ text: $('qaZh').value.trim() }], en: [{ text: $('qaEn').value.trim() }], de: [{ text: $('qaDe').value.trim() }] },
      lock: { mode: $('qaLock').checked ? 'exact' : 'none' },
      domains: app.ctx().domains?.slice(0, 1) || [],
      provenance: { method: 'quick_add', date: new Date().toISOString().slice(0, 10) }
    };
    const { entry, problems } = normalizeEntry(raw);
    if (problems.some(p => /没有任何语言/.test(p))) return toast('请至少填写一种语言', 'error');
    if (!entry.terms.zh.length) return toast('请填写中文：词典按中文识别并引用译法', 'error');
    await app.store.putUserEntry(entry);
    for (const id of ['qaZh', 'qaEn', 'qaDe']) $(id).value = '';
    toast(`已加入词典${entry.lock.mode !== 'none' ? '（固定译法）' : ''}，含该词的行会自动重译`, 'ok');
    await app.onDictionaryChanged();
  }

  async function more() {
    const initial = {
      terms: { zh: [{ text: $('qaZh').value.trim() }], en: [{ text: $('qaEn').value.trim() }], de: [{ text: $('qaDe').value.trim() }] },
      lock: { mode: $('qaLock').checked ? 'exact' : 'none' }
    };
    const saved = await editEntry(app.dlg, initial);
    if (!saved) return;
    await app.store.putUserEntry(saved);
    for (const id of ['qaZh', 'qaEn', 'qaDe']) $(id).value = '';
    toast('已保存到词典', 'ok');
    await app.onDictionaryChanged();
  }

  $('qaSave').addEventListener('click', save);
  $('qaMore').addEventListener('click', more);
  $('lookup').addEventListener('compositionstart', () => { composing = true; });
  $('lookup').addEventListener('compositionend', () => { composing = false; runLookup(); });
  $('lookup').addEventListener('input', () => { if (!composing) { clearTimeout(lookupTimer); lookupTimer = setTimeout(runLookup, 250); } });
  $('openDict').addEventListener('click', () => messenger.tabs.create({ url: messenger.runtime.getURL('ui/dictionary.html') }));

  return { renderOccurrences, fill, runLookup };
}
