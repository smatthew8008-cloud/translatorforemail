// 签名管理：列表 + 可视化编辑器（字体、字号、颜色、行间距、对齐、链接、图片、源码）。

import { h, toast, pickFile, download } from '../src/app.js';
import {
  loadSignatures, saveSignatures, sanitizeSignatureHtml, trimEmptyEdges, newSignature, MAX_SIGNATURES, MAX_IMAGE_BYTES
} from '../src/signatures/signatures.js';

const $ = id => document.getElementById(id);
const editor = $('editor');
let list = [];
let currentId = null;
let dirty = false;
let savedRange = null;
let selectedImg = null;

init();

async function init() {
  list = await loadSignatures();
  document.execCommand('styleWithCSS', false, true);
  try { document.execCommand('enableObjectResizing', false, true); } catch { /* 不支持时用宽度输入框 */ }
  bind();
  renderList();
  const want = new URLSearchParams(location.search).get('id');
  if (list.length) select(want && list.some(s => s.id === want) ? want : list[0].id);
}

function current() { return list.find(s => s.id === currentId); }

function renderList() {
  $('list').replaceChildren(...list.map(s => h('div', { class: `sigitem ${s.id === currentId ? 'active' : ''}`, onclick: () => select(s.id) },
    h('div', { class: 'n' }, s.name), s.purpose ? h('div', { class: 'muted' }, s.purpose) : null)));
  if (!list.length) $('list').append(h('p', { class: 'muted' }, '还没有签名。点“新建”，或“导入 HTML…”导入现有的 Thunderbird 签名文件。'));
  $('add').disabled = list.length >= MAX_SIGNATURES;
}

async function select(id) {
  if (dirty && currentId && currentId !== id) {
    if (!confirm('当前签名有未保存的修改，切换会丢失这些修改。继续？')) return;
  }
  currentId = id;
  const s = current();
  $('editorPane').hidden = !s;
  if (!s) return;
  $('name').value = s.name;
  $('purpose').value = s.purpose || '';
  editor.innerHTML = sanitizeSignatureHtml(s.html);
  editor.style.lineHeight = s.lineHeight || '';
  showSource(false);
  selectImage(null);
  dirty = false;
  status('');
  renderList();
}

function status(t) { $('status').textContent = t; }
function markDirty() { dirty = true; status('未保存'); }

// ---------- 选区保存/恢复（点工具栏的下拉框、颜色框时编辑区会失去焦点） ----------
function rememberRange() {
  const sel = window.getSelection();
  if (sel.rangeCount && editor.contains(sel.getRangeAt(0).commonAncestorContainer)) savedRange = sel.getRangeAt(0).cloneRange();
}
function restoreRange() {
  editor.focus();
  if (!savedRange) return;
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(savedRange);
}
function exec(cmd, value = null) {
  restoreRange();
  document.execCommand(cmd, false, value);
  rememberRange();
  markDirty();
}

// 字号用像素：先用 fontSize=7 标出范围，再改成具体 px。
function applyFontSize(px) {
  restoreRange();
  document.execCommand('styleWithCSS', false, false);
  document.execCommand('fontSize', false, '7');
  document.execCommand('styleWithCSS', false, true);
  for (const f of editor.querySelectorAll('font[size="7"]')) {
    const span = document.createElement('span');
    span.style.fontSize = `${px}px`;
    span.append(...f.childNodes);
    f.replaceWith(span);
  }
  for (const s of editor.querySelectorAll('span[style*="xxx-large"]')) s.style.fontSize = `${px}px`;
  rememberRange();
  markDirty();
}

// 行间距：作用于选区内的段落；没有选中段落时作用于整个签名。
function applyLineHeight(v) {
  restoreRange();
  const sel = window.getSelection();
  const range = sel.rangeCount ? sel.getRangeAt(0) : null;
  const blocks = range ? [...editor.querySelectorAll('div,p,li,td,h1,h2,h3,h4,h5,h6,blockquote')]
    .filter(b => range.intersectsNode(b) && !b.querySelector('div,p,li,td')) : [];
  if (!blocks.length || range.collapsed && blocks.length > 3) {
    editor.style.lineHeight = v;
    status(`整个签名行间距 ${v}`);
  } else {
    for (const b of blocks) b.style.lineHeight = v;
    status(`${blocks.length} 个段落行间距 ${v}`);
  }
  markDirty();
}

async function insertImage() {
  rememberRange();
  const file = await pickFile('image/png,image/jpeg,image/gif,image/webp');
  if (!file) return;
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return toast('只支持 PNG、JPG、GIF、WebP 图片', 'error');
  if (file.size > MAX_IMAGE_BYTES) return toast('图片超过 1 MB，请先压缩；签名图片过大会让每封邮件都变大', 'error');
  const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
  const img = await new Promise(res => { const i = new Image(); i.onload = () => res(i); i.src = dataUrl; });
  const width = Math.min(img.naturalWidth, 240);
  exec('insertHTML', `<img src="${dataUrl}" width="${width}" alt="">`);
}

function selectImage(img) {
  editor.querySelectorAll('img.selected').forEach(i => i.classList.remove('selected'));
  selectedImg = img;
  $('imgBar').hidden = !img;
  if (img) {
    img.classList.add('selected');
    $('imgWidth').value = Math.round(img.getBoundingClientRect().width);
  }
}

function showSource(on) {
  if (on) {
    $('source').value = cleanHtml();
    $('source').hidden = false;
    $('editorWrap').hidden = true;
  } else {
    if (!$('source').hidden) { editor.innerHTML = sanitizeSignatureHtml($('source').value); markDirty(); }
    $('source').hidden = true;
    $('editorWrap').hidden = false;
  }
  $('toggleSource').classList.toggle('primary', on);
  for (const el of $('toolbar').querySelectorAll('button,select,input')) if (el.id !== 'toggleSource') el.disabled = on;
}

function cleanHtml() {
  const clone = editor.cloneNode(true);
  clone.querySelectorAll('img.selected').forEach(i => { i.classList.remove('selected'); if (!i.className) i.removeAttribute('class'); });
  return sanitizeSignatureHtml(clone.innerHTML);
}

async function save() {
  const s = current();
  if (!s) return;
  if (!$('source').hidden) showSource(false);
  Object.assign(s, { name: $('name').value.trim() || s.name, purpose: $('purpose').value.trim(), html: cleanHtml(), lineHeight: editor.style.lineHeight || '', updatedAt: new Date().toISOString() });
  try {
    list = await saveSignatures(list);
    dirty = false;
    status(`已保存（${new Date().toLocaleTimeString()}）`);
    renderList();
  } catch (e) { toast(e.message, 'error'); }
}

async function add(template) {
  if (list.length >= MAX_SIGNATURES) return toast(`最多 ${MAX_SIGNATURES} 个签名`, 'error');
  const s = { ...newSignature(list.length + 1), ...(template || {}) };
  list.push(s);
  list = await saveSignatures(list);
  dirty = false;
  await select(s.id);
}

async function importHtml() {
  const file = await pickFile('.html,.htm,text/html');
  if (!file) return;
  const text = await file.text();
  const html = trimEmptyEdges(sanitizeSignatureHtml(text));
  if (!html) return toast('文件中没有可用的签名内容', 'error');
  await add({ name: file.name.replace(/\.html?$/i, '').slice(0, 60), html, purpose: '从文件导入' });
  toast('已导入，请检查后保存', 'ok');
}

async function remove() {
  const s = current();
  if (!s || !confirm(`删除签名“${s.name}”？`)) return;
  list = list.filter(x => x.id !== s.id);
  list = await saveSignatures(list);
  dirty = false;
  currentId = null;
  renderList();
  if (list.length) select(list[0].id); else $('editorPane').hidden = true;
}

function exportHtml() {
  const s = current();
  if (!s) return;
  const lh = editor.style.lineHeight ? ` style="line-height:${editor.style.lineHeight}"` : '';
  download(`${s.name}.html`, `<!DOCTYPE html>\n<html><head><meta charset="UTF-8"><title>${s.name.replace(/</g, '')}</title></head><body><div class="moz-signature"${lh}>${cleanHtml()}</div></body></html>\n`, 'text/html');
}

function bind() {
  editor.addEventListener('keyup', rememberRange);
  editor.addEventListener('mouseup', rememberRange);
  editor.addEventListener('input', markDirty);
  editor.addEventListener('click', e => selectImage(e.target.tagName === 'IMG' ? e.target : null));
  document.addEventListener('selectionchange', () => { if (document.activeElement === editor) rememberRange(); });
  for (const b of $('toolbar').querySelectorAll('button[data-cmd]')) {
    b.addEventListener('mousedown', e => e.preventDefault()); // 保持编辑区选区
    b.addEventListener('click', () => exec(b.dataset.cmd));
  }
  $('fontName').addEventListener('change', e => { if (e.target.value) exec('fontName', e.target.value); e.target.value = ''; });
  $('fontSize').addEventListener('change', e => { if (e.target.value) applyFontSize(e.target.value); e.target.value = ''; });
  $('lineHeight').addEventListener('change', e => { if (e.target.value) applyLineHeight(e.target.value); e.target.value = ''; });
  $('foreColor').addEventListener('change', e => exec('foreColor', e.target.value));
  $('hiliteColor').addEventListener('change', e => exec('hiliteColor', e.target.value));
  $('link').addEventListener('mousedown', e => e.preventDefault());
  $('link').addEventListener('click', () => {
    rememberRange();
    const url = prompt('链接地址（https://、mailto: 或 tel:）', 'https://');
    if (!url) return;
    if (!/^(https?:|mailto:|tel:)/i.test(url.trim())) return toast('只允许 https://、http://、mailto: 或 tel: 链接', 'error');
    exec('createLink', url.trim());
  });
  $('image').addEventListener('click', insertImage);
  $('imgWidth').addEventListener('change', e => {
    if (!selectedImg) return;
    const w = Math.max(16, Math.min(1200, Number(e.target.value) || 0));
    selectedImg.setAttribute('width', w);
    selectedImg.removeAttribute('height');
    selectedImg.style.width = '';
    selectedImg.style.height = '';
    markDirty();
  });
  $('imgRemove').addEventListener('click', () => { selectedImg?.remove(); selectImage(null); markDirty(); });
  $('toggleSource').addEventListener('click', () => showSource($('source').hidden));
  $('source').addEventListener('input', markDirty);
  for (const id of ['name', 'purpose']) $(id).addEventListener('input', markDirty);
  $('save').addEventListener('click', save);
  $('add').addEventListener('click', () => add());
  $('duplicate').addEventListener('click', () => { const s = current(); if (s) add({ name: `${$('name').value} 副本`.slice(0, 60), purpose: $('purpose').value, html: cleanHtml(), lineHeight: editor.style.lineHeight }); });
  $('importHtml').addEventListener('click', importHtml);
  $('exportHtml').addEventListener('click', exportHtml);
  $('remove').addEventListener('click', remove);
  $('openOptions').addEventListener('click', () => messenger.runtime.openOptionsPage());
  window.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } });
  window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
}
