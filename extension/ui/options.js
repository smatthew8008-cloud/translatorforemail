import { h, toast } from '../src/app.js';
import { loadSettings, saveSettings, getApiKey, setApiKey, requestHostPermission, runtimeSettings, profileReady, isCloudProfile } from '../src/settings/settings.js';
import { PROVIDERS, callWithPolicy } from '../src/ai/pipeline.js';
import { DOMAINS } from '../src/terminology/model.js';

const $ = id => document.getElementById(id);
let s;

const HINTS = {
  deepseek: '地址 https://api.deepseek.com；模型名以 DeepSeek 官方文档为准（本版默认 deepseek-flash）。',
  openai: '地址 https://api.openai.com/v1；模型名填您账号可用的模型。',
  claude: '地址 https://api.anthropic.com；默认模型 claude-opus-5-5。',
  local: 'Ollama / LM Studio 等 OpenAI 兼容地址，如 http://localhost:11434/v1；通常不需要密钥。',
  mock: '不联网、不产生真实译文，仅用于测试流程。'
};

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
  $('resetConsent').addEventListener('click', async () => { s.cloudConsent = {}; await saveSettings(s); toast('已重置', 'ok'); });
  $('openDict').addEventListener('click', () => messenger.tabs.create({ url: messenger.runtime.getURL('ui/dictionary.html') }));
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

async function profileCard(id, p) {
  const f = {};
  const status = h('span', { class: 'status muted' });
  const refresh = async () => {
    const r = await profileReady(s, id);
    status.textContent = r.ok ? '✔ 可用' : `未就绪：${r.reason}`;
    status.style.color = r.ok ? 'var(--ok)' : 'var(--warn)';
  };
  const rows = [];
  if (p.type !== 'mock') {
    rows.push(h('label', {}, '基础地址'), (f.baseUrl = h('input', { type: 'text', value: p.baseUrl || '' })));
    rows.push(h('label', {}, '模型名称'), (f.model = h('input', { type: 'text', value: p.model || '', placeholder: '按服务商文档填写' })));
    rows.push(h('label', {}, 'API 密钥'), h('div', { class: 'row' },
      (f.key = h('input', { type: 'password', autocomplete: 'off', style: 'flex:1', placeholder: id === 'local' ? '本地模型通常不需要' : '未保存', value: await getApiKey(id) })),
      h('label', { class: 'row inline' }, (f.remember = h('input', { type: 'checkbox', checked: !!s.rememberKey })), '重启后仍保留')));
    rows.push(h('label', {}, '最大输出 tokens'), (f.maxTokens = h('input', { type: 'number', min: 256, max: 128000, step: 256, value: p.maxTokens || '' })));
    if (p.type === 'anthropic') {
      rows.push(h('label', {}, '推理强度（effort）'), (f.effort = h('select', {}, ...['low', 'medium', 'high', 'xhigh', 'max'].map(v => h('option', { value: v, selected: (p.effort || 'medium') === v }, v)))));
      rows.push(h('label', {}, '安全拒绝时改用备用模型'), h('label', { class: 'row inline' }, (f.fallbacks = h('input', { type: 'checkbox', checked: !!p.fallbacks })), '启用（服务端 fallbacks）'));
    }
  }
  const result = h('span', { class: 'muted' });
  const card = h('div', { class: 'panel card' },
    h('h3', {}, p.label, status),
    h('p', { class: 'muted' }, HINTS[id] || ''),
    rows.length ? h('div', { class: 'grid' }, ...rows) : null,
    h('div', { class: 'row', style: 'margin-top:8px' },
      p.type !== 'mock' ? h('button', { class: 'primary', onclick: () => save(id, f, refresh) }, '保存并授权访问该地址') : null,
      h('button', { onclick: () => test(id, result) }, '连接测试'),
      p.type !== 'mock' ? h('button', { class: 'danger', onclick: async () => { await setApiKey(id, '', false); f.key.value = ''; await refresh(); toast('已清除密钥', 'ok'); } }, '清除密钥') : null,
      result));
  await refresh();
  return card;
}

async function save(id, f, refresh) {
  const p = s.profiles[id];
  const baseUrl = f.baseUrl.value.trim();
  try { new URL(baseUrl); } catch { return toast('基础地址无效', 'error'); }
  // 必须在点击事件中请求，只申请该服务的域名。
  const granted = await requestHostPermission(baseUrl).catch(e => { toast(e.message, 'error'); return false; });
  if (!granted) toast('未授予访问该地址的权限，将无法连接。', 'error');
  Object.assign(p, { baseUrl, model: f.model.value.trim(), maxTokens: Number(f.maxTokens.value) || undefined });
  if (f.effort) p.effort = f.effort.value;
  if (f.fallbacks) p.fallbacks = f.fallbacks.checked;
  s.rememberKey = f.remember.checked;
  await setApiKey(id, f.key.value.trim(), s.rememberKey);
  await saveSettings(s);
  renderSelects();
  await refresh();
  toast(`${p.label} 已保存`, 'ok');
}

async function test(id, out) {
  out.textContent = '测试中…';
  try {
    const r0 = await profileReady(s, id);
    if (!r0.ok) { out.textContent = `请先完成配置：${r0.reason}`; return; }
    const rs = await runtimeSettings(s, id);
    const prompt = { system: 'Reply with a JSON object {"ok": true}. json', user: 'Connection test. No personal data.' };
    const r = await callWithPolicy(PROVIDERS[rs.provider], prompt, rs, { timeoutMs: 30000, retries: 0 });
    out.textContent = `成功：${(r.text || '').slice(0, 40)}（${r.model || id}${isCloudProfile(s.profiles[id]) ? '' : '，本地'}）`;
  } catch (e) {
    out.textContent = `失败：${e.message}`;
  }
}
