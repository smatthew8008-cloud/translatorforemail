// 统一错误分类，界面按 code 显示可理解的说明。

export const ERROR_TEXT = {
  no_credentials: '未配置 API 密钥。请在“设置”中填写，或改用模拟服务/本地模型。',
  unauthorized: '服务拒绝访问（401/403）：密钥无效或没有该模型的权限。',
  rate_limited: '请求过于频繁或额度不足（429），请稍后重试。',
  network: '网络连接失败，请检查网络或服务地址。本地术语查询仍可使用。',
  bad_url: '服务地址无效，请检查“基础地址”。',
  no_permission: '扩展尚未获得访问该服务地址的权限，请在设置页点击“保存并授权”。',
  parse_error: '无法解析模型返回内容。原始返回已保留，可复制后手工处理。',
  context_exceeded: '内容超出模型上下文长度，请缩短选定内容。',
  refusal: '模型拒绝了该请求（安全策略）。',
  truncated: '模型输出达到长度上限被截断，请缩短内容或提高最大输出长度。',
  timeout: '请求超时，草稿未被修改。',
  cancelled: '已取消，草稿未被修改。',
  server_error: '服务端错误（5xx），请稍后重试。',
  bad_request: '请求被服务拒绝（400），请检查模型名称与参数。',
  unknown: '发生未知错误。'
};

export class AiError extends Error {
  constructor(code, detail = '', extra = {}) {
    super(`${ERROR_TEXT[code] || code}${detail ? `（${detail}）` : ''}`);
    this.code = code;
    this.detail = detail;
    Object.assign(this, extra);
  }
  get retryable() {
    return ['rate_limited', 'network', 'server_error', 'timeout'].includes(this.code);
  }
}

export function fromHttp(status, bodyText = '') {
  const snippet = String(bodyText).slice(0, 300);
  if (status === 401 || status === 403) return new AiError('unauthorized', snippet);
  if (status === 429 || status === 529) return new AiError('rate_limited', snippet);
  if (status === 404) return new AiError('bad_request', `404 ${snippet}`);
  if (status === 413 || /context|too long|maximum.*tokens|prompt is too long/i.test(snippet) && status === 400) return new AiError('context_exceeded', snippet);
  if (status >= 500) return new AiError('server_error', `${status}`);
  if (status >= 400) return new AiError('bad_request', `${status} ${snippet}`);
  return new AiError('unknown', `${status}`);
}
