import { catalog, fromTemplate, modelRequest } from '../src/settings/catalog.js';
import { h, toast } from '../src/app.js';
import {
  loadSettings, saveSettings, getApiKey, keyRemembered, setApiKey, requestHostPermission, runtimeSettings, profileReady, isCloudProfile,
  newCustomId, makeCustomProfile, removeProfile
} from '../src/settings/settings.js';
import { PROVIDERS, callWithPolicy } from '../src/ai/pipeline.js';
import { DOMAINS } from '../src/terminology/model.js';
import { OPENCODE_GO_MODELS_URL, opencodeRoute, ENDPOINT_LABEL, isFreeModel, mayTrainOn, parseModelList } from '../src/ai/providers/opencode.js';

const $ = id => document.getElementById(id);
let s;

const HINTS = { mock: '不联网、不产生真实译文，仅用于测试流程。' };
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
  const platform = $('platform');
  platform.replaceChildren(...catalog.map(t => h('option', { value: t.id }, t.label)));
  const selected = () => catalog.find(t => t.id === platform.value);
  const describe = () => {
    const t = selected();
    $('platformNote').textContent = t.note;
    $('platformDocs').href = t.docs;
    $('platformUrl').textContent = fromTemplate(t).baseUrl;
  };
  platform.addEventListener('change', describe);
  describe();
  $('addPlatform').addEventListener('click', () => addCustom(fromTemplate(selected())));
  $('addCustom').addEventListener('click', () => addCustom());
  $('resetConsent').addEventListener('click', async () => { s.cloudConsent = {}; await saveSettings(s); toast('已重置', 'ok'); });
  $('openDict').addEventListener('click', () => messenger.tabs.create({ url: messenger.runtime.getURL('ui/dictionary.html') }));
  $('openSigs').addEventListener('click', () => messenger.tabs.create({ url: messenger.runtime.getURL('ui/signatures.html') }));
}

function renderSelects() {
  const opts = sel => Object.entries(s.profiles).map(([id, p]) => h('option', { value: id, selected: id === sel }, p.label + (p.model ? ' · ' + p.model : '')));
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

async function addCustom(template) {
  const id = newCustomId(s.profiles);
  s.profiles[id] = template || makeCustomProfile(Number(id.replace('custom', '')));
  await saveSettings(s);
  renderSelects();
  const card = await profileCard(id, s.profiles[id]);
  $('profiles').append(card);
  card.scrollIntoView({ behavior: 'smooth' });
  card.querySelector('input')?.focus();
}

async function removeCustom(id, card) {
  if (!confirm(`删除“${s.profiles[id].label}”及其保存的密钥？若它是默认模型，对应用途将切换到离线模拟服务。`)) return;
  removeProfile(s, id);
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
  f.picker = h('select', { hidden: true, 'aria-label': '选择已获取的模型', style: 'max-width:100%;margin-top:6px' });
  f.picker.addEventListener('change', () => {
    if (!f.picker.value) return;
    f.model.value = f.picker.value;
    show();
  });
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
  return h('div', {}, h('div', { class: 'row' }, h('span', { style: 'flex:1' }, f.model), fetchBtn), list, f.picker, route, warn);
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
  const editable = !p.gateway && p.type !== 'mock';
  if (p.type !== 'mock') {
    rows.push(h('label', {}, '名称'), (f.label = h('input', { type: 'text', value: p.label })));
  }
  if (editable) {
    f.type = h('select', {}, h('option', { value: 'openai_compatible', selected: p.type === 'openai_compatible' }, 'OpenAI 兼容（/chat/completions）'),
      h('option', { value: 'anthropic', selected: p.type === 'anthropic' }, 'Anthropic 兼容（/v1/messages）'));
    rows.push(h('label', {}, '接口类型'), f.type);
  }
  if (p.gateway === 'opencode-go') {
    rows.push(h('label', {}, '网关地址'), (f.baseUrl = h('input', { type: 'text', value: p.baseUrl, readonly: true })));
    rows.push(h('label', {}, '模型'), modelField(id, f, p, { placeholder: '如 deepseek-v4.1-flash、glm-5.3、kimi-k3、qwen3.8-max', router: opencodeRoute }));
  } else if (p.type !== 'mock') {
    rows.push(h('label', {}, '基础地址'), (f.baseUrl = h('input', { type: 'text', value: p.baseUrl || '', placeholder: p.custom ? '如 https://example.com/v1（不含 /chat/completions）' : '' })));
    rows.push(h('label', {}, '模型名称'), modelField(id, f, p, { placeholder: '选择或输入模型 ID' }));
  }
  if (p.type !== 'mock') {
    rows.push(h('label', {}, 'API 密钥'), h('div', { class: 'row' },
      (f.key = h('input', { type: 'password', autocomplete: 'off', style: 'flex:1', placeholder: id === 'local' ? '本地模型通常不需要' : '未保存', value: await getApiKey(id) })),
      h('label', { class: 'row inline' }, (f.remember = h('input', { type: 'checkbox', checked: await keyRemembered(id) })), '重启后仍保留')));
    rows.push(h('label', {}, '最大输出 tokens'), (f.maxTokens = h('input', { type: 'number', min: 256, max: 128000, step: 256, value: p.maxTokens || '' })));
    if (editable) {
      const l1 = h('label', {}, '输出长度参数名');
      f.tokenParam = h('select', {}, ...['max_tokens', 'max_completion_tokens'].map(v => h('option', { value: v, selected: (p.tokenParam || (id === 'openai' ? 'max_completion_tokens' : 'max_tokens')) === v }, v)));
      const l2 = h('label', {}, 'JSON 模式');
      f.jsonMode = h('select', {}, h('option', { value: 'auto', selected: (p.jsonMode || 'auto') === 'auto' }, '自动（按平台决定）'),
        h('option', { value: 'on', selected: p.jsonMode === 'on' }, '开启 response_format: json_object'),
        h('option', { value: 'off', selected: p.jsonMode === 'off' }, '关闭'));
      rows.push(l1, f.tokenParam, l2, f.jsonMode);
      openaiOnly.push(l1, f.tokenParam, l2, f.jsonMode);
    }
    if (editable) {
      const l1 = h('label', {}, '推理强度（effort）');
      f.effort = h('select', {}, h('option', { value: '', selected: !p.effort }, '不发送'), ...['low', 'medium', 'high', 'xhigh', 'max'].map(v => h('option', { value: v, selected: p.effort === v }, v)));
      const l2 = h('label', {}, '安全拒绝时改用备用模型');
      const c2 = h('label', { class: 'row inline' }, (f.fallbacks = h('input', { type: 'checkbox', checked: !!p.fallbacks })), '启用（Anthropic 服务端 fallbacks，仅官方接口支持）');
      rows.push(l1, f.effort, l2, c2);
      if (editable) anthropicOnly.push(l1, f.effort, l2, c2);
    }
  }
  // 更换服务地址时不将原密钥发送给新服务。
  f.baseUrl?.addEventListener('input', () => {
    f.key.value = '';
    f.key.removeAttribute('value');
    f.list.replaceChildren();
    f.picker.hidden = true;
    f.key.placeholder = '地址已更改，请重新输入密钥';
  });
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
    h('p', { class: 'muted' }, catalog.find(t => t.id === (p.template || id))?.note || HINTS[id] || CUSTOM_HINT),
    p.gateway === 'opencode-go' ? h('p', { class: 'issue warn' }, GO_WARN) : null,
    rows.length ? h('div', { class: 'grid' }, ...rows) : null,
    h('div', { class: 'row', style: 'margin-top:8px' },
      p.type !== 'mock' ? h('button', { class: 'primary', onclick: () => save(id, f, refresh, title) }, '保存并授权访问该地址') : null,
      h('button', { onclick: () => test(id, result) }, '测试已保存配置'),
      p.type !== 'mock' ? h('button', { class: 'danger', onclick: async () => { await setApiKey(id, '', false); f.key.value = ''; f.key.removeAttribute('value'); f.remember.checked = false; await refresh(); toast('已清除密钥', 'ok'); } }, '清除密钥') : null,
      p.type !== 'mock' ? h('button', { onclick: () => addCustom({ ...p, label: p.label + ' · 新模型', model: '', template: p.template || id }) }, '复制已保存配置（不含密钥）') : null,
      p.type !== 'mock' ? h('button', { class: 'danger', onclick: () => removeCustom(id, card) }, '删除此服务') : null,
      result));
  await refresh();
  return card;
}

// 获取模型列表：OpenCode Go 用官方列表接口；自定义 OpenAI 兼容服务用 {地址}/models。
async function fetchModels(id, f, p) {
  try {
    const isGo = p.gateway === 'opencode-go';
    const type = f.type?.value || p.type;
    const request = modelRequest(f.baseUrl.value.trim(), type, f.key.value.trim());
    const url = isGo ? OPENCODE_GO_MODELS_URL : request.url;
    if (!(await requestHostPermission(url))) return toast('未授予访问该地址的权限', 'error');
    const res = await fetch(url, { headers: request.headers, redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!res.ok) return toast(`获取失败：HTTP ${res.status}`, 'error');
    const models = parseModelList(await res.json());
    if (!models.length) return toast('未返回模型列表，请手动填写模型 ID', 'error');
    f.list.replaceChildren(...models.map(m => h('option', { value: m }, isGo ? `${m} · ${ENDPOINT_LABEL[opencodeRoute(m).endpoint]}` : m)));
    f.picker.replaceChildren(h('option', { value: '' }, '选择模型…'), ...models.map(m => h('option', {
      value: m, disabled: isGo && !opencodeRoute(m).supported
    }, m)));
    f.picker.hidden = false;
    const usable = isGo ? models.filter(m => opencodeRoute(m).supported).length : models.length;
    toast(`共 ${models.length} 个模型${isGo ? `，其中 ${usable} 个本插件可用` : ''}。请在下拉框选择。`, 'ok');
  } catch (e) {
    toast(`获取失败：${e.message}`, 'error');
  }
}

async function save(id, f, refresh, title) {
  const p = s.profiles[id];
  const baseUrl = f.baseUrl.value.trim();
  try { modelRequest(baseUrl); } catch (e) { return toast(e.message, 'error'); }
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
  await setApiKey(id, f.key.value.trim(), f.remember.checked);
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
