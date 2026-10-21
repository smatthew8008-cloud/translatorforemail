// 各页面共用的启动逻辑。

import { TermStore } from './storage/db.js';
import { parsePackage, cloudShareable } from './terminology/importer.js';

let storePromise = null;
let registryPromise = null;

export function openStore() {
  if (!storePromise) storePromise = TermStore.open().then(async store => { await ensureSeeded(store); return store; });
  return storePromise;
}

export function sourceRegistry() {
  if (!registryPromise) {
    registryPromise = fetch(messenger.runtime.getURL('data/sources.json')).then(r => r.json());
  }
  return registryPromise;
}

// 首次运行导入内置演示词条（只导入一次；用户删除来源后不再自动恢复）。
async function ensureSeeded(store) {
  if (await store.getMeta('demoSeeded')) return;
  const text = await fetch(messenger.runtime.getURL('data/demo-terms.json')).then(r => r.text());
  const pkg = parsePackage(text);
  const reg = await sourceRegistry();
  pkg.source.license = reg.sources.find(s => s.id === 'demo')?.license || {};
  await store.importSourcePackage(pkg, { fileName: 'demo-terms.json (内置)' });
  await store.setMeta('demoSeeded', true);
}

// 合并已导入来源与授权登记表（导入包自带的许可信息优先）。
export async function sourcesById(store) {
  const [imported, reg] = await Promise.all([store.listSources(), sourceRegistry()]);
  const map = new Map(reg.sources.map(s => [s.id, s]));
  for (const s of imported) map.set(s.id, { ...(map.get(s.id) || {}), ...s, license: { ...(map.get(s.id)?.license || {}), ...(s.license || {}) } });
  return map;
}

export async function shareChecker(store) {
  const map = await sourcesById(store);
  return entry => cloudShareable(entry, map);
}

export function download(filename, text, type = 'application/json') {
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export function pickFile(accept) {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files[0] || null);
    input.click();
  });
}

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

export function toast(msg, kind = 'info') {
  let box = document.getElementById('toast');
  if (!box) { box = h('div', { id: 'toast' }); document.body.append(box); }
  const item = h('div', { class: `toast ${kind}` }, msg);
  box.append(item);
  setTimeout(() => item.remove(), kind === 'error' ? 8000 : 4000);
}

export function today() {
  return new Date().toISOString().slice(0, 10);
}
