// 读取用户当前选中的一封来信（仅此一封），提取正文文本。

import { htmlToText } from '../lib/html.js';

export async function readMessage(messageId) {
  const header = await messenger.messages.get(messageId);
  let text = '';
  try {
    const parts = await messenger.messages.listInlineTextParts(messageId);
    const plain = parts.find(p => /text\/plain/i.test(p.contentType));
    const html = parts.find(p => /text\/html/i.test(p.contentType));
    text = plain ? plain.content : html ? htmlToText(html.content) : '';
  } catch {
    const full = await messenger.messages.getFull(messageId);
    text = findText(full);
  }
  return {
    id: messageId,
    subject: header.subject || '',
    author: header.author || '',
    date: header.date ? new Date(header.date).toISOString() : '',
    text: stripQuoted(text).trim(),
    fullText: text.trim()
  };
}

function findText(part) {
  if (!part) return '';
  if (part.body && /text\/plain/i.test(part.contentType)) return part.body;
  for (const p of part.parts || []) {
    const t = findText(p);
    if (t) return t;
  }
  if (part.body && /text\/html/i.test(part.contentType)) return htmlToText(part.body);
  return '';
}

// 去掉更早的引用历史，减少发送给模型的内容（用户可在界面切换为全文）。
export function stripQuoted(text) {
  const lines = String(text).split(/\r?\n/);
  const cut = lines.findIndex(l => /^(>|-----\s*Original Message|-----\s*Ursprüngliche Nachricht|On .+ wrote:$|Am .+ schrieb .+:$|.+写道[:：]$)/i.test(l.trim()));
  return (cut < 0 ? lines : lines.slice(0, cut)).join('\n');
}
