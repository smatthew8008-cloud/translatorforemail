// HTML 工具：模型输出一律按纯文本处理并转义，不允许脚本或远程资源进入邮件。

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 空行分段，单个换行转 <br>。
export function textToHtml(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').split(/\n{2,}/)
    .map(p => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
}

// 来信 HTML → 纯文本（用 DOMParser，脚本不会执行，远程资源不会加载）。
export function htmlToText(html) {
  const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html');
  doc.querySelectorAll('script,style,head,noscript,template').forEach(n => n.remove());
  doc.querySelectorAll('br').forEach(n => n.replaceWith('\n'));
  doc.querySelectorAll('p,div,li,tr,h1,h2,h3,h4,h5,h6,blockquote').forEach(n => n.append('\n'));
  return (doc.body?.textContent ?? '').replace(/ /g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// 拆分草稿正文：用户输入部分 vs 签名/引用（Thunderbird 的标准标记）。
export function splitDraftHtml(html) {
  const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html');
  const body = doc.body;
  const stopSel = '.moz-signature, .moz-cite-prefix, blockquote[type="cite"], .moz-forward-container';
  const userNodes = [];
  for (const node of [...body.childNodes]) {
    if (node.nodeType === 1 && (node.matches(stopSel) || node.querySelector(stopSel))) break;
    userNodes.push(node);
  }
  const userText = userNodes.map(n => (n.nodeType === 1 ? n.innerText ?? n.textContent : n.textContent)).join('\n').trim();
  return { doc, userNodes, userText, hasImages: !!body.querySelector('img') };
}

// dropSelector：写入前先移除的旧节点（如本插件上次插入的签名），避免“更新”时重复。
export function replaceUserPart(html, newHtml, { dropSelector } = {}) {
  const { doc } = splitDraftHtml(html);
  const body = doc.body;
  if (dropSelector) body.querySelectorAll(dropSelector).forEach(n => n.remove());
  const stopSel = '.moz-signature, .moz-cite-prefix, blockquote[type="cite"], .moz-forward-container';
  const userNodes = [];
  for (const node of [...body.childNodes]) {
    if (node.nodeType === 1 && (node.matches(stopSel) || node.querySelector(stopSel))) break;
    userNodes.push(node);
  }
  const anchor = userNodes.length ? userNodes[userNodes.length - 1].nextSibling : body.firstChild;
  for (const n of userNodes) n.remove();
  const tpl = doc.createElement('template');
  tpl.innerHTML = newHtml;
  body.insertBefore(tpl.content, anchor);
  return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
}

export function splitDraftPlain(text) {
  const t = String(text ?? '');
  const idx = t.search(/^(-- \n|> |.*\bwrote:\s*$|.*schrieb:\s*$|.*写道[:：]\s*$)/m);
  return idx < 0 ? { user: t, rest: '' } : { user: t.slice(0, idx), rest: t.slice(idx) };
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
