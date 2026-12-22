// 设置读写（v2：多个服务并存，实时翻译与重新生成可分别选择）。
// API 密钥按服务分别保存，默认只在 storage.session（Thunderbird 关闭后清除）；
// 用户可选择保存到本地配置（明确提示：普通扩展存储不是安全凭据库，未加密）。

import { PROVIDERS } from '../ai/pipeline.js';
import { OPENCODE_GO_BASE, CLIENT_ID, opencodeRoute, ENDPOINT_LABEL } from '../ai/providers/opencode.js';

// 网关配置 → 实际调用的类型与地址。不支持的模型返回 {error}。
// opts.sessionId：同一个工作台窗口内固定（OpenCode Go 要求每次会话发送固定的 x-opencode-session）。
export function resolveProfile(p, opts = {}) {
  if (p?.gateway !== 'opencode-go') return p;
  const r = opencodeRoute(p.model);
  if (!r.supported) return { ...p, error: `模型“${p.model}”在 OpenCode Go 上使用${ENDPOINT_LABEL[r.endpoint]}，请换一个模型（如 DeepSeek、GLM、Kimi、Qwen、MiniMax 或 Claude Haiku）` };
  // 网关是否接受 Anthropic 专有参数未说明，因此不发送 effort 与服务端 fallbacks。
  return {
    ...p, type: r.type, baseUrl: r.baseUrl, endpoint: r.endpoint, effort: undefined, fallbacks: false,
    extraHeaders: { 'x-opencode-session': opts.sessionId || 'settings-test', 'x-client': CLIENT_ID }
  };
}

// “自定义服务”配置的编号 id
export function newCustomId(profiles) {
  let n = 1;
  while (profiles[`custom${n}`]) n++;
  return `custom${n}`;
}

export function makeCustomProfile(n) {
  return { type: 'openai_compatible', custom: true, label: `自定义服务 ${n}`, baseUrl: '', model: '', maxTokens: 4000, jsonMode: 'auto', tokenParam: 'max_tokens' };
}

// 服务配置：type 决定调用哪个适配器；同一类型可有多个配置（如 DeepSeek 与 OpenAI 都是 OpenAI 兼容接口）。
export const DEFAULT_PROFILES = {
  deepseek: { type: 'openai_compatible', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', maxTokens: 4000 },
  openai: { type: 'openai_compatible', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: '', maxTokens: 8000 },
  claude: { type: 'anthropic', label: 'Claude', ...PROVIDERS.anthropic.defaults },
  // OpenCode Go：包月网关，实际接口按模型自动选择（见 providers/opencode.js）。
  opencodego: { type: 'gateway', gateway: 'opencode-go', label: 'OpenCode Go', baseUrl: OPENCODE_GO_BASE, model: 'deepseek-v4.1-flash', maxTokens: 4000 },
  local: { type: 'openai_compatible', label: '本地模型', baseUrl: 'http://localhost:11434/v1', model: '', maxTokens: 4000 },
  mock: { type: 'mock', label: '模拟服务（不产生真实译文）', delayMs: 300 }
};

export const DEFAULT_SETTINGS = {
  version: 2,
  profiles: DEFAULT_PROFILES,
  liveProfile: 'opencodego',   // 实时翻译默认服务（用户指定 OpenCode Go）；设置页可改
  defaultsVersion: 2,          // 默认值版本：用于一次性把“仍是旧默认值”的设置迁移到新默认值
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
    s.profiles = old.managedProfiles ? { mock: structuredClone(DEFAULT_PROFILES.mock) } : structuredClone(DEFAULT_PROFILES);
    const keyDeletes = [];
    for (const [id, p] of Object.entries(old.profiles || {})) {
      // 0.2.1 的 OpenCode Zen 已改为 OpenCode Go：移除旧配置与旧密钥（文档未说明两者密钥通用）。
      if (p?.gateway === 'opencode') { keyDeletes.push(id); continue; }
      s.profiles[id] = { ...(DEFAULT_PROFILES[id] || {}), ...p };
    }
    // 默认值 v1 → v2：实时翻译默认从 DeepSeek 改为 OpenCode Go。只迁移仍是旧默认值的设置，用户手动选过的保持不变。
    if ((old.defaultsVersion || 1) < 2 && s.liveProfile === 'deepseek') s.liveProfile = DEFAULT_SETTINGS.liveProfile;
    s.defaultsVersion = DEFAULT_SETTINGS.defaultsVersion;
    for (const k of ['liveProfile', 'regenProfile']) if (!s.profiles[s[k]]) s[k] = s.profiles[DEFAULT_SETTINGS[k]] ? DEFAULT_SETTINGS[k] : 'mock';
    return { settings: s, keyMoves, keyDeletes };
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

export function removeProfile(s, id) {
  if (!s.profiles[id] || id === 'mock') return;
  delete s.profiles[id];
  s.managedProfiles = true;
  for (const k of ['liveProfile', 'regenProfile']) if (s[k] === id) s[k] = 'mock';
  for (const k of Object.keys(s.cloudConsent)) if (k.startsWith(id + '@')) delete s.cloudConsent[k];
}

const keyName = id => `apiKey:${id}`;

export async function loadSettings() {
  const { settings } = await messenger.storage.local.get('settings');
  const { settings: s, keyMoves, keyDeletes = [] } = migrateSettings(settings);
  if (keyDeletes.length) {
    for (const id of keyDeletes) {
      await messenger.storage.session.remove(keyName(id));
      await messenger.storage.local.remove(keyName(id));
    }
    await saveSettings(s);
  }
  // 默认值迁移只做一次：立即保存，之后用户手动改回 DeepSeek 也不会再被改动。
  if (settings && settings.version === 2 && (settings.defaultsVersion || 1) < s.defaultsVersion) await saveSettings(s);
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

export async function keyRemembered(id) {
  const name = keyName(id);
  return Boolean((await messenger.storage.local.get(name))[name]);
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
export async function runtimeSettings(s, profileId, opts = {}) {
  if (!s.profiles[profileId]) throw new Error(`未知服务配置 ${profileId}`);
  const p = resolveProfile(s.profiles[profileId], opts);
  if (p.error) throw new Error(p.error);
  const out = { ...p, provider: p.type, profileId };
  if (p.type !== 'mock') out.apiKey = await getApiKey(profileId);
  return out;
}

// 服务是否已可用：模拟服务总是可用；其他需要模型名，云端还需要密钥。
export async function profileReady(s, profileId) {
  if (!s.profiles[profileId]) return { ok: false, reason: '未知服务' };
  if (!s.profiles[profileId].model && s.profiles[profileId].type !== 'mock') return { ok: false, reason: '未填写模型名称' };
  const p = resolveProfile(s.profiles[profileId]);
  if (p.error) return { ok: false, reason: p.error };
  if (p.type === 'mock') return { ok: true };
  try { new URL(p.baseUrl); } catch { return { ok: false, reason: '未填写或地址无效' }; }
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
