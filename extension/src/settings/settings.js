// 设置读写。API 密钥默认只保存在 storage.session（Thunderbird 关闭后清除）；
// 用户可选择保存到本地配置（明确提示：普通扩展存储不是安全凭据库，未加密）。

import { PROVIDERS } from '../ai/pipeline.js';

export const DEFAULT_SETTINGS = {
  provider: 'mock',
  providers: Object.fromEntries(Object.entries(PROVIDERS).map(([id, p]) => [id, { ...p.defaults }])),
  timeoutSec: 90,
  retries: 2,
  defaultTargetLang: 'en',
  defaultTone: 'formal',
  defaultDomains: ['cardiothoracic', 'neurosurgery', 'surgical_instruments', 'disposables'],
  rememberKey: false,
  cloudConsent: {},
  debugLog: false
};

export async function loadSettings() {
  const { settings } = await messenger.storage.local.get('settings');
  const s = structuredClone(DEFAULT_SETTINGS);
  if (settings) {
    Object.assign(s, settings);
    for (const id of Object.keys(PROVIDERS)) s.providers[id] = { ...DEFAULT_SETTINGS.providers[id], ...(settings.providers?.[id] || {}) };
  }
  return s;
}

export async function saveSettings(s) {
  const copy = structuredClone(s);
  for (const p of Object.values(copy.providers)) delete p.apiKey; // 密钥单独保存
  await messenger.storage.local.set({ settings: copy });
}

const keyName = id => `apiKey:${id}`;

export async function getApiKey(providerId) {
  const sess = await messenger.storage.session.get(keyName(providerId));
  if (sess[keyName(providerId)]) return sess[keyName(providerId)];
  const local = await messenger.storage.local.get(keyName(providerId));
  return local[keyName(providerId)] || '';
}

export async function setApiKey(providerId, key, remember) {
  const k = keyName(providerId);
  await messenger.storage.session.set({ [k]: key });
  if (remember && key) await messenger.storage.local.set({ [k]: key });
  else await messenger.storage.local.remove(k);
}

// 组装某服务的运行参数（含密钥），仅在内存中使用。
export async function runtimeSettings(s) {
  const id = s.provider;
  const p = { ...s.providers[id], provider: id };
  if (PROVIDERS[id]?.needsKey || id === 'openai_compatible') p.apiKey = await getApiKey(id);
  return p;
}

export function originPattern(baseUrl) {
  const u = new URL(baseUrl);
  return `${u.protocol}//${u.hostname}/*`;
}

export async function hasHostPermission(baseUrl) {
  try { return await messenger.permissions.contains({ origins: [originPattern(baseUrl)] }); } catch { return false; }
}

// 必须在用户点击事件中调用。
export async function requestHostPermission(baseUrl) {
  return messenger.permissions.request({ origins: [originPattern(baseUrl)] });
}

export function isCloud(s) {
  if (s.provider === 'mock') return false;
  try {
    const h = new URL(s.providers[s.provider].baseUrl).hostname;
    return !['localhost', '127.0.0.1', '::1'].includes(h);
  } catch { return true; }
}
