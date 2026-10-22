// OpenCode Go（包月订阅）模型网关（https://opencode.ai/docs/go/，2026-10-22 核查）。
// 同一把密钥，不同模型走不同接口：OpenAI 兼容 chat/completions、Anthropic messages、
// OpenAI Responses（GPT/Grok/Muse）、Google（Gemini）。本扩展只支持前两种。
// 官方说明：Go 为 OpenCode 及其他编程助手设计，流量受滥用监控；客户端应标明自身身份，
// 并为每次会话发送固定的 x-opencode-session。

export const OPENCODE_GO_BASE = 'https://opencode.ai/inference/go';
export const OPENCODE_GO_MODELS_URL = `${OPENCODE_GO_BASE}/v1/models`;
export const CLIENT_ID = 'tb-ai-bilingual-assistant';

// 文档列明走 Anthropic messages 接口的模型
const ANTHROPIC_MODELS = ['claude-haiku-5-5', 'minimax-m3', 'qwen3.8-max', 'qwen3.8-flash', 'qwen3.7-plus'];

// 返回 {endpoint:'chat'|'anthropic'|'responses'|'google', type, baseUrl, supported}
export function opencodeRoute(model) {
  const m = String(model || '').trim().toLowerCase();
  if (/^claude-/.test(m) || ANTHROPIC_MODELS.includes(m)) {
    return { endpoint: 'anthropic', type: 'anthropic', baseUrl: `${OPENCODE_GO_BASE}/anthropic`, supported: true };
  }
  if (/^(gpt-|grok-|muse-)/.test(m)) return { endpoint: 'responses', supported: false };
  if (/^gemini-/.test(m)) return { endpoint: 'google', supported: false };
  return { endpoint: 'chat', type: 'openai_compatible', baseUrl: `${OPENCODE_GO_BASE}/openai/v1`, supported: true };
}

export const ENDPOINT_LABEL = {
  chat: 'OpenAI 兼容接口', anthropic: 'Anthropic 接口',
  responses: 'OpenAI Responses 接口（本版不支持）', google: 'Google 接口（本版不支持）'
};

// 免费模型（每天约 200 次配额）；部分模型的数据可能被用于训练（见设置页说明）。
export function isFreeModel(model) {
  const m = String(model || '');
  return /-free$/.test(m) || m === 'step-5-preview';
}

// 文档注明“可能用于训练、非零保留”的模型（均为本版不支持的接口，仍做提示）。
export function mayTrainOn(model) {
  return /-contributor$/.test(String(model || ''));
}

// 模型列表接口的返回格式文档未说明：兼容 {data:[{id}]}、[{id}]、[string]。
export function parseModelList(json) {
  const list = Array.isArray(json) ? json : Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];
  return [...new Set(list.map(x => (typeof x === 'string' ? x : x?.id)).filter(Boolean))].sort();
}
