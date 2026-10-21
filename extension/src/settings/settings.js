// 设置读写（v2：多个服务并存，实时翻译与重新生成可分别选择）。
// API 密钥按服务分别保存，默认只在 storage.session（Thunderbird 关闭后清除）；
// 用户可选择保存到本地配置（明确提示：普通扩展存储不是安全凭据库，未加密）。

import { PROVIDERS } from '../ai/pipeline.js';

// 服务配置：type 决定调用哪个适配器；同一类型可有多个配置（如 DeepSeek 与 OpenAI 都是 OpenAI 兼容接口）。
export const DEFAULT_PROFILES = {
  deepseek: { type: 'openai_compatible', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', maxTokens: 4000 },
  openai: { type: 'openai_compatible', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: '', maxTokens: 8000 },
  claude: { type: 'anthropic', label: 'Claude', ...PROVIDERS.anthropic.defaults },
  local: { type: 'openai_compatible', label: '本地模型', baseUrl: 'http://localhost:11434/v1', model: '', maxTokens: 4000 },
  mock: { type: 'mock', label: '模拟服务（不产生真实译文）', delayMs: 300 }
};

export const DEFAULT_SETTINGS = {
  version: 2,
  profiles: DEFAULT_PROFILES,
  liveProfile: 'deepseek',     // 实时翻译默认用便宜的服务
  regenProfile: 'openai',      // “重新生成”默认用更强的服务
  liveDelayMs: 1500,
  timeoutSec: 90,
  retries: 2,
  defaultTargetLang: 'en',
  defaultTone: 'formal',
  defaultDomains: ['cardiothoracic', 'neurosurgery', 'surgical_instruments', 'disposables'],
  rememberKey: false,
  cloudConsent: {},
  debugLog: false
};

// v1（单一 provider）→ v2（多配置）。返回 {settings, keyMoves:[[旧键,新键]]}，纯函数便于测试。
export function migrateSettings(old) {
  const s = structuredClone(DEFAULT_SETTINGS);
  const keyMoves = [];
  if (!old) return { settings: s, keyMoves };
  if (old.version === 2) {
    Object.assign(s, old);
    s.profiles = structuredClone(DEFAULT_PROFILES);
    for (const [id, p] of Object.entries(old.profiles || {})) s.profiles[id] = { ...(DEFAULT_PROFILES[id] || {}), ...p };
    return { settings: s, keyMoves };
  }
  for (const k of ['timeoutSec', 'retries', 'defaultTargetLang', 'defaultTone', 'defaultDomains', 'rememberKey', 'cloudConsent']) {
    if (old[k] !== undefined) s[k] = old[k];
  }
  const oc = old.providers?.openai_compatible;
  if (oc?.baseUrl) {
    const id = /api\.openai\.com/.test(oc.baseUrl) ? 'openai' : /api\.deepseek\.com/.test(oc.baseUrl) ? 'deepseek' : 'local';
    s.profiles[id] = { ...s.profiles[id], baseUrl: oc.baseUrl, model: oc.model || s.profiles[id].model, maxTokens: oc.maxTokens || s.profiles[id].maxTokens };
    keyMoves.push(['openai_compatible', id]);
  }
  if (old.providers?.anthropic) {
    s.profiles.claude = { ...s.profiles.claude, ...old.providers.anthropic, type: 'anthropic', label: 'Claude' };
    keyMoves.push(['anthropic', 'claude']);
  }
  if (old.providers?.mock) s.profiles.mock = { ...s.profiles.mock, ...old.providers.mock, type: 'mock' };
  // 旧版正在使用的服务作为“重新生成”默认；实时翻译默认 DeepSeek（按用户要求）。
  const map = { openai_compatible: keyMoves.find(m => m[0] === 'openai_compatible')?.[1], anthropic: 'claude', mock: 'mock' };
  if (map[old.provider]) s.regenProfile = map[old.provider];
  return { settings: s, keyMoves };
}

const keyName = id => `apiKey:${id}`;

export async function loadSettings() {
  const { settings } = await messenger.storage.local.get('settings');
  const { settings: s, keyMoves } = migrateSettings(settings);
  if (settings && settings.version !== 2) {
    for (const [from, to] of keyMoves) {
      for (const area of [messenger.storage.session, messenger.storage.local]) {
        const got = await area.get(keyName(from));
        if (got[keyName(from)]) { await area.set({ [keyName(to)]: got[keyName(from)] }); await area.remove(keyName(from)); }
      }
    }
    await saveSettings(s);
  }
  return s;
}

export async function saveSettings(s) {
  const copy = structuredClone(s);
  for (const p of Object.values(copy.profiles)) delete p.apiKey; // 密钥单独保存
  await messenger.storage.local.set({ settings: copy });
}

export async function getApiKey(profileId) {
  const sess = await messenger.storage.session.get(keyName(profileId));
  if (sess[keyName(profileId)]) return sess[keyName(profileId)];
  const local = await messenger.storage.local.get(keyName(profileId));
  return local[keyName(profileId)] || '';
}

export async function setApiKey(profileId, key, remember) {
  const k = keyName(profileId);
  await messenger.storage.session.set({ [k]: key });
  if (remember && key) await messenger.storage.local.set({ [k]: key });
  else await messenger.storage.local.remove(k);
}

// 组装某个服务配置的运行参数（含密钥），仅在内存中使用。
export async function runtimeSettings(s, profileId) {
  const p = s.profiles[profileId];
  if (!p) throw new Error(`未知服务配置 ${profileId}`);
  const out = { ...p, provider: p.type, profileId };
  if (p.type !== 'mock') out.apiKey = await getApiKey(profileId);
  return out;
}

// 服务是否已可用：模拟服务总是可用；其他需要模型名，云端还需要密钥。
export async function profileReady(s, profileId) {
  const p = s.profiles[profileId];
  if (!p) return { ok: false, reason: '未知服务' };
  if (p.type === 'mock') return { ok: true };
  if (!p.model) return { ok: false, reason: '未填写模型名称' };
  if (isCloudProfile(p) && !(await getApiKey(profileId))) return { ok: false, reason: '未填写 API 密钥' };
  if (!(await hasHostPermission(p.baseUrl))) return { ok: false, reason: '尚未授权访问该地址', needsPermission: true };
  return { ok: true };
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

export function isCloudProfile(p) {
  if (!p || p.type === 'mock') return false;
  try {
    const h = new URL(p.baseUrl).hostname;
    return !['localhost', '127.0.0.1', '::1'].includes(h);
  } catch { return true; }
}
