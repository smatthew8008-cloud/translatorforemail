// 模拟服务：不联网、不调用任何模型，用于在没有凭据时验证完整流程（术语约束、校验、预览、写回）。
// 输出明确标注为模拟结果，不是真实翻译。可在文本中写入 #mock:<错误码> 触发对应错误以测试错误处理。

import { AiError } from '../errors.js';

const GREETING = { en: ['Dear Sir or Madam,', 'Best regards'], de: ['Sehr geehrte Damen und Herren,', 'Mit freundlichen Grüßen'], zh: ['您好：', '此致'] };

export const mockProvider = {
  id: 'mock',
  label: '模拟服务（离线测试，不生成真实译文）',
  defaults: { delayMs: 300 },
  needsKey: false,

  async complete({ user }, settings, signal) {
    const forced = user.match(/#mock:([a-z_]+)/);
    await sleep(Number(settings.delayMs ?? 300), signal);
    if (forced) {
      if (forced[1] === 'bad_json') return { text: '{"subject": "x", "body": "unterminated', model: 'mock' };
      if (forced[1] === 'plain_text') return { text: 'Dear Dr. Kamal,\n\nPlain text without JSON.\n\nBest regards', model: 'mock' };
      if (forced[1] === 'raw_newlines') return { text: '{"subject": "S", "body": "Line 1\nLine 2", "open_items": []}', model: 'mock' };
      if (forced[1] === 'drop_terms') return { text: JSON.stringify({ subject: '', body: 'Mock output without the locked terms.', used_terms: [], ambiguities: [], open_items: [] }), model: 'mock' };
      throw new AiError(forced[1]);
    }
    const task = /<task>([\s\S]*?)<\/task>/.exec(user)?.[1] ?? '';
    const lang = /in German|into German/.test(task) ? 'de' : /Simplified Chinese for the user|into Simplified Chinese/.test(task) ? 'zh' : 'en';
    const terms = JSON.parse(/<terminology>([\s\S]*?)<\/terminology>/.exec(user)?.[1] ?? '[]');
    const sortedTerms = terms.flatMap(t => t.source.split(' / ').map(s => [s, t.target])).sort((a, b) => b[0].length - a[0].length);
    const applyTerms = s => {
      for (const [a, b] of sortedTerms) s = s.split(a).join(lang === 'zh' ? b : ` ${b} `);
      return s.replace(/ {2,}/g, ' ').replace(/^ | $/gm, '');
    };
    // 只匹配数据块（JSON 数组），任务说明里也会出现 “<segments>” 字样。
    const segs = /<segments>(\[[\s\S]*?\])<\/segments>/.exec(user)?.[1];
    if (segs) {
      // 分段翻译：逐段替换术语并加标记，保留数字与型号，模拟“遵守约束”的模型。
      const subject = /<subject>([\s\S]*?)<\/subject>/.exec(user)?.[1] ?? '';
      return {
        text: JSON.stringify({
          segments: JSON.parse(segs).map(s => ({ id: s.id, text: `[MOCK-${lang.toUpperCase()}] ${applyTerms(s.text)}` })),
          subject: subject ? `[MOCK] ${applyTerms(subject)}` : '',
          notes: []
        }),
        model: 'mock'
      };
    }
    if (/^Polish the/.test(task)) {
      // 润色：逐行加标记，保持行数，便于测试“逐行采用”
      const src = /<user_text>\n([\s\S]*?)\n<\/user_text>/.exec(user)?.[1] ?? '';
      const body = src.split('\n').map(l => (l.trim() ? `[POLISHED] ${l.replace(/^\[MOCK-[A-Z]+\] /, '')}` : l)).join('\n');
      return { text: JSON.stringify({ subject: '', body, used_terms: [], ambiguities: [], open_items: [] }), model: 'mock' };
    }
    let text = (/<user_text>\n([\s\S]*?)\n<\/user_text>/.exec(user)?.[1]) ??
      (/<incoming_email>\n([\s\S]*?)\n<\/incoming_email>/.exec(user)?.[1]) ?? '';
    // 用固定译法替换源术语，模拟“遵守术语约束”的模型；其余文字原样保留。
    text = applyTerms(text);
    const [hello, bye] = GREETING[lang];
    const body = `${hello}\n\n[模拟服务输出 – 非真实译文]\n${text}\n\n${bye}`;
    return {
      text: JSON.stringify({
        subject: /subject/.test(task) && !/Leave "subject" empty/.test(task) ? '[MOCK] Subject' : '',
        body,
        used_terms: terms.map(t => ({ source: t.source, target: t.target })),
        ambiguities: [],
        open_items: ['模拟服务：请配置真实模型后再生成正式邮件']
      }),
      model: 'mock'
    };
  }
};

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AiError('cancelled'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new AiError('cancelled')); }, { once: true });
  });
}
