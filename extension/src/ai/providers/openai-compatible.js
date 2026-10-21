// OpenAI 兼容的 /chat/completions 接口，主要用于本地模型（如 Ollama、LM Studio）。
// 各家“兼容”程度不同，只使用最基本的字段；实际可用性以“连接测试”为准。

import { AiError, fromHttp } from '../errors.js';
import { trimBase } from './anthropic.js';

export const openAiCompatibleProvider = {
  id: 'openai_compatible',
  label: 'OpenAI 兼容接口（本地模型等）',
  defaults: { baseUrl: 'http://localhost:11434/v1', model: '', maxTokens: 4000 },
  needsKey: false,

  async complete({ system, user }, settings, signal) {
    if (!settings.model) throw new AiError('bad_request', '未填写模型名称');
    const headers = { 'content-type': 'application/json' };
    if (settings.apiKey) headers.authorization = `Bearer ${settings.apiKey}`;
    const body = {
      model: settings.model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      max_tokens: Number(settings.maxTokens) || 4000,
      stream: false
    };
    const res = await fetch(`${trimBase(settings.baseUrl)}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal });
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
