// 三语词条编辑对话框（助手窗口与词库管理共用）。

import { h } from '../src/app.js';
import { normalizeEntry, DOMAINS, STATUS_LABELS } from '../src/terminology/model.js';

const joinTerms = list => (list || []).map(t => t.text).join(' | ');
const splitTerms = s => s.split('|').map(x => x.trim()).filter(Boolean).map((text, i) => ({ text, type: i ? 'synonym' : 'preferred' }));
const splitList = s => s.split(/[|,，;；]/).map(x => x.trim()).filter(Boolean);

// 返回保存后的 entry；取消返回 null。
export function editEntry(dialog, initial = {}) {
  const e = normalizeEntry({ layer: 'user', status: 'approved', lock: { mode: 'exact' }, ...initial }).entry;
  const f = {};
  const field = (key, label, value, hint = '') => h('label', { class: 'ef' }, label,
    (f[key] = h('input', { type: 'text', value: value ?? '', style: 'width:100%' })), hint ? h('span', { class: 'muted' }, hint) : null);
  f.domains = Object.entries(DOMAINS).map(([k, label]) =>
    h('label', { class: 'row inline' }, h('input', { type: 'checkbox', value: k, checked: e.domains.includes(k) }), label));
  f.kind = h('select', {}, ...[['term', '普通术语'], ['product', '产品名称'], ['brand', '品牌'], ['model', '型号']]
    .map(([v, t]) => h('option', { value: v, selected: e.kind === v }, t)));
  f.lock = h('select', {}, ...[['exact', 'exact：逐字保持'], ['approved_variants', 'approved_variants：允许批准的变体'], ['none', '不锁定（仅作候选）']]
    .map(([v, t]) => h('option', { value: v, selected: e.lock.mode === v }, t)));
  f.status = h('select', {}, ...['approved', 'pending'].map(v => h('option', { value: v, selected: e.status === v }, STATUS_LABELS[v])));
  f.notes = h('textarea', { rows: 2 }, e.notes);

  const body = h('div', { class: 'entry-editor' },
    h('h2', {}, initial.id ? '编辑词条' : '加入我的词典'),
    h('p', { class: 'muted' }, '多个写法用 | 分隔，第一个为首选。某语言留空表示“缺少该语言译法”，不会用其他语言代替。'),
    field('zh', '中文', joinTerms(e.terms.zh)),
    field('en', '英文', joinTerms(e.terms.en)),
    field('de', '德文', joinTerms(e.terms.de)),
    h('div', { class: 'row' }, h('label', {}, '类型 ', f.kind), h('label', {}, '锁定 ', f.lock), h('label', {}, '状态 ', f.status)),
    field('varEn', '英文批准变体', e.lock.variants.en.join(' | '), 'approved_variants 模式下允许的复数/屈折形式'),
    field('varDe', '德文批准变体', e.lock.variants.de.join(' | ')),
    field('forbEn', '英文禁用译法', e.forbidden.en.join(' | ')),
    field('forbDe', '德文禁用译法', e.forbidden.de.join(' | ')),
    field('products', '适用产品', e.scope.products.join(', '), '留空=全局；填写后仅在助手中选择该产品时生效'),
    field('customers', '适用客户', e.scope.customers.join(', ')),
    h('div', {}, h('label', {}, '领域'), h('div', { class: 'row' }, f.domains)),
    h('label', {}, '备注/来源说明', f.notes)
  );

  return new Promise(resolve => {
    const form = dialog.querySelector('form');
    dialog.querySelector('#dlgBody').replaceChildren(body);
    const err = h('span', { class: 'muted', style: 'color:var(--err)' });
    dialog.querySelector('#dlgButtons').replaceChildren(err,
      h('button', { value: 'cancel', formnovalidate: true }, '取消'),
      h('button', { value: 'save', class: 'primary' }, '保存'));
    const onClose = () => {
      form.removeEventListener('submit', onSubmit);
      if (dialog.returnValue !== 'save') resolve(null);
    };
    const onSubmit = ev => {
      if (ev.submitter?.value !== 'save') return;
      const raw = {
        ...e,
        terms: { zh: splitTerms(f.zh.value), en: splitTerms(f.en.value), de: splitTerms(f.de.value) },
        kind: f.kind.value,
        lock: { mode: f.lock.value, variants: { en: splitTerms(f.varEn.value).map(t => t.text), de: splitTerms(f.varDe.value).map(t => t.text) } },
        forbidden: { en: splitTerms(f.forbEn.value).map(t => t.text), de: splitTerms(f.forbDe.value).map(t => t.text) },
        scope: { products: splitList(f.products.value), customers: splitList(f.customers.value) },
        domains: f.domains.map(l => l.querySelector('input')).filter(i => i.checked).map(i => i.value),
        status: f.status.value,
        notes: f.notes.value,
        layer: 'user',
        provenance: { ...e.provenance, method: e.provenance.method === 'manual' || !initial.id ? 'manual' : e.provenance.method, date: new Date().toISOString().slice(0, 10) }
      };
      const { entry, problems } = normalizeEntry(raw);
      const fatal = problems.filter(p => /没有任何语言/.test(p));
      if (fatal.length) { ev.preventDefault(); err.textContent = fatal.join('；'); return; }
      dialog.addEventListener('close', () => resolve(entry), { once: true });
    };
    form.addEventListener('submit', onSubmit);
    dialog.addEventListener('close', onClose, { once: true });
    dialog.returnValue = '';
    dialog.showModal();
  });
}

// 通用确认/提示对话框：buttons = [{value,label,primary}]，返回所选 value。
export function ask(dialog, content, buttons) {
  dialog.querySelector('#dlgBody').replaceChildren(...[].concat(content));
  dialog.querySelector('#dlgButtons').replaceChildren(...buttons.map(b => h('button', { value: b.value, class: b.primary ? 'primary' : '' }, b.label)));
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue || 'cancel'), { once: true }));
}
