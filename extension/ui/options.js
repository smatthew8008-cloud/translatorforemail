import { h, toast } from '../src/app.js';
import {
  loadSettings, saveSettings, getApiKey, setApiKey, requestHostPermission, runtimeSettings, profileReady, isCloudProfile,
  newCustomId, makeCustomProfile, DEFAULT_SETTINGS
} from '../src/settings/settings.js';
import { PROVIDERS, callWithPolicy } from '../src/ai/pipeline.js';
import { DOMAINS } from '../src/terminology/model.js';
import { OPENCODE_GO_MODELS_URL, opencodeRoute, ENDPOINT_LABEL, isFreeModel, mayTrainOn, parseModelList } from '../src/ai/providers/opencode.js';

const $ = id => document.getElementById(id);
let s;

const HINTS = {
  deepseek: '地址 https://api.deepseek.com；模型名以 DeepSeek 官方文档为准（本版默认 deepseek-flash）。',
  openai: '地址 https://api.openai.com/v1；模型名填您账号可用的模型。',
  claude: '地址 https://api.anthropic.com；默认模型 claude-opus-5-5。',
  opencodego: 'OpenCode Go 包月订阅（在 opencode.ai/console 订阅 Go 后复制密钥）。插件按模型自动选接口：DeepSeek/GLM/Kimi/MiMo/LongCat 等走 OpenAI 兼容接口，Claude Haiku/Qwen3.8/Qwen3.7 Plus/MiniMax M3 走 Anthropic 接口；GPT/Grok/Muse/Gemini 使用其他接口，本版不支持。',
  local: 'Ollama / LM Studio 等 OpenAI 兼容地址，如 http://localhost:11434/v1；通常不需要密钥。',
  mock: '不联网、不产生真实译文，仅用于测试流程。'
};
const CUSTOM_HINT = '任意兼容服务：OpenAI 兼容（/chat/completions，如 OpenRouter、Moonshot、智谱、通义、硅基流动等）或 Anthropic 兼容（/v1/messages）。地址与模型名请以服务商文档为准。';
const GO_WARN = 'OpenCode 官方说明：Go 为 OpenCode 及其他编程助手（coding agents）设计，流量受滥用监控，客户端应标明自身身份。本插件会如实标明身份并发送会话标识，但邮件翻译不属于编程助手流量，存在被判定为滥用、账号受限的风险，请自行判断。';

init();

async function init() {
  s = await loadSettings();
  renderSelects();
  $('liveDelayMs').value = s.liveDelayMs;
  for (const k of ['timeoutSec', 'retries', 'defaultTargetLang', 'defaultTone']) $(k).value = s[k];
  $('domains').replaceChildren(...Object.entries(DOMAINS).map(([k, l]) =>
    h('label', { class: 'row inline' }, h('input', { type: 'checkbox', value: k, checked: s.defaultDomains.includes(k) }), l)));
  await renderProfiles();
  $('liveProfile').addEventListener('change', saveDefaults);
  $('regenProfile').addEventListener('change', saveDefaults);
  $('liveDelayMs').addEventListener('change', saveDefaults);
  $('saveGeneral').addEventListener('click', saveGeneral);
  $('addCustom').addEventListener('click', addCustom);
  $('resetConsent').addEventListener('click', async () => { s.cloudConsent = {}; await saveSettings(s); toast('已重置', 'ok'); });
  $('openDict').addEventListener('click', () => messenger.tabs.create({ url: messenger.runtime.getURL('ui/dictionary.html') }));
  $('openSigs').addEventListener('click', () => messenger.tabs.create({ url: messenger.runtime.getURL('ui/signatures.html') }));
}

function renderSelects() {
  const opts = sel => Object.entries(s.profiles).map(([id, p]) => h('option', { value: id, selected: id === sel }, p.label));
  $('liveProfile').replaceChildren(...opts(s.liveProfile));
  $('regenProfile').replaceChildren(...opts(s.regenProfile));
}

async function saveDefaults() {
  s.liveProfile = $('liveProfile').value;
  s.regenProfile = $('regenProfile').value;
  s.liveDelayMs = Math.min(5000, Math.max(500, Number($('liveDelayMs').value) || 1500));
  await saveSettings(s);
  toast('已保存', 'ok');
}

async function saveGeneral() {
  s.timeoutSec = Math.max(10, Number($('timeoutSec').value) || 90);
  s.retries = Math.min(5, Math.max(0, Number($('retries').value) || 0));
  s.defaultTargetLang = $('defaultTargetLang').value;
  s.defaultTone = $('defaultTone').value;
  s.defaultDomains = [...$('domains').querySelectorAll('input:checked')].map(i => i.value);
  await saveSettings(s);
  toast('已保存', 'ok');
}

async function renderProfiles() {
  const box = $('profiles');
  box.replaceChildren();
  for (const [id, p] of Object.entries(s.profiles)) box.append(await profileCard(id, p));
}

async function addCustom() {
  const id = newCustomId(s.profiles);
  s.profiles[id] = makeCustomProfile(Number(id.replace('custom', '')));
  await saveSettings(s);
  renderSelects();
  const card = await profileCard(id, s.profiles[id]);
  $('profiles').append(card);
  card.scrollIntoView({ behavior: 'smooth' });
  card.querySelector('input')?.focus();
}

async function removeCustom(id, card) {
  if (!confirm(`删除“${s.profiles[id].label}”及其保存的密钥？`)) return;
  delete s.profiles[id];
  for (const k of ['liveProfile', 'regenProfile']) if (s[k] === id) s[k] = DEFAULT_SETTINGS[k];
  await setApiKey(id, '', false);
  await saveSettings(s);
  card.remove();
  renderSelects();
  toast('已删除', 'ok');
}

function modelField(id, f, p, { placeholder, router }) {
  const list = h('datalist', { id: `models-${id}` });
  const route = h('div', { class: 'muted route' });
  const warn = h('div', { class: 'issue warn', hidden: true });
  f.model = h('input', { type: 'text', value: p.model || '', list: list.id, placeholder });
  f.list = list;
  const show = () => {
    const m = f.model.value.trim();
    if (router) {
      const r = router(m);
      route.textContent = m ? `该模型走 ${ENDPOINT_LABEL[r.endpoint]}` : '';
      route.style.color = r.supported ? '' : 'var(--err)';
      const notes = [];
      if (isFreeModel(m)) notes.push(`免费模型 ${m}：每天约 200 次配额。`);
      if (mayTrainOn(m)) notes.push('OpenCode 说明该模型的提示与回复可能被用于训练。');
      warn.textContent = notes.join(' ');
      warn.hidden = !notes.length;
    }
  };
  f.model.addEventListener('input', show);
  show();
  const fetchBtn = h('button', { onclick: () => fetchModels(id, f, p) }, '获取模型列表');
  return h('div', {}, h('div', { class: 'row' }, h('span', { style: 'flex:1' }, f.model), fetchBtn), list, route, warn);
}

async function profileCard(id, p) {
  const f = {};
  const status = h('span', { class: 'status muted' });
  const refresh = async () => {
    const r = await profileReady(s, id);
    status.textContent = r.ok ? '✔ 可用' : `未就绪：${r.reason}`;
    status.style.color = r.ok ? 'var(--ok)' : 'var(--warn)';
  };
  const rows = [];
  const openaiOnly = [];   // 只对 OpenAI 兼容接口显示的行
  const anthropicOnly = [];
  if (p.custom) {
    rows.push(h('label', {}, '名称'), (f.label = h('input', { type: 'text', value: p.label })));
    f.type = h('select', {}, h('option', { value: 'openai_compatible', selected: p.type === 'openai_compatible' }, 'OpenAI 兼容（/chat/completions）'),
      h('option', { value: 'anthropic', selected: p.type === 'anthropic' }, 'Anthropic 兼容（/v1/messages）'));
    rows.push(h('label', {}, '接口类型'), f.type);
  }
  if (p.gateway === 'opencode-go') {
    rows.push(h('label', {}, '网关地址'), (f.baseUrl = h('input', { type: 'text', value: p.baseUrl, readonly: true })));
    rows.push(h('label', {}, '模型'), modelField(id, f, p, { placeholder: '如 deepseek-v4.1-flash、glm-5.3、kimi-k3、qwen3.8-max', router: opencodeRoute }));
  } else if (p.type !== 'mock') {
    rows.push(h('label', {}, '基础地址'), (f.baseUrl = h('input', { type: 'text', value: p.baseUrl || '', placeholder: p.custom ? '如 https://example.com/v1（不含 /chat/completions）' : '' })));
    rows.push(h('label', {}, '模型名称'), p.custom ? modelField(id, f, p, { placeholder: '按服务商文档填写' })
      : (f.model = h('input', { type: 'text', value: p.model || '', placeholder: '按服务商文档填写' })));
  }
  if (p.type !== 'mock') {
    rows.push(h('label', {}, 'API 密钥'), h('div', { class: 'row' },
      (f.key = h('input', { type: 'password', autocomplete: 'off', style: 'flex:1', placeholder: id === 'local' ? '本地模型通常不需要' : '未保存', value: await getApiKey(id) })),
      h('label', { class: 'row inline' }, (f.remember = h('input', { type: 'checkbox', checked: !!s.rememberKey })), '重启后仍保留')));
    rows.push(h('label', {}, '最大输出 tokens'), (f.maxTokens = h('input', { type: 'number', min: 256, max: 128000, step: 256, value: p.maxTokens || '' })));
    if (p.custom) {
      const l1 = h('label', {}, '输出长度参数名');
      f.tokenParam = h('select', {}, ...['max_tokens', 'max_completion_tokens'].map(v => h('option', { value: v, selected: (p.tokenParam || 'max_tokens') === v }, v)));
      const l2 = h('label', {}, 'JSON 模式');
      f.jsonMode = h('select', {}, h('option', { value: 'auto', selected: (p.jsonMode || 'auto') === 'auto' }, '不发送（默认，依靠容错解析）'),
        h('option', { value: 'on', selected: p.jsonMode === 'on' }, '开启 response_format: json_object'),
        h('option', { value: 'off', selected: p.jsonMode === 'off' }, '关闭'));
      rows.push(l1, f.tokenParam, l2, f.jsonMode);
      openaiOnly.push(l1, f.tokenParam, l2, f.jsonMode);
    }
    if (p.type === 'anthropic' || p.custom) {
      const l1 = h('label', {}, '推理强度（effort）');
      f.effort = h('select', {}, h('option', { value: '', selected: !p.effort }, '不发送'), ...['low', 'medium', 'high', 'xhigh', 'max'].map(v => h('option', { value: v, selected: p.effort === v }, v)));
      const l2 = h('label', {}, '安全拒绝时改用备用模型');
      const c2 = h('label', { class: 'row inline' }, (f.fallbacks = h('input', { type: 'checkbox', checked: !!p.fallbacks })), '启用（Anthropic 服务端 fallbacks，仅官方接口支持）');
      rows.push(l1, f.effort, l2, c2);
      if (p.custom) anthropicOnly.push(l1, f.effort, l2, c2);
    }
  }
  const syncType = () => {
    if (!f.type) return;
    for (const el of openaiOnly) el.hidden = f.type.value !== 'openai_compatible';
    for (const el of anthropicOnly) el.hidden = f.type.value !== 'anthropic';
  };
  f.type?.addEventListener('change', syncType);
  syncType();
  const result = h('span', { class: 'muted' });
  const title = h('span', {}, p.label);
  f.label?.addEventListener('input', () => { title.textContent = f.label.value || '自定义服务'; });
  const card = h('div', { class: 'panel card', dataset: { profile: id } },
    h('h3', {}, title, status),
    h('p', { class: 'muted' }, p.custom ? CUSTOM_HINT : HINTS[id] || ''),
    p.gateway === 'opencode-go' ? h('p', { class: 'issue warn' }, GO_WARN) : null,
    rows.length ? h('div', { class: 'grid' }, ...rows) : null,
    h('div', { class: 'row', style: 'margin-top:8px' },
      p.type !== 'mock' ? h('button', { class: 'primary', onclick: () => save(id, f, refresh, title) }, '保存并授权访问该地址') : null,
      h('button', { onclick: () => test(id, result) }, '连接测试'),
      p.type !== 'mock' ? h('button', { class: 'danger', onclick: async () => { await setApiKey(id, '', false); f.key.value = ''; await refresh(); toast('已清除密钥', 'ok'); } }, '清除密钥') : null,
      p.custom ? h('button', { class: 'danger', onclick: () => removeCustom(id, card) }, '删除此服务') : null,
      result));
  await refresh();
  return card;
}

// 获取模型列表：OpenCode Go 用官方列表接口；自定义 OpenAI 兼容服务用 {地址}/models。
async function fetchModels(id, f, p) {
  try {
    const isGo = p.gateway === 'opencode-go';
    const type = f.type?.value || p.type;
    if (!isGo && type !== 'openai_compatible') return toast('Anthropic 兼容服务请直接填写模型名称', 'error');
    const url = isGo ? OPENCODE_GO_MODELS_URL : `${f.baseUrl.value.trim().replace(/\/+$/, '')}/models`;
    try { new URL(url); } catch { return toast('请先填写有效的基础地址', 'error'); }
    if (!(await requestHostPermission(url))) return toast('未授予访问该地址的权限', 'error');
    const key = f.key.value.trim() || await getApiKey(id);
    const res = await fetch(url, { headers: key ? { authorization: `Bearer ${key}` } : {} });
    if (!res.ok) return toast(`获取失败：HTTP ${res.status}`, 'error');
    const models = parseModelList(await res.json());
    f.list.replaceChildren(...models.map(m => h('option', { value: m }, isGo ? `${m} · ${ENDPOINT_LABEL[opencodeRoute(m).endpoint]}` : m)));
    const usable = isGo ? models.filter(m => opencodeRoute(m).supported).length : models.length;
    toast(`共 ${models.length} 个模型${isGo ? `，其中 ${usable} 个本插件可用` : ''}。点击模型输入框可选择。`, 'ok');
  } catch (e) {
    toast(`获取失败：${e.message}`, 'error');
  }
}

async function save(id, f, refresh, title) {
  const p = s.profiles[id];
  const baseUrl = f.baseUrl.value.trim();
  try { new URL(baseUrl); } catch { return toast('基础地址无效', 'error'); }
  // 必须在点击事件中请求，只申请该服务的域名。
  const granted = await requestHostPermission(baseUrl).catch(e => { toast(e.message, 'error'); return false; });
  if (!granted) toast('未授予访问该地址的权限，将无法连接。', 'error');
  Object.assign(p, { baseUrl, model: f.model.value.trim(), maxTokens: Number(f.maxTokens.value) || undefined });
  if (f.label) p.label = f.label.value.trim() || p.label;
  if (f.type) p.type = f.type.value;
  if (f.tokenParam) p.tokenParam = f.tokenParam.value;
  if (f.jsonMode) p.jsonMode = f.jsonMode.value;
  if (f.effort) p.effort = f.effort.value || undefined;
  if (f.fallbacks) p.fallbacks = f.fallbacks.checked;
  s.rememberKey = f.remember.checked;
  await setApiKey(id, f.key.value.trim(), s.rememberKey);
  await saveSettings(s);
  renderSelects();
  if (title) title.textContent = p.label;
  await refresh();
  toast(`${p.label} 已保存`, 'ok');
}

async function test(id, out) {
  out.textContent = '测试中…';
  try {
    const r0 = await profileReady(s, id);
    if (!r0.ok) { out.textContent = `请先完成配置：${r0.reason}`; return; }
    const rs = await runtimeSettings(s, id, { sessionId: `settings-test-${Date.now()}` });
    const prompt = { system: 'Reply with a JSON object {"ok": true}. json', user: 'Connection test. No personal data.' };
    const r = await callWithPolicy(PROVIDERS[rs.provider], prompt, rs, { timeoutMs: 30000, retries: 0 });
    out.textContent = `成功：${(r.text || '').slice(0, 40)}（${r.model || id}${isCloudProfile(rs) ? '' : '，本地'}）`;
  } catch (e) {
    out.textContent = `失败：${e.message}`;
  }
}
