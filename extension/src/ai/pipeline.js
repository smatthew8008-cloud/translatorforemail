// 完整生成流程：识别术语 → 构建约束 → 占位符保护 → 调用模型（超时/取消/有限重试）→ 解析 → 还原 → 校验。
// 不依赖浏览器 API，可用模拟服务在 Node 中测试。

import { buildPrompt, parseModelOutput } from './prompt.js';
import { AiError } from './errors.js';
import { buildConstraints, protectSource, restorePlaceholders, checkTerms, hasBlocking } from '../validation/terms.js';
import { checkFacts } from '../validation/facts.js';
import { mockProvider } from './providers/mock.js';
import { anthropicProvider } from './providers/anthropic.js';
import { openAiCompatibleProvider } from './providers/openai-compatible.js';

export const PROVIDERS = {
  mock: mockProvider,
  anthropic: anthropicProvider,
  openai_compatible: openAiCompatibleProvider
};

// 哪段文字参与术语识别，以及它的语言。
function termSource(req) {
  if (req.task === 'translate_incoming') return { text: req.context || '', lang: req.sourceLang };
  return { text: req.text || '', lang: req.sourceLang };
}

export function analyze(req, index, ctx = {}) {
  const src = termSource(req);
  const occurrences = index.detect(src.text, src.lang, { ...ctx, targetLang: req.targetLang });
  const { constraints, unresolved } = buildConstraints(occurrences, {
    sourceText: src.text, sourceLang: src.lang, targetLang: req.targetLang,
    entryLookup: id => index.entries.get(id)
  });
  return { occurrences, constraints, unresolved, source: src };
}

export async function callWithPolicy(provider, prompt, settings, { signal, timeoutMs = 60000, retries = 2, onAttempt } = {}) {
  let attempt = 0;
  for (;;) {
    attempt++;
    onAttempt?.(attempt);
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
    const onAbort = () => ctrl.abort();
    if (signal?.aborted) throw new AiError('cancelled');
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await provider.complete(prompt, settings, ctrl.signal);
    } catch (e) {
      let err = e;
      if (signal?.aborted) err = new AiError('cancelled');
      else if (timedOut) err = new AiError('timeout');
      else if (!(e instanceof AiError)) {
        err = e?.name === 'AbortError' ? new AiError('cancelled') : new AiError('network', e?.message || String(e));
      }
      if (err.retryable && attempt <= retries && !signal?.aborted) {
        await backoff(attempt, signal);
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

function backoff(attempt, signal) {
  const ms = Math.min(8000, 500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 200);
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new AiError('cancelled')); }, { once: true });
  });
}

// req: {task, text, context, sourceLang, targetLang, tone, summarize}
// opts: {index, ctx, settings, signal, timeoutMs, retries, allowUnresolved}
export async function runTask(req, opts) {
  const { index, ctx = {}, settings = {}, allowUnresolved = false } = opts;
  const analysis = analyze(req, index, ctx);
  if (analysis.unresolved.length && !allowUnresolved) {
    return { status: 'needs_choice', ...analysis };
  }
  const provider = PROVIDERS[settings.provider || 'mock'];
  if (!provider) throw new AiError('bad_request', `未知服务类型 ${settings.provider}`);

  const isIncoming = req.task === 'translate_incoming';
  const protectedSrc = protectSource(analysis.source.text, analysis.constraints);
  // 云端服务只接收许可允许的术语片段；被扣留的约束仍在本地校验。
  const shareable = c => !opts.canShare || opts.canShare(index.entries.get(c.entryId));
  const withheld = analysis.constraints.filter(c => !shareable(c));
  const promptReq = {
    ...req,
    constraints: analysis.constraints.filter(shareable),
    text: isIncoming ? '' : protectedSrc.text,
    context: isIncoming ? protectedSrc.text : req.context
  };
  const prompt = buildPrompt(promptReq);
  const response = await callWithPolicy(provider, prompt, settings, opts);

  let parsed;
  try { parsed = parseModelOutput(response.text); } catch (e) {
    throw new AiError('parse_error', '', { raw: e.raw ?? response.text });
  }
  const body = restorePlaceholders(parsed.body, protectedSrc.tokens);
  const subject = restorePlaceholders(parsed.subject, protectedSrc.tokens);
  const placeholderIssues = [...body.issues];
  // 主题中缺少占位符不算错误，只要求正文完整。
  for (const i of subject.issues) if (/未知占位符/.test(i.detail)) placeholderIssues.push(i);

  const termIssues = checkTerms(`${subject.text}\n${body.text}`, analysis.constraints, req.targetLang);
  const factIssues = checkFacts(analysis.source.text, body.text, {
    sourceLang: analysis.source.lang, targetLang: req.targetLang,
    reference: req.task === 'reply' ? req.context : ''
  });
  const issues = [...placeholderIssues, ...termIssues, ...factIssues];
  if (parsed.format === 'plain') {
    issues.unshift({ severity: 'warn', type: 'format', detail: '模型没有按约定格式返回，已把全文作为正文显示（主题、术语说明缺失），请仔细核对后再使用' });
  }
  for (const u of analysis.unresolved) issues.push({ severity: 'warn', type: 'unresolved', detail: `未确认术语“${u.surface}”：${u.reason}` });
  return {
    status: 'ok',
    ...analysis,
    result: { subject: subject.text, body: body.text, usedTerms: parsed.usedTerms, ambiguities: parsed.ambiguities, openItems: parsed.openItems },
    issues,
    blocking: hasBlocking(issues),
    withheld,
    prompt,
    model: response.model,
    usage: response.usage
  };
}

// 用户手工修改结果后重新校验（不再调用模型）。
export function revalidate(run, edited, req) {
  const termIssues = checkTerms(`${edited.subject}\n${edited.body}`, run.constraints, req.targetLang);
  const factIssues = checkFacts(run.source.text, edited.body, {
    sourceLang: run.source.lang, targetLang: req.targetLang, reference: req.task === 'reply' ? req.context : ''
  });
  const stray = /⟦T\d+⟧/.test(edited.body) ? [{ severity: 'error', type: 'placeholder', detail: '正文仍含占位符' }] : [];
  const issues = [...stray, ...termIssues, ...factIssues];
  return { issues, blocking: hasBlocking(issues) };
}
