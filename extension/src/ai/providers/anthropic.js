// Anthropic Messages API（原生 fetch；扩展无打包工具，不引入 SDK）。

import { AiError, fromHttp } from '../errors.js';

export const anthropicProvider = {
  id: 'anthropic',
  label: 'Anthropic Claude（云端）',
  defaults: { baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5', effort: 'medium', maxTokens: 16000, fallbacks: true },
  needsKey: true,

  async complete({ system, user }, settings, signal) {
    if (!settings.apiKey) throw new AiError('no_credentials');
    const headers = {
      ...(settings.extraHeaders || {}),
      'content-type': 'application/json',
      'x-api-key': settings.apiKey,
      'anthropic-version': '2023-06-01',
      // 扩展页面直连 API 时需要此头，否则请求会被当作浏览器跨域调用拒绝。
      'anthropic-dangerous-direct-browser-access': 'true'
    };
    // 兼容 Anthropic 接口的网关（如 OpenCode Go）文档没有写明认证头，因此 x-api-key 与 Bearer 同时发送。
    if (new URL(trimBase(settings.baseUrl)).hostname !== 'api.anthropic.com') headers.authorization = `Bearer ${settings.apiKey}`;
    const body = {
      model: settings.model,
      max_tokens: Number(settings.maxTokens) || 16000,
      system,
      messages: [{ role: 'user', content: user }]
    };
    if (settings.effort) body.output_config = { effort: settings.effort };
    if (settings.fallbacks) {
      // 安全分类器拒绝时由服务端按类别自动改用备用模型。
      headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
      body.fallbacks = 'default';
    }
    const res = await fetch(`${trimBase(settings.baseUrl)}/v1/messages`, { method: 'POST', headers, body: JSON.stringify(body), signal });
    const text = await res.text();
    if (!res.ok) throw fromHttp(res.status, text);
    let data;
    try { data = JSON.parse(text); } catch { throw new AiError('parse_error', 'HTTP 响应不是 JSON'); }
    if (data.stop_reason === 'refusal') throw new AiError('refusal', data.stop_details?.category || '');
    if (data.stop_reason === 'max_tokens') throw new AiError('truncated');
    return {
      text: (data.content || []).filter(b => b.type === 'text').map(b => b.text).join(''),
      model: data.model,
      usage: data.usage
    };
  }
};

export function trimBase(url) {
  const s = String(url || '').trim().replace(/\/+$/, '');
  let u;
  try { u = new URL(s); } catch { throw new AiError('bad_url', s || '(空)'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new AiError('bad_url', s);
  return s;
}
