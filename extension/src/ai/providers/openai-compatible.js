// OpenAI 兼容的 /chat/completions 接口，主要用于本地模型（如 Ollama、LM Studio）。
// 各家“兼容”程度不同，只使用最基本的字段；实际可用性以“连接测试”为准。

import { AiError, fromHttp } from '../errors.js';
import { trimBase } from './anthropic.js';

export function isOpenAiHost(base) {
  return new URL(base).hostname === 'api.openai.com';
}

// 官方文档确认支持 response_format: json_object 的服务（DeepSeek 要求提示中含 “json” 并给出格式示例）。
export function supportsJsonMode(base) {
  return ['api.openai.com', 'api.deepseek.com'].includes(new URL(base).hostname);
}

export const openAiCompatibleProvider = {
  id: 'openai_compatible',
  label: 'OpenAI / 兼容接口（含本地模型）',
  defaults: { baseUrl: 'http://localhost:11434/v1', model: '', maxTokens: 4000 },
  needsKey: false,

  async complete({ system, user }, settings, signal) {
    if (!settings.model) throw new AiError('bad_request', '未填写模型名称');
    const headers = { 'content-type': 'application/json', ...(settings.extraHeaders || {}) };
    if (settings.apiKey) headers.authorization = `Bearer ${settings.apiKey}`;
    const base = trimBase(settings.baseUrl);
    const body = {
      model: settings.model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      stream: false
    };
    // OpenAI 官方接口的新模型不再接受 max_tokens，须用 max_completion_tokens；本地兼容服务仍用 max_tokens。
    // 自定义服务可在设置中指定参数名。
    const tokenParam = settings.tokenParam || (isOpenAiHost(base) ? 'max_completion_tokens' : 'max_tokens');
    body[tokenParam] = Number(settings.maxTokens) || 4000;
    // JSON 模式：自定义服务可强制开/关；默认只对官方文档确认支持的服务开启（系统提示中已含 “JSON” 字样和格式示例）。
    const json = settings.jsonMode === 'on' ? true : settings.jsonMode === 'off' ? false : supportsJsonMode(base);
    if (json) body.response_format = { type: 'json_object' };
    const res = await fetch(`${base}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal });
    const text = await res.text();
    if (!res.ok) throw fromHttp(res.status, text);
    let data;
    try { data = JSON.parse(text); } catch { throw new AiError('parse_error', 'HTTP 响应不是 JSON'); }
    const choice = data.choices?.[0];
    if (!choice) throw new AiError('parse_error', '响应缺少 choices');
    if (choice.finish_reason === 'length') throw new AiError('truncated');
    return { text: choice.message?.content ?? '', model: data.model, usage: data.usage };
  }
};
