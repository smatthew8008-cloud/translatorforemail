import { h, toast } from '../src/app.js';
import { loadSettings, saveSettings, getApiKey, setApiKey, requestHostPermission, hasHostPermission, runtimeSettings, isCloud } from '../src/settings/settings.js';
import { PROVIDERS, callWithPolicy } from '../src/ai/pipeline.js';
import { DOMAINS } from '../src/terminology/model.js';

const $ = id => document.getElementById(id);
let s;

init();

async function init() {
  s = await loadSettings();
  $('provider').replaceChildren(...Object.values(PROVIDERS).map(p => h('option', { value: p.id }, p.label)));
  $('provider').value = s.provider;
  $('domains').replaceChildren(...Object.entries(DOMAINS).map(([k, l]) =>
    h('label', { class: 'row inline' }, h('input', { type: 'checkbox', value: k, checked: s.defaultDomains.includes(k) }), l)));
  for (const k of ['timeoutSec', 'retries', 'defaultTargetLang', 'defaultTone']) $(k).value = s[k];
  $('rememberKey').checked = !!s.rememberKey;
  await showProvider();
  $('provider').addEventListener('change', async () => { collectProvider(); s.provider = $('provider').value; await showProvider(); });
  $('save').addEventListener('click', save);
  $('test').addEventListener('click', test);
  $('clearKey').addEventListener('click', async () => { await setApiKey(s.provider, '', false); $('apiKey').value = ''; toast('已清除密钥', 'ok'); });
  $('resetConsent').addEventListener('click', async () => { s.cloudConsent = {}; await saveSettings(s); toast('已重置', 'ok'); });
  $('openDict').addEventListener('click', () => messenger.tabs.create({ url: messenger.runtime.getURL('ui/dictionary.html') }));
}

async function showProvider() {
  const id = $('provider').value;
  const p = s.providers[id];
  const isMock = id === 'mock';
  for (const k of ['baseUrl', 'model', 'apiKey', 'maxTokens']) $(k).disabled = isMock;
  $('baseUrl').value = p.baseUrl ?? '';
  $('model').value = p.model ?? '';
  $('maxTokens').value = p.maxTokens ?? '';
  for (const el of document.querySelectorAll('.effortRow')) el.hidden = id !== 'anthropic';
  $('effort').value = p.effort || 'medium';
  $('fallbacks').checked = !!p.fallbacks;
  $('apiKey').value = isMock ? '' : await getApiKey(id);
  $('apiKey').placeholder = id === 'openai_compatible' ? '本地模型通常不需要' : '未保存';
}

function collectProvider() {
  const id = $('provider').value;
  if (id === 'mock') return;
  Object.assign(s.providers[id], {
    baseUrl: $('baseUrl').value.trim(), model: $('model').value.trim(), maxTokens: Number($('maxTokens').value) || undefined
  });
  if (id === 'anthropic') Object.assign(s.providers[id], { effort: $('effort').value, fallbacks: $('fallbacks').checked });
}

async function save() {
  collectProvider();
  s.provider = $('provider').value;
  s.timeoutSec = Math.max(10, Number($('timeoutSec').value) || 90);
  s.retries = Math.min(5, Math.max(0, Number($('retries').value) || 0));
  s.defaultTargetLang = $('defaultTargetLang').value;
  s.defaultTone = $('defaultTone').value;
  s.defaultDomains = [...$('domains').querySelectorAll('input:checked')].map(i => i.value);
  s.rememberKey = $('rememberKey').checked;
  if (s.provider !== 'mock') {
    try { new URL(s.providers[s.provider].baseUrl); } catch { return toast('基础地址无效', 'error'); }
    // 必须在点击事件中请求，仅申请该服务的域名。
    const granted = await requestHostPermission(s.providers[s.provider].baseUrl).catch(e => { toast(e.message, 'error'); return false; });
    if (!granted) toast('未授予访问该地址的权限，生成时将无法连接。', 'error');
    await setApiKey(s.provider, $('apiKey').value.trim(), s.rememberKey);
  }
  await saveSettings(s);
  toast('设置已保存', 'ok');
}

async function test() {
  $('testResult').textContent = '测试中…';
  try {
    const rs = await runtimeSettings({ ...s, provider: $('provider').value });
    if (isCloud({ ...s, provider: $('provider').value }) && !(await hasHostPermission(rs.baseUrl))) {
      $('testResult').textContent = '请先点击“保存并授权访问该地址”';
      return;
    }
    const prompt = { system: 'Reply with the single word OK.', user: 'Connection test. No personal data.' };
    const r = await callWithPolicy(PROVIDERS[rs.provider], prompt, rs, { timeoutMs: 30000, retries: 0 });
    $('testResult').textContent = `成功：${(r.text || '').slice(0, 40)}（${r.model || rs.provider}）`;
  } catch (e) {
    $('testResult').textContent = `失败：${e.message}`;
  }
}
