import { DEFAULT_PROFILES, makeCustomProfile } from './settings.js';

// 本地目录只预填地址和协议。模型列表由用户点击后从所选服务获取。
export const catalog = [
  ['deepseek', 'DeepSeek', 'https://api-docs.deepseek.com/', '使用 DeepSeek 开放平台密钥。'],
  ['openai', 'OpenAI', 'https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform', 'ChatGPT Plus / Pro 与 API 分开计费。请选择支持 Chat Completions 的模型。'],
  ['claude', 'Anthropic Claude', 'https://support.claude.com/en/articles/9876003-why-is-claude-api-usage-billed-separately-from-my-paid-claude-plan', 'Claude Pro / Max 与 API 分开计费，需 Claude Console 密钥。'],
  ['gemini', 'Google Gemini', 'https://ai.google.dev/gemini-api/docs/openai', '使用 Gemini API 密钥和 OpenAI 兼容接口。', 'https://generativelanguage.googleapis.com/v1beta/openai'],
  ['qwen', '阿里云百炼 · 通义千问', 'https://help.aliyun.com/zh/model-studio/base-url', '预填北京地域，请使用对应地域的密钥。', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus'],
  ['kimi', '月之暗面 Kimi', 'https://www.kimi.com/resources/model-api', '中国大陆站，请使用该站的 API 密钥。', 'https://api.moonshot.cn/v1'],
  ['groq', 'Groq', 'https://console.groq.com/docs/openai', '使用 GroqCloud API 密钥。', 'https://api.groq.com/openai/v1'],
  ['glm', '智谱 GLM', 'https://docs.bigmodel.cn/', '使用智谱开放平台通用 API 密钥。', 'https://open.bigmodel.cn/api/paas/v4'],
  ['mistral', 'Mistral AI', 'https://docs.mistral.ai/resources/migration-guides', '使用 Mistral API 密钥。', 'https://api.mistral.ai/v1'],
  ['openrouter', 'OpenRouter', 'https://openrouter.ai/docs', '聚合平台，模型名通常为厂商/模型。邮件可能转交下游供应商。', 'https://openrouter.ai/api/v1'],
  ['siliconflow', '硅基流动', 'https://docs.siliconflow.cn/docs/userguide/quickstart', '使用中国站 API 密钥。', 'https://api.siliconflow.cn/v1'],
  ['opencodego', 'OpenCode Go · 订阅', 'https://opencode.ai/docs/console/go', '面向编程助手，邮件翻译可能不符合其使用条件，请先核对订阅规则。'],
  ['local', 'Ollama · 本地', 'https://docs.ollama.com/api/openai-compatibility', '需要本机已启动模型服务。'],
  ['lmstudio', 'LM Studio · 本地', 'https://lmstudio.ai/docs/developer/openai-compat', '需要本机已启动模型服务。', 'http://localhost:1234/v1']
].map(([id, label, docs, note, baseUrl, model]) => ({ id, label, docs, note, baseUrl, model }));

export function fromTemplate(t) {
  const p = DEFAULT_PROFILES[t.id] || { ...makeCustomProfile(1), baseUrl: t.baseUrl, model: t.model || '' };
  return { ...p, label: t.label, template: t.id, custom: !p.gateway,
    ...(t.id === 'openai' ? { tokenParam: 'max_completion_tokens' } : {}),
    ...(t.id === 'claude' ? { model: '', effort: undefined, fallbacks: false } : {}) };
}

export function modelRequest(base, type, key) {
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('请填写不含凭据、参数和片段的 API 基础地址');
  const anthropic = type === 'anthropic';
  const headers = anthropic ? { 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } : {};
  if (key) headers[anthropic ? 'x-api-key' : 'authorization'] = anthropic ? key : 'Bearer ' + key;
  return { url: base.replace(/\/+$/, '') + (anthropic ? '/v1/models' : '/models'), headers };
}
