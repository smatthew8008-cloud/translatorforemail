// 工作台：来信对照阅读 → 创建回复 → DeepL 式双栏实时翻译编写；新邮件同样使用双栏编写。
// 实时翻译用便宜的服务（默认 DeepSeek），“重新生成”可换更强的服务；手改过的译文行不会被覆盖。

import { openStore, shareChecker, h, toast } from '../src/app.js';
import { loadSettings, saveSettings, runtimeSettings, profileReady, isCloudProfile, requestHostPermission } from '../src/settings/settings.js';
import { translateSegments, validateAssembled } from '../src/ai/segments.js';
import { runTask, analyze } from '../src/ai/pipeline.js';
import { ERROR_TEXT } from '../src/ai/errors.js';
import { hasBlocking } from '../src/validation/terms.js';
import { readDraft, userPartText, applyToDraft, undoApply, composeTabExists, createReplyDraft } from '../src/compose/compose.js';
import { readMessage } from '../src/compose/message.js';
import { ask } from './entry-editor.js';
import { createTermPanel } from './term-panel.js';
import { isFreeModel } from '../src/ai/providers/opencode.js';
import { loadSignatures, signatureBlock, signatureText } from '../src/signatures/signatures.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const composeTabId = params.has('compose') ? Number(params.get('compose')) : null;
const messageId = params.has('message') ? Number(params.get('message')) : null;
const dlg = $('dlg');
const LANG_LABEL = { en: '英文', de: '德文', zh: '中文' };

const state = {
  settings: null, store: null, index: null, canShare: null,
  mode: composeTabId != null ? 'new' : messageId != null ? 'reply' : 'standalone',
  sessionChoices: {},
  cache: new Map(), overrides: new Map(),
  incomingCache: new Map(), incoming: null, message: null,
  run: null, req: null, liveSeq: 0, liveAbort: null, liveTimer: null, composing: false,
  lastSubjectSrc: '', subjectEdited: false,
  draftVersion: null, undoStack: [], replyTabId: null,
  sessionId: crypto.randomUUID()   // OpenCode Go 要求同一会话发送固定标识
};

let terms;

init().catch(e => { console.error(e); toast(`初始化失败：${e.message}`, 'error'); });

async function init() {
  state.settings = await loadSettings();
  state.store = await openStore();
  await refreshIndex();
  fillProfileSelects();
  $('targetLang').value = state.settings.defaultTargetLang;
  $('tone').value = state.settings.defaultTone;
  terms = createTermPanel({
    store: state.store, dlg, getIndex: () => state.index, targetLang: () => currentTargetLang(), ctx,
    sessionChoices: state.sessionChoices,
    onChoice: () => { renderTerms(); scheduleLive(0); },
    onDictionaryChanged: async () => { await refreshIndex(); renderTerms(); scheduleLive(0); if (state.incoming) translateIncoming(false); },
    showSide: () => $('layout').classList.remove('noside')
  });
  bindEvents();

  if (state.mode === 'reply') {
    $('modeChip').textContent = '来信';
    $('incomingSec').hidden = false;
    state.message = await readMessage(messageId);
    $('inFrom').textContent = state.message.author;
    $('inSubject').textContent = state.message.subject;
    $('editorTitle').textContent = '写回复';
    $('subjectSrc').placeholder = '可选：中文新主题（留空则用 Re: 原主题）';
    $('subjectOut').value = defaultReplySubject();
    $('applySubjectOnWrite').checked = false; // 回复：主题按需应用
    $('actionsNew').hidden = true;
    $('actionsReply').hidden = false;
    $('importDraft').hidden = true;
    renderIncoming();
    translateIncoming(false);
  } else if (state.mode === 'new') {
    $('modeChip').textContent = `撰写窗口 #${composeTabId}`;
    $('editorSec').hidden = false;
    state.draftVersion = (await readDraft(composeTabId)).version;
  } else {
    $('modeChip').textContent = '独立窗口（仅复制）';
    $('editorSec').hidden = false;
    $('actionsNew').hidden = true;
    $('importDraft').hidden = true;
  }
  updateTargetLabel();
  renderTerms();
  updateWriteButtons();
  checkLiveReady();
}

// ---------- 服务选择 ----------
function fillProfileSelects() {
  const opts = sel => Object.entries(state.settings.profiles).map(([id, p]) => h('option', { value: id, selected: id === sel }, p.label + (p.model ? ` · ${p.model}` : '')));
  $('liveProfile').replaceChildren(...opts(state.settings.liveProfile));
  $('regenProfile').replaceChildren(...opts(state.settings.regenProfile));
}

async function checkLiveReady() {
  const id = $('liveProfile').value;
  const r = await profileReady(state.settings, id);
  const banner = $('banner');
  if (r.ok) { banner.hidden = true; setDot('ok', `实时翻译：${state.settings.profiles[id].label}`); return true; }
  setDot('warn', r.reason);
  banner.replaceChildren(h('span', {}, `实时翻译服务“${state.settings.profiles[id].label}”不可用：${r.reason}。`),
    r.needsPermission ? h('button', { class: 'primary', onclick: async () => { if (await requestHostPermission(state.settings.profiles[id].baseUrl)) { await checkLiveReady(); scheduleLive(0); } } }, '授权访问') : null,
    h('button', { onclick: () => messenger.runtime.openOptionsPage() }, '去设置'),
    h('span', { class: 'muted' }, '也可以在右上角改选其他已配置的服务。'));
  banner.hidden = false;
  return false;
}

function setDot(kind, title) { $('liveDot').className = `dot ${kind}`; $('liveDot').title = title; }

async function ensureConsent(profileId) {
  const p = state.settings.profiles[profileId];
  if (!isCloudProfile(p)) return true;
  const host = new URL(p.baseUrl).host;
  const key = `${profileId}@${host}`;
  if (state.settings.cloudConsent?.[key]) return true;
  const choice = await ask(dlg, [h('h2', {}, `首次使用 ${p.label}`),
    h('p', {}, `翻译时会把以下内容发送到 ${host}：`),
    h('ul', {}, h('li', {}, '您在左侧写的中文（实时翻译时只发送改动的行，并附全文作上下文）'),
      state.mode === 'reply' ? h('li', {}, '您正在查看的这一封来信正文（不含更早引用，除非勾选）') : null,
      h('li', {}, '本次识别到、且许可允许外发的术语对；产品名以占位符代替')),
    h('p', { class: 'muted' }, '不发送附件、其他邮件或整套词库。可随时点“查看发送内容”核对。'),
    p.gateway === 'opencode-go'
      ? h('p', { class: 'issue warn' }, `OpenCode 官方说明：Go 为 OpenCode 及其他编程助手设计，流量受滥用监控。用于邮件翻译存在账号受限的风险，请自行判断。${isFreeModel(p.model) ? `免费模型 ${p.model} 每天约 200 次配额。` : ''}`) : null],
  [{ value: 'cancel', label: '取消' }, { value: 'ok', label: '同意并继续', primary: true }]);
  if (choice !== 'ok') return false;
  state.settings.cloudConsent = { ...(state.settings.cloudConsent || {}), [key]: new Date().toISOString() };
  await saveSettings(state.settings);
  return true;
}

// ---------- 来信对照 ----------
function incomingText() { return $('includeHistory').checked ? state.message.fullText : state.message.text; }
function incomingLang() {
  const t = state.message?.text || '';
  const de = (t.match(/\b(und|der|die|das|nicht|wir|Sie|mit|für|bitte|Angebot)\b|[äöüß]/gi) || []).length;
  const en = (t.match(/\b(and|the|we|you|with|for|please|quotation|order)\b/gi) || []).length;
  return de > en ? 'de' : 'en';
}

function renderIncoming(result) {
  const grid = $('incomingGrid');
  grid.replaceChildren();
  const rows = result ? result.segments.filter(s => s.state !== 'blank')
    : incomingText().split(/\n[ \t]*\n+/).filter(p => p.trim()).map(p => ({ source: p, target: '', state: 'pending' }));
  for (const r of rows) {
    grid.append(h('div', { class: 'r' },
      h('div', { class: 'orig' }, r.source),
      h('div', { class: `tr ${r.target ? '' : 'pending'}` }, r.target || '翻译中…')));
  }
}

async function translateIncoming(force, profileId = $('liveProfile').value) {
  if (!(await profileReady(state.settings, profileId)).ok) { $('inStatus').textContent = '（服务未就绪，见上方提示）'; return; }
  if (!(await ensureConsent(profileId))) return;
  $('inStatus').textContent = '翻译中…';
  try {
    const settings = await runtimeSettings(state.settings, profileId, { sessionId: state.sessionId });
    const r = await translateSegments({ mode: 'incoming', text: incomingText(), sourceLang: incomingLang(), targetLang: 'zh', tone: 'formal' },
      { index: state.index, ctx: ctx(), settings, cache: state.incomingCache, force, canShare: isCloudProfile(state.settings.profiles[profileId]) ? state.canShare : null,
        timeoutMs: state.settings.timeoutSec * 1000, retries: state.settings.retries });
    state.incoming = r;
    renderIncoming(r);
    $('inStatus').textContent = `（${state.settings.profiles[profileId].label}）`;
    if (!state.run) renderTerms();
  } catch (e) {
    $('inStatus').textContent = `失败：${ERROR_TEXT[e.code] || e.message}`;
  }
}

function startReply() {
  $('editorSec').hidden = false;
  $('incomingSec').classList.add('compact');
  $('startReply').hidden = true;
  $('editorSec').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('src').focus();
  renderTerms();
}

// ---------- 实时翻译 ----------
function currentTargetLang() { return $('targetLang').value; }
function updateTargetLabel() { $('tgtLabel').textContent = LANG_LABEL[currentTargetLang()]; }

function ctx() {
  return {
    customer: $('customer').value.trim() || undefined,
    product: $('product').value.trim() || undefined,
    domains: state.settings.defaultDomains,
    sessionChoices: state.sessionChoices
  };
}

function currentReq() {
  return {
    mode: state.mode === 'reply' ? 'reply' : 'new',
    text: $('src').value, sourceLang: 'zh', targetLang: currentTargetLang(), tone: $('tone').value,
    context: state.mode === 'reply' ? incomingText() : '',
    // 中文主题有变化且译文主题没被手改时才翻译主题（回复时为可选的新主题）。
    subject: $('subjectSrc').value.trim() !== state.lastSubjectSrc && !state.subjectEdited ? $('subjectSrc').value.trim() : ''
  };
}

function defaultReplySubject() {
  const s = state.message?.subject || '';
  return /^(re|aw|回复)\s*:/i.test(s) ? s : `Re: ${s}`;
}

function applyTranslatedSubject(t) {
  if (!t) return;
  $('subjectOut').value = state.mode === 'reply' ? `Re: ${t.replace(/^(re|aw)\s*:\s*/i, '')}` : t;
  updateWriteButtons();
}

function scheduleLive(delay = state.settings.liveDelayMs) {
  clearTimeout(state.liveTimer);
  if (state.composing || $('editorSec').hidden) return;
  state.liveTimer = setTimeout(() => runLive(false, $('liveProfile').value), delay);
}

async function runLive(force, profileId) {
  const req = currentReq();
  // “重新生成”时主题也一起用所选服务重译（译文主题被手改过的除外）。
  if (force && !state.subjectEdited && $('subjectSrc').value.trim()) req.subject = $('subjectSrc').value.trim();
  if (!req.text.trim() && !req.subject) { renderTarget(null); return; }
  if (!(await profileReady(state.settings, profileId)).ok) { await checkLiveReady(); return; }
  if (!(await ensureConsent(profileId))) return;
  const seq = ++state.liveSeq;
  state.liveAbort?.abort();
  state.liveAbort = new AbortController();
  setDot('busy', '翻译中');
  $('tgtStatus').textContent = force ? `用 ${state.settings.profiles[profileId].label} 重新生成中…` : '翻译中…';
  try {
    const settings = await runtimeSettings(state.settings, profileId, { sessionId: state.sessionId });
    const r = await translateSegments(req, {
      index: state.index, ctx: ctx(), settings, cache: state.cache, overrides: state.overrides, force,
      signal: state.liveAbort.signal, canShare: isCloudProfile(state.settings.profiles[profileId]) ? state.canShare : null,
      timeoutMs: state.settings.timeoutSec * 1000, retries: force ? state.settings.retries : 0
    });
    if (seq !== state.liveSeq) return; // 已有更新的请求
    if (req.subject) { state.lastSubjectSrc = req.subject; applyTranslatedSubject(r.subject); }
    if (!req.text.trim()) { setDot('ok', '主题已翻译'); $('tgtStatus').textContent = '主题已翻译'; return; }
    state.run = r;
    state.req = req;
    renderTarget(r);
    renderIssues(r.issues, r.notes);
    renderTerms();
    $('showPrompt').disabled = !r.prompt;
    setDot('ok', '已更新');
    const edited = r.segments.filter(s => s.state === 'edited').length;
    $('tgtStatus').textContent = [r.translatedCount ? `已译 ${r.translatedCount} 行` : '无改动', edited ? `${edited} 行手改保留` : '', r.model || ''].filter(Boolean).join(' · ');
  } catch (e) {
    if (seq !== state.liveSeq || e.code === 'cancelled') return;
    setDot('err', e.message);
    $('tgtStatus').textContent = `失败：${ERROR_TEXT[e.code] || e.message}`;
    if (e.code === 'parse_error' && e.raw) {
      ask(dlg, [h('h2', {}, ERROR_TEXT.parse_error), h('pre', { class: 'code' }, e.raw)], [{ value: 'close', label: '关闭', primary: true }]);
    }
  }
  updateWriteButtons();
}

function renderTarget(r) {
  const box = $('tgt');
  box.replaceChildren();
  if (!r) { box.append(h('p', { class: 'muted placeholder' }, '译文会显示在这里，可以直接点击修改。')); state.run = null; updateWriteButtons(); return; }
  for (const s of r.segments) {
    if (s.state === 'blank') { box.append(h('div', { class: 'seg blank' }, ' ')); continue; }
    const by = s.by === 'polish' ? '润色' : s.by && s.by !== $('liveProfile').value ? state.settings.profiles[s.by]?.label || s.by : '';
    const el = h('div', { class: `seg ${s.state}`, contenteditable: 'plaintext-only', spellcheck: 'true', dataset: { key: s.key } },
      s.target || '…');
    if (s.state === 'edited') {
      el.append(h('button', { class: 'revert', contenteditable: 'false', title: '放弃手改，恢复模型译文', onclick: ev => { ev.stopPropagation(); state.overrides.delete(s.key); scheduleLive(0); } }, '↺'));
    } else if (by) el.append(h('span', { class: 'by', contenteditable: 'false' }, by));
    el.addEventListener('input', () => onTargetEdited(el, s.key));
    box.append(el);
  }
}

function segText(el) {
  return [...el.childNodes].filter(n => n.nodeType === 3 || (n.nodeType === 1 && !n.matches('.by,.revert'))).map(n => n.textContent).join('').replace(/ /g, ' ');
}

let revalTimer = null;
function onTargetEdited(el, key) {
  state.overrides.set(key, segText(el));
  el.classList.add('edited');
  clearTimeout(revalTimer);
  revalTimer = setTimeout(revalidate, 300);
}

function assembledTarget() {
  if (!state.run) return '';
  return state.run.segments.map(s => (s.state === 'blank' ? '' : state.overrides.get(s.key) ?? s.target)).join('\n');
}

function revalidate() {
  if (!state.run) return;
  const issues = validateAssembled(state.run.analysis, state.req, assembledTarget());
  state.run.issues = issues;
  state.run.blocking = hasBlocking(issues);
  renderIssues(issues, state.run.notes);
  updateWriteButtons();
}

function renderIssues(issues, notes = []) {
  const box = $('issues');
  box.replaceChildren(...issues.map(i => h('div', { class: `issue ${i.severity}` }, `${i.severity === 'error' ? '✖' : '⚠'} ${i.detail}`)));
  if (!issues.length && state.run) box.append(h('div', { class: 'chip ok' }, '✔ 术语与事实校验通过'));
  $('notes').replaceChildren(notes.length ? h('ul', {}, ...notes.map(n => h('li', {}, `模型提示：${n}`))) : '');
}

function renderTerms() {
  const editorOpen = !$('editorSec').hidden && $('src').value.trim();
  let occ;
  if (editorOpen) occ = analyze({ task: 'translate', text: $('src').value, sourceLang: 'zh', targetLang: currentTargetLang() }, state.index, ctx()).occurrences;
  else if (state.message) occ = analyze({ task: 'translate', text: incomingText(), sourceLang: incomingLang(), targetLang: 'zh' }, state.index, ctx()).occurrences;
  else occ = [];
  terms?.renderOccurrences(occ);
}

async function refreshIndex() {
  state.index = await state.store.index({ refresh: true });
  state.canShare = await shareChecker(state.store);
  $('termStats').textContent = `本地词库 ${state.index.size} 条`;
}

// ---------- 写入邮件 ----------
function textToWrite() {
  let body = assembledTarget();
  if ($('bilingual').checked && $('src').value.trim()) body = `${body}\n\n——— 中文原文 ———\n${$('src').value}`;
  return body;
}

function updateWriteButtons() {
  const ready = !!state.run && !!assembledTarget().trim() && !state.run.segments.some(s => s.state === 'pending');
  const blocked = !ready || state.run.blocking;
  for (const id of ['writeReplace', 'writeTop', 'writeReply', 'copy', 'polish']) {
    $(id).disabled = id === 'copy' || id === 'polish' ? !ready : blocked;
    $(id).title = state.run?.blocking && id !== 'copy' ? '存在未解决的术语/占位符冲突，请先修正译文' : '';
  }
  $('writeSubject').disabled = !$('subjectOut').value.trim();
  $('undo').disabled = !state.undoStack.length;
}

// ---------- 签名 ----------
async function loadSignatureOptions() {
  state.signatures = await loadSignatures();
  const key = `tbai-sig-choice-${state.mode}`;
  let saved = '';
  try { saved = localStorage.getItem(key) || ''; } catch { /* 无痕环境 */ }
  $('sigSelect').replaceChildren(h('option', { value: '' }, '不附加签名'),
    ...state.signatures.map(s => h('option', { value: s.id, selected: s.id === saved }, s.purpose ? `${s.name}（${s.purpose}）` : s.name)));
  $('sigInsert').disabled = !state.signatures.length;
}

function chosenSignature() {
  return state.signatures?.find(s => s.id === $('sigSelect').value) || null;
}

function signatureExtras() {
  const sig = chosenSignature();
  return sig ? { appendHtml: signatureBlock(sig), appendText: signatureText(sig.html) } : {};
}

async function insertSignatureAtCursor() {
  const sig = chosenSignature() || state.signatures?.[0];
  if (!sig) return toast('还没有签名，请先在“管理签名”中创建', 'error');
  const tabId = state.mode === 'reply' ? state.replyTabId : composeTabId;
  if (tabId == null || !(await composeTabExists(tabId))) {
    return toast(state.mode === 'reply' ? '请先“写入回复草稿”，再插入签名' : '撰写窗口已关闭', 'error');
  }
  const d = await messenger.compose.getComposeDetails(tabId);
  const r = await messenger.tabs.sendMessage(tabId, { type: 'tbai:insert', mode: 'cursor', plain: !!d.isPlainText, html: signatureBlock(sig), text: `\n${signatureText(sig.html)}\n` }).catch(() => null);
  if (!r?.ok) return toast('插入失败：请先在撰写窗口正文中点一下要插入的位置', 'error');
  if (state.mode === 'new') state.draftVersion = (await readDraft(tabId)).version;
  toast(`已在撰写窗口光标处插入签名“${sig.name}”`, 'ok');
}

async function writeNew(mode) {
  if (!(await composeTabExists(composeTabId))) return toast('撰写窗口已关闭，请复制译文后手动粘贴。', 'error');
  const opts = {
    mode, body: textToWrite(), subject: $('subjectOut').value, expectedVersion: state.draftVersion,
    applySubject: $('applySubjectOnWrite').checked, ...(mode === 'subject' ? {} : signatureExtras())
  };
  let r = await applyToDraft(composeTabId, opts);
  if (!r.ok && r.reason === 'draft_changed') {
    const c = await ask(dlg, [h('h2', {}, '撰写窗口中的草稿已被修改'), h('p', {}, '为避免覆盖您的改动，尚未写入。“仍然写入”后可撤销。')],
      [{ value: 'cancel', label: '取消', primary: true }, { value: 'force', label: '仍然写入' }]);
    if (c !== 'force') return;
    r = await applyToDraft(composeTabId, { ...opts, force: true });
  }
  if (!r.ok) return toast(`写入失败：${r.reason}`, 'error');
  state.undoStack.push({ undo: r.undo, afterVersion: r.afterVersion });
  state.draftVersion = r.afterVersion;
  updateWriteButtons();
  toast('已写入撰写窗口，请检查后自行发送。', 'ok');
}

async function undo() {
  const last = state.undoStack[state.undoStack.length - 1];
  if (!last) return;
  let r = await undoApply(last.undo, { afterVersion: last.afterVersion });
  if (!r.ok) {
    const c = await ask(dlg, [h('h2', {}, '写入后草稿又被修改过'), h('p', {}, '撤销会恢复到写入前的主题和正文，之后的修改会丢失。')],
      [{ value: 'cancel', label: '取消', primary: true }, { value: 'force', label: '仍然恢复' }]);
    if (c !== 'force') return;
    await undoApply(last.undo, { force: true });
  }
  state.undoStack.pop();
  state.draftVersion = (await readDraft(composeTabId)).version;
  updateWriteButtons();
  toast('已恢复', 'ok');
}

async function writeReply() {
  const body = textToWrite();
  const subject = $('subjectOut').value.trim();
  const extra = { subject, applySubject: $('applySubjectOnWrite').checked, ...signatureExtras() };
  if (state.replyTabId != null && await composeTabExists(state.replyTabId)) {
    const r = await applyToDraft(state.replyTabId, { mode: 'replaceUserPart', body, expectedVersion: state.draftVersion, force: true, ...extra });
    if (!r.ok) return toast(`更新回复草稿失败：${r.reason}`, 'error');
    state.draftVersion = (await readDraft(state.replyTabId)).version;
    toast('已更新回复草稿（引用保留）', 'ok');
    return;
  }
  const r = await createReplyDraft(messageId, body, extra);
  if (!r.ok) return toast(`创建回复草稿失败：${r.reason}`, 'error');
  state.replyTabId = r.tabId;
  state.draftVersion = (await readDraft(r.tabId)).version;
  $('writeReply').textContent = '更新回复草稿';
  $('replyInfo').textContent = '已创建回复草稿（收件人为原发件人）。继续修改后点“更新回复草稿”。';
  toast('已创建回复草稿，请检查后自行发送。', 'ok');
}

async function polish() {
  const profileId = $('regenProfile').value;
  if (!(await profileReady(state.settings, profileId)).ok) return toast(`“${state.settings.profiles[profileId].label}”未就绪，请先在设置中配置`, 'error');
  if (!(await ensureConsent(profileId))) return;
  const current = assembledTarget();
  $('tgtStatus').textContent = `用 ${state.settings.profiles[profileId].label} 润色中…`;
  try {
    const settings = await runtimeSettings(state.settings, profileId, { sessionId: state.sessionId });
    const run = await runTask({ task: 'polish', sourceLang: currentTargetLang(), targetLang: currentTargetLang(), tone: $('tone').value, text: current },
      { index: state.index, ctx: ctx(), settings, allowUnresolved: true, timeoutMs: state.settings.timeoutSec * 1000, retries: state.settings.retries });
    // 按非空行对齐（模型常会省略空行）
    const lines = run.result.body.replace(/\r\n?/g, '\n').split('\n').filter(l => l.trim());
    const segs = state.run.segments.filter(s => s.state !== 'blank');
    const aligned = lines.length === segs.length;
    const cur = s => state.overrides.get(s.key) ?? s.target;
    const choice = await ask(dlg, [h('h2', {}, `润色结果（${state.settings.profiles[profileId].label}）`),
      h('div', { class: 'cols-head' }, h('span', {}, '当前译文'), h('span', {}, '润色后')),
      aligned
        ? h('div', { class: 'grid2' }, ...segs.map((s, k) => h('div', { class: 'r' }, h('div', {}, cur(s)), h('div', { style: cur(s) === lines[k] ? '' : 'background:var(--ok-bg)' }, lines[k]))))
        : h('div', { class: 'grid2' }, h('div', { class: 'r' }, h('div', {}, current), h('div', {}, run.result.body))),
      aligned ? null : h('p', { class: 'issue warn' }, '润色结果的行数与原文不一致，不能逐行采用；可复制后手动粘贴。'),
      ...run.issues.map(i => h('div', { class: `issue ${i.severity}` }, i.detail))],
    aligned ? [{ value: 'cancel', label: '不采用' }, { value: 'ok', label: '采用润色结果', primary: true }]
      : [{ value: 'copy', label: '复制润色结果' }, { value: 'cancel', label: '关闭', primary: true }]);
    if (choice === 'copy') await navigator.clipboard.writeText(run.result.body);
    if (choice === 'ok') {
      // 润色结果作为普通译文（标注“润色”），不锁定：之后可以再次润色、重新生成或继续手改。
      segs.forEach((s, k) => { state.cache.set(s.key, { text: lines[k], by: 'polish' }); state.overrides.delete(s.key); });
      await runLive(false, $('liveProfile').value);
      $('tgt').scrollIntoView({ behavior: 'smooth', block: 'start' });
      $('tgt').querySelector('.seg')?.focus();
      toast('已采用润色结果，可继续修改、再次润色或重新生成', 'ok');
      return;
    }
    $('tgtStatus').textContent = '';
  } catch (e) {
    $('tgtStatus').textContent = `润色失败：${ERROR_TEXT[e.code] || e.message}`;
  }
}

function showPrompt() {
  const p = state.run?.prompt;
  if (!p) return;
  ask(dlg, [h('h2', {}, '最近一次发送给模型的内容'), h('h3', {}, 'system'), h('pre', { class: 'code' }, p.system), h('h3', {}, 'user'), h('pre', { class: 'code' }, p.user)],
    [{ value: 'close', label: '关闭', primary: true }]);
}

// ---------- 事件 ----------
function selectionFromTextarea(el) {
  return el.value.slice(el.selectionStart, el.selectionEnd).trim();
}

function bindEvents() {
  const src = $('src');
  src.addEventListener('compositionstart', () => { state.composing = true; });
  src.addEventListener('compositionend', () => { state.composing = false; scheduleLive(); });
  src.addEventListener('input', () => { if (!state.composing) scheduleLive(); });
  src.addEventListener('mouseup', () => { const s = selectionFromTextarea(src); if (s && s.length <= 60) terms.fill({ zh: s }); });
  $('tgt').addEventListener('mouseup', () => { const s = window.getSelection().toString().trim(); if (s && s.length <= 80) terms.fill({ [currentTargetLang()]: s }); });
  $('incomingGrid').addEventListener('mouseup', ev => {
    const s = window.getSelection().toString().trim();
    if (!s || s.length > 80) return;
    terms.fill(ev.target.closest('.tr') ? { zh: s } : { [incomingLang()]: s });
  });
  $('subjectSrc').addEventListener('input', () => {
    state.subjectEdited = false;
    // 回复时清空中文主题 → 恢复“Re: 原主题”
    if (state.mode === 'reply' && !$('subjectSrc').value.trim()) { state.lastSubjectSrc = ''; $('subjectOut').value = defaultReplySubject(); }
    scheduleLive();
  });
  $('subjectOut').addEventListener('input', () => { state.subjectEdited = true; updateWriteButtons(); });
  for (const id of ['targetLang', 'tone', 'customer', 'product']) $(id).addEventListener('change', () => { updateTargetLabel(); renderTerms(); scheduleLive(0); });
  $('liveProfile').addEventListener('change', async () => { state.settings.liveProfile = $('liveProfile').value; await saveSettings(state.settings); if (await checkLiveReady()) scheduleLive(0); });
  $('regenProfile').addEventListener('change', async () => { state.settings.regenProfile = $('regenProfile').value; await saveSettings(state.settings); });
  $('regen').addEventListener('click', () => {
    if (!$('editorSec').hidden && $('src').value.trim()) runLive(true, $('regenProfile').value);
    else if (state.message) translateIncoming(true, $('regenProfile').value);
  });
  $('inRegen').addEventListener('click', () => translateIncoming(true, $('regenProfile').value));
  $('includeHistory').addEventListener('change', () => { renderIncoming(); translateIncoming(false); });
  $('startReply').addEventListener('click', startReply);
  $('toggleSide').addEventListener('click', () => $('layout').classList.toggle('noside'));
  $('openOptions').addEventListener('click', () => messenger.runtime.openOptionsPage());
  $('openSigs').addEventListener('click', () => messenger.tabs.create({ url: messenger.runtime.getURL('ui/signatures.html') }));
  $('importDraft').addEventListener('click', async () => {
    const d = await readDraft(composeTabId);
    src.value = userPartText(d);
    if (d.subject && !$('subjectOut').value) $('subjectOut').value = d.subject;
    scheduleLive(0);
  });
  $('writeReplace').addEventListener('click', async () => {
    const c = await ask(dlg, [h('h2', {}, '写入邮件'), h('p', {}, '用译文替换撰写窗口正文中您输入的部分；签名、引用和附件保持不变。可撤销。')],
      [{ value: 'cancel', label: '取消' }, { value: 'ok', label: '写入', primary: true }]);
    if (c === 'ok') writeNew('replaceUserPart');
  });
  $('writeTop').addEventListener('click', () => writeNew('top'));
  $('writeSubject').addEventListener('click', () => writeNew('subject'));
  $('undo').addEventListener('click', undo);
  $('writeReply').addEventListener('click', writeReply);
  $('polish').addEventListener('click', polish);
  $('copy').addEventListener('click', () => navigator.clipboard.writeText(textToWrite()).then(() => toast('已复制', 'ok')));
  $('showPrompt').addEventListener('click', showPrompt);
  $('sigSelect').addEventListener('change', () => { try { localStorage.setItem(`tbai-sig-choice-${state.mode}`, $('sigSelect').value); } catch { /* 无痕环境 */ } });
  $('sigInsert').addEventListener('click', insertSignatureAtCursor);
  $('sigManage').addEventListener('click', () => messenger.tabs.create({ url: messenger.runtime.getURL('ui/signatures.html') }));
  loadSignatureOptions();
  messenger.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'local' && changes.settings) { state.settings = await loadSettings(); fillProfileSelects(); checkLiveReady(); }
    if (area === 'local' && changes.signatures) loadSignatureOptions();
  });
  window.addEventListener('focus', async () => { await refreshIndex(); checkLiveReady(); });
}
