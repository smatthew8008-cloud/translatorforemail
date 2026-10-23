// 签名：本地保存（storage.local），只在用户插入时写入草稿；永不发送给任何 AI 服务。
// 导入/保存时净化 HTML：去掉脚本、事件属性、表单、外部样式与危险链接，只保留格式、链接与图片。

const KEY = 'signatures';
export const MAX_SIGNATURES = 12;
export const MAX_IMAGE_BYTES = 1024 * 1024;

const DROP_TAGS = 'script,style,link,meta,base,iframe,frame,frameset,object,embed,applet,form,input,button,select,textarea,svg,math,video,audio,source,track,template,noscript,title,head';
const KEEP_ATTRS = new Set(['class', 'style', 'href', 'src', 'alt', 'title', 'width', 'height', 'align', 'valign', 'size', 'color', 'face', 'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan', 'bgcolor', 'target', 'dir']);
const SAFE_HREF = /^(https?:|mailto:|tel:)/i;
const SAFE_IMG = /^(data:image\/(png|jpe?g|gif|webp);base64,|https?:)/i;

// 返回净化后的 HTML 片段（body 内容）。
export function sanitizeSignatureHtml(html) {
  const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html');
  const body = doc.body;
  body.querySelectorAll(DROP_TAGS).forEach(n => n.remove());
  for (const el of body.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      const name = a.name.toLowerCase();
      if (!KEEP_ATTRS.has(name)) { el.removeAttribute(a.name); continue; }
      if (name === 'href' && !SAFE_HREF.test(a.value.trim())) el.removeAttribute(a.name);
      if (name === 'src' && !(el.tagName === 'IMG' && SAFE_IMG.test(a.value.trim()))) el.removeAttribute(a.name);
      if (name === 'style' && /expression\(|url\(\s*['"]?\s*javascript:|-moz-binding/i.test(a.value)) el.removeAttribute(a.name);
    }
  }
  return body.innerHTML.trim();
}

// 导入签名文件时去掉开头/结尾的空段落（Thunderbird 签名文件常以 <p><br></p> 开头）。
export function trimEmptyEdges(html) {
  const doc = new DOMParser().parseFromString(`<div id="r">${html}</div>`, 'text/html');
  const r = doc.getElementById('r');
  const empty = n => (n.nodeType === 3 && !n.textContent.trim()) ||
    (n.nodeType === 1 && /^(P|DIV|BR)$/.test(n.tagName) && !n.textContent.trim() && !n.querySelector('img'));
  while (r.firstChild && empty(r.firstChild)) r.firstChild.remove();
  while (r.lastChild && empty(r.lastChild)) r.lastChild.remove();
  return r.innerHTML.trim();
}

export function signatureText(html) {
  const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html');
  doc.querySelectorAll('br').forEach(n => n.replaceWith('\n'));
  doc.querySelectorAll('div,p,li,tr').forEach(n => n.append('\n'));
  doc.querySelectorAll('img').forEach(n => n.replaceWith(n.alt ? `[${n.alt}]` : ''));
  return (doc.body.textContent || '').replace(/ /g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// 插入草稿时的外层：带 Thunderbird 签名标记，工作台“写入邮件”会把它当作签名保留。
export function signatureBlock(sig) {
  const lh = sig.lineHeight ? ` style="line-height:${Number(sig.lineHeight)}"` : '';
  return `<div class="moz-signature tbai-signature" data-tbai-sig="${String(sig.id).replace(/[^\w-]/g, '')}"${lh}>${sanitizeSignatureHtml(sig.html)}</div>`;
}

export function newSignature(n) {
  return { id: `sig-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, name: `签名 ${n}`, purpose: '', html: '<div>--</div><div><b>姓名</b></div><div>职位</div>', lineHeight: 1.3, updatedAt: new Date().toISOString() };
}

export async function loadSignatures() {
  const r = await messenger.storage.local.get(KEY);
  return Array.isArray(r[KEY]) ? r[KEY] : [];
}

export async function saveSignatures(list) {
  if (list.length > MAX_SIGNATURES) throw new Error(`最多保存 ${MAX_SIGNATURES} 个签名`);
  const clean = list.map(s => ({ ...s, html: sanitizeSignatureHtml(s.html), name: String(s.name || '').slice(0, 60) || '未命名签名', purpose: String(s.purpose || '').slice(0, 120) }));
  await messenger.storage.local.set({ [KEY]: clean });
  return clean;
}
