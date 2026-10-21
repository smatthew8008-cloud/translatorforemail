import { readFileSync } from 'node:fs';
import { normalizeEntry } from '../extension/src/terminology/model.js';
import { TermIndex } from '../extension/src/terminology/engine.js';

export function demoEntries() {
  const pkg = JSON.parse(readFileSync(new URL('../extension/data/demo-terms.json', import.meta.url), 'utf8'));
  return pkg.entries.map(e => normalizeEntry(e).entry);
}

export function userEntry(raw) {
  return normalizeEntry({ layer: 'user', status: 'approved', ...raw }).entry;
}

export function makeIndex(extra = []) {
  return new TermIndex([...demoEntries(), ...extra]);
}

// 示例用户锁定词条（虚构产品名，仅用于测试）。
export const LOCKED_PRODUCT = () => userEntry({
  id: 'u-prod-1', kind: 'product',
  terms: { zh: [{ text: '星河胸骨牵开器' }], en: [{ text: 'XH-Sternal Retractor Pro' }], de: [{ text: 'XH-Sternumspreizer Pro' }] },
  lock: { mode: 'exact' }
});
