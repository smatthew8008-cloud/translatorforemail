import { openStore, shareChecker, h, toast } from '../src/app.js';
import { loadSettings, saveSettings, runtimeSettings, isCloud, hasHostPermission } from '../src/settings/settings.js';
import { runTask, revalidate, analyze, PROVIDERS } from '../src/ai/pipeline.js';
import { TASKS } from '../src/ai/prompt.js';
import { ERROR_TEXT } from '../src/ai/errors.js';
import { describeCandidate } from '../src/terminology/engine.js';
import { DOMAINS } from '../src/terminology/model.js';
import { readDraft, userPartText, getSelection, applyToDraft, undoApply, composeTabExists, createReplyDraft } from '../src/compose/compose.js';
import { readMessage } from '../src/compose/message.js';
import { editEntry, ask } from './entry-editor.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const composeTabId = params.has('compose') ? Number(params.get('compose')) : null;
const messageId = params.has('message') ? Number(params.get('message')) : null;
const dlg = $('dlg');

const state = {
  settings: null, store: null, index: null, canShare: null,
  sessionChoices: {},            // 本封邮件中用户对歧义词的选择 surface → entryId
  run: null, req: null,
  genSeq: 0, abort: null,
  draftVersion: null, selectionText: null,
  undoStack: [],
  message: null,
  composing: false
};

const COMPOSE_TASKS = ['compose', 'translate', 'polish', 'tone'];
const MESSAGE_TASKS = ['translate_incoming', 'reply'];

init().catch(e => { console.error(e); toast(`初始化失败：${e.message}`, 'error'); });

async function init() {
  state.settings = await loadSettings();
  state.store = await openStore();
  await refreshIndex();
  const tasks = messageId ? MESSAGE_TASKS : COMPOSE_TASKS;
  $('task').replaceChildren(...tasks.map(t => h('option', { value: t }, TASKS[t])));
  $('targetLang').value = state.settings.defaultTargetLang;
  $('tone').value = state.settings.defaultTone;
  updateServiceChip();

  if (messageId) {
    $('bound').textContent = '来信模式';
    $('incomingPanel').hidden = false;
    $('draftButtons').hidden = true;
    for (const id of ['applyTop', 'applyCursor', 'applySelection', 'applyReplace', 'applySubject', 'undo', 'bilingualInsert']) hideApply(id);
    state.message = await readMessage(messageId);
    $('incomingMeta').textContent = `${state.message.author} · ${state.message.subject}`;
    showIncoming();
  } else if (composeTabId != null) {
    $('bound').textContent = `绑定撰写窗口 #${composeTabId}`;
    $('createReply').hidden = true;
    const d = await readDraft(composeTabId);
    state.draftVersion = d.version;
  } else {
    $('bound').textContent = '未绑定邮件（仅查询/复制）';
    $('draftButtons').hidden = true;
    for (const id of ['applyTop', 'applyCursor', 'applySelection', 'applyReplace', 'applySubject', 'undo', 'createReply']) hideApply(id);
  }
  onTaskChange();
  bindEvents();
  renderResultState();
}

function hideApply(id) { const el = $(id); (el.closest('label') || el).hidden = true; }

async function refreshIndex() {
  state.index = await state.store.index({ refresh: true });
  state.canShare = await shareChecker(state.store);
  $('termStats').textContent = `本地词库 ${state.index.size} 条`;
}

function ctx() {
  return {
    customer: $('customer').value.trim() || undefined,
    product: $('product').value.trim() || undefined,
    domains: state.settings.defaultDomains,
    sessionChoices: state.sessionChoices
  };
}

function currentReq() {
  const task = $('task').value;
  const targetLang = task === 'translate_incoming' ? 'zh' : $('targetLang').value;
  let sourceLang = $('sourceLang').value;
  if (task === 'compose' || task === 'reply') sourceLang = 'zh';
  if (task === 'polish' || task === 'tone') sourceLang = targetLang;
  if (task === 'translate_incoming') sourceLang = guessLang(state.message?.text || '');
  const req = { task, sourceLang, targetLang, tone: $('tone').value, text: $('input').value };
  if (task === 'translate_incoming') { req.context = incomingText(); req.text = ''; req.summarize = $('summarize').checked; }
  if (task === 'reply') req.context = incomingText();
  return req;
}

function incomingText() {
  return $('includeHistory').checked ? state.message.fullText : state.message.text;
}
function showIncoming() { $('incomingText').textContent = incomingText(); scheduleDetect(); }

function guessLang(text) {
  const de = (text.match(/\b(und|der|die|das|nicht|wir|Sie|mit|für|bitte|Angebot)\b|[äöüß]/gi) || []).length;
  const en = (text.match(/\b(and|the|we|you|with|for|please|quotation|order)\b/gi) || []).length;
  return de > en ? 'de' : 'en';
}

function onTaskChange() {
  const task = $('task').value;
  $('srcLangWrap').hidden = task !== 'translate';
  $('summarizeWrap').hidden = task !== 'translate_incoming';
  $('targetLang').disabled = task === 'translate_incoming';
  $('input').hidden = task === 'translate_incoming';
  $('inputTitle').textContent = {
    compose: '中文要点', translate: '待翻译文本', polish: '待润色文本（目标语言）', tone: '待调整语气的文本（目标语言）',
    translate_incoming: '将翻译左侧来信（只使用这一封）', reply: '中文回复意图'
  }[task];
  $('createReply').hidden = task !== 'reply';
  scheduleDetect();
}

// ---------- 术语识别与候选 ----------
let detectTimer = null;
function scheduleDetect() {
  clearTimeout(detectTimer);
  if (state.composing) return; // 输入法组词期间不检索
  detectTimer = setTimeout(renderTerms, 350);
}

function renderTerms() {
  const req = currentReq();
  const a = analyze(req, state.index, ctx());
  const groups = new Map();
  for (const o of a.occurrences) {
    if (!groups.has(o.text)) groups.set(o.text, { ...o, count: 0 });
    groups.get(o.text).count++;
  }
  const list = $('termList');
  list.replaceChildren();
  if (!groups.size) list.append(h('p', { class: 'muted' }, '未识别到词库中的术语。可在下方查询，或把常用名称加入我的词典。'));
  for (const g of groups.values()) list.append(termCard(g, req));
  state.lastAnalysis = a;
}

const DECISION_CHIP = {
  locked: ['lock', '固定译法'], chosen: ['lock', '本封已选'], suggested: ['ok', '建议'],
  ambiguous: ['warn', '需选择'], missing_target: ['err', '缺译法'], reference: ['', '分类参考'], none: ['', '未收录']
};

function termCard(occ, req) {
  const d = occ.decision;
  const [cls, label] = DECISION_CHIP[d.type] || ['', d.type];
  const open = d.type === 'ambiguous' || d.type === 'missing_target';
  const cands = h('div', { hidden: !open }, ...occ.candidates.slice(0, 3).map(c => candCard(c, req, occ.text)),
    occ.candidates.length > 3 ? moreButton(occ, req) : null);
  return h('div', { class: 'term' },
    h('div', { class: 'head' },
      h('span', { class: 'surface' }, occ.text), occ.count > 1 ? h('span', { class: 'muted' }, `×${occ.count}`) : null,
      h('span', { class: `chip ${cls}` }, label),
      d.targetText ? h('span', {}, '→ ', h('b', {}, d.targetText)) : h('span', { class: 'muted' }, d.reason || ''),
      h('button', { onclick: () => { cands.hidden = !cands.hidden; } }, `候选 ${occ.candidates.length}`)),
    cands);
}

function moreButton(occ, req) {
  const b = h('button', {
    onclick: () => { b.replaceWith(...occ.candidates.slice(3).map(c => candCard(c, req, occ.text))); }
  }, `展开其余 ${occ.candidates.length - 3} 个`);
  return b;
}

function candCard(c, req, surface) {
  const info = describeCandidate(c);
  const name = (lang, label) => [h('b', {}, label), info[lang] ? h('span', {}, info[lang]) : h('span', { class: 'missing' }, `缺少${label}译法`)];
  const target = req.targetLang;
  return h('div', { class: 'cand' },
    h('div', { class: 'names' }, ...name('zh', '中'), ...name('en', '英'), ...name('de', '德')),
    info.definition ? h('div', { class: 'muted' }, info.definition) : null,
    h('div', {},
      ...info.domains.map(dm => h('span', { class: 'chip' }, DOMAINS[dm] || dm)),
      h('span', { class: 'chip' }, info.layer), h('span', { class: `chip ${info.locked ? 'lock' : ''}` }, info.locked ? `锁定:${info.locked}` : info.status),
      h('span', { class: 'muted' }, ` 来源 ${info.source}`)),
    h('div', { class: 'muted' }, `推荐原因：${info.reason}`),
    h('div', { class: 'actions row' },
      surface ? h('button', { onclick: () => { state.sessionChoices[surface] = info.id; renderTerms(); } }, '本封邮件采用') : null,
      composeTabId != null && info[target] ? h('button', { onclick: () => insertTerm(info, target, surface) }, `插入${target === 'de' ? '德文' : target === 'en' ? '英文' : '中文'}`) : null,
      h('button', { onclick: () => navigator.clipboard.writeText(info[target] || info.en || info.zh || '') }, '复制'),
      h('button', { onclick: () => addToDictionary(c.entry) }, '加入我的词典')));
}

async function insertTerm(info, lang, surface) {
  const r = await applyToDraft(composeTabId, { mode: 'cursor', body: info[lang] });
  if (!r.ok) return toast(`插入失败：${reasonText(r.reason)}`, 'error');
  if (surface) state.sessionChoices[surface] = info.id;
  pushUndo(r);
  toast(`已插入“${info[lang]}”`, 'ok');
}

async function addToDictionary(entry) {
  const initial = entry && entry.layer !== 'user' && entry.layer !== 'scoped'
    ? { terms: entry.terms, domains: entry.domains, notes: `参考：${entry.sourceId}${entry.sourceRef ? ' ' + entry.sourceRef : ''}` }
    : entry || {};
  const saved = await editEntry(dlg, initial);
  if (!saved) return;
  await state.store.putUserEntry(saved);
  await refreshIndex();
  renderTerms();
  toast('已保存到我的词典', 'ok');
}

let lookupTimer = null;
function runLookup() {
  const q = $('lookup').value;
  const req = currentReq();
  const res = state.index.lookup(q, { ctx: { ...ctx(), targetLang: req.targetLang } });
  const box = $('lookupResults');
  box.replaceChildren();
  if (!q.trim()) return;
  if (!res.length) {
    box.append(h('p', { class: 'muted' }, `本地词库未收录“${q}”。`), h('button', { onclick: () => addToDictionary({ terms: { zh: /[㐀-鿿]/.test(q) ? [{ text: q }] : [], en: /[㐀-鿿]/.test(q) ? [] : [{ text: q }] } }) }, '新建词条'));
    return;
  }
  for (const c of res.slice(0, 10)) box.append(candCard(c, req, null));
}

// ---------- 生成 ----------
async function generate() {
  const req = currentReq();
  if (!req.text.trim() && !req.context?.trim()) return toast('请先输入内容', 'error');
  if (req.task !== 'translate_incoming' && !req.text.trim()) return toast('请先输入内容', 'error');
  const settings = await runtimeSettings(state.settings);

  if (isCloud(state.settings)) {
    if (!navigator.onLine) return toast('当前离线：云端生成不可用；本地术语查询与词库编辑仍可使用。', 'error');
    if (!(await hasHostPermission(settings.baseUrl))) return toast(ERROR_TEXT.no_permission, 'error');
    if (!(await ensureConsent(req, settings))) return;
  }

  let allowUnresolved = false;
  const pre = analyze(req, state.index, ctx());
  if (pre.unresolved.length) {
    const choice = await ask(dlg, [h('h2', {}, '有术语尚未确定'),
      h('ul', {}, ...pre.unresolved.map(u => h('li', {}, `“${u.surface}”：${u.reason}`))),
      h('p', { class: 'muted' }, '建议先在“术语”栏为每个词选择候选或补充译法。也可以继续生成：这些词不受约束，结果中会标记为需复核。')],
    [{ value: 'cancel', label: '返回选择', primary: true }, { value: 'go', label: '忽略并继续' }]);
    if (choice !== 'go') return;
    allowUnresolved = true;
  }

  const seq = ++state.genSeq;
  state.abort = new AbortController();
  if (composeTabId != null) state.draftVersion = (await readDraft(composeTabId)).version;
  setBusy(true, settings.provider === 'mock' ? '模拟生成中…' : '生成中…');
  try {
    const run = await runTask(req, {
      index: state.index, ctx: ctx(), settings, signal: state.abort.signal,
      timeoutMs: state.settings.timeoutSec * 1000, retries: state.settings.retries, allowUnresolved,
      canShare: isCloud(state.settings) ? state.canShare : null,
      onAttempt: n => { if (n > 1) setStatus(`第 ${n} 次尝试…`); }
    });
    if (seq !== state.genSeq) return; // 迟到的响应：已被取消或被新请求取代
    state.run = run;
    state.req = req;
    $('subject').value = run.result.subject;
    $('body').value = run.result.body;
    $('sourceView').value = req.task === 'translate_incoming' ? req.context : req.text;
    renderIssues(run.issues, run.result);
    $('showPrompt').disabled = false;
    setStatus(`完成（${run.model || settings.provider}）${run.withheld?.length ? `；${run.withheld.length} 条来源术语因许可未发送，仅本地校验` : ''}`);
  } catch (e) {
    if (seq !== state.genSeq) return;
    showError(e);
  } finally {
    if (seq === state.genSeq) setBusy(false);
  }
  renderResultState();
}

function cancel() {
  state.genSeq++;
  state.abort?.abort();
  setBusy(false);
  setStatus(ERROR_TEXT.cancelled);
}

async function ensureConsent(req, settings) {
  const host = new URL(settings.baseUrl).host;
  const key = `${settings.provider}@${host}`;
  if (state.settings.cloudConsent?.[key]) return true;
  const choice = await ask(dlg, [h('h2', {}, '首次使用云端服务'),
    h('p', {}, `生成时将把以下内容发送到 ${host}（${PROVIDERS[settings.provider].label}）：`),
    h('ul', {}, h('li', {}, '本次任务说明与您输入/选择的文字'), req.context ? h('li', {}, '您当前选择的这一封来信正文') : null,
      h('li', {}, '本次识别到、且许可允许外发的术语对（不发送整套词库）')),
    h('p', { class: 'muted' }, '不会发送附件、其他邮件、邮箱历史或词库文件。每次生成后可点“查看发送内容”核对。')],
  [{ value: 'cancel', label: '取消' }, { value: 'ok', label: '同意并继续', primary: true }]);
  if (choice !== 'ok') return false;
  state.settings.cloudConsent = { ...(state.settings.cloudConsent || {}), [key]: new Date().toISOString() };
  await saveSettings(state.settings);
  return true;
}

function showError(e) {
  const code = e.code || 'unknown';
  setStatus(`失败：${ERROR_TEXT[code] || e.message}`);
  if (code === 'parse_error' && e.raw) {
    ask(dlg, [h('h2', {}, ERROR_TEXT.parse_error), h('pre', { class: 'code' }, e.raw)],
      [{ value: 'close', label: '关闭', primary: true }]);
  } else toast(e.message || ERROR_TEXT.unknown, 'error');
}

function setBusy(busy, msg) {
  $('generate').disabled = busy;
  $('cancel').disabled = !busy;
  if (msg) setStatus(msg);
}
function setStatus(msg) { $('status').textContent = msg; }

// ---------- 校验与应用 ----------
function renderIssues(issues, result) {
  const box = $('issues');
  box.replaceChildren(...issues.map(i => h('div', { class: `issue ${i.severity}` }, `${i.severity === 'error' ? '✖' : '⚠'} ${i.detail}`)));
  if (!issues.length && state.run) box.append(h('div', { class: 'chip ok' }, '✔ 术语与事实校验通过'));
  const items = [...(result?.openItems || []).map(x => `需确认：${x}`), ...(result?.ambiguities || []).map(x => `模型提示：${x}`)];
  $('openItems').replaceChildren(items.length ? h('ul', {}, ...items.map(x => h('li', {}, x))) : '');
}

let revalTimer = null;
function onResultEdited() {
  if (!state.run) return;
  clearTimeout(revalTimer);
  revalTimer = setTimeout(() => {
    const r = revalidate(state.run, { subject: $('subject').value, body: $('body').value }, state.req);
    state.run.issues = r.issues;
    state.run.blocking = r.blocking;
    renderIssues(r.issues, state.run.result);
    renderResultState();
  }, 300);
}

function renderResultState() {
  const has = !!state.run && !!$('body').value.trim();
  const blocked = !has || state.run.blocking;
  for (const id of ['applyTop', 'applyCursor', 'applySelection', 'applyReplace', 'createReply']) {
    $(id).disabled = blocked;
    $(id).title = state.run?.blocking ? '存在未解决的术语/占位符冲突，请修正结果后再应用' : '';
  }
  $('applySubject').disabled = !state.run || !$('subject').value.trim();
  $('undo').disabled = !state.undoStack.length;
  $('bilingualInsert').disabled = !state.req || !['compose', 'translate', 'reply'].includes(state.req.task);
}

function textToInsert() {
  let body = $('body').value;
  if ($('bilingualInsert').checked && state.req?.text) body = `${body}\n\n——— 原文 ———\n${state.req.text}`;
  return body;
}

async function apply(mode) {
  if (!(await composeTabExists(composeTabId))) return toast('撰写窗口已关闭，请复制结果后手动粘贴。', 'error');
  const opts = { mode, body: textToInsert(), subject: $('subject').value, expectedVersion: state.draftVersion };
  if (mode === 'replaceSelection') {
    if (state.selectionText == null) return toast('请先点击“读取选区”，确认要替换的文字。', 'error');
    opts.expectedSelection = state.selectionText;
  }
  let r = await applyToDraft(composeTabId, opts);
  if (!r.ok && r.reason === 'draft_changed') {
    const choice = await ask(dlg, [h('h2', {}, '草稿在生成期间已被修改'),
      h('p', {}, '为避免覆盖您的新内容，未执行写入。'), h('p', { class: 'muted' }, '“仍然写入”只会按所选方式插入/替换，可随后撤销。')],
    [{ value: 'cancel', label: '取消', primary: true }, { value: 'force', label: '仍然写入' }]);
    if (choice !== 'force') return;
    r = await applyToDraft(composeTabId, { ...opts, force: true });
  }
  if (!r.ok) return toast(`写入失败：${reasonText(r.reason)}`, 'error');
  pushUndo(r);
  state.draftVersion = r.afterVersion;
  toast('已写入撰写窗口。邮件仍需您检查后自行发送。', 'ok');
}

function pushUndo(r) {
  state.undoStack.push({ undo: r.undo, afterVersion: r.afterVersion });
  renderResultState();
}

async function undo() {
  const last = state.undoStack[state.undoStack.length - 1];
  if (!last) return;
  let r = await undoApply(last.undo, { afterVersion: last.afterVersion });
  if (!r.ok) {
    const choice = await ask(dlg, [h('h2', {}, '应用后草稿又被修改过'), h('p', {}, '撤销将恢复到应用之前的主题和正文，之后的修改会丢失。也可以在撰写窗口中用 Ctrl+Z 逐步撤销。')],
      [{ value: 'cancel', label: '取消', primary: true }, { value: 'force', label: '仍然恢复' }]);
    if (choice !== 'force') return;
    r = await undoApply(last.undo, { force: true });
  }
  state.undoStack.pop();
  state.draftVersion = (await readDraft(composeTabId)).version;
  renderResultState();
  toast('已恢复到应用前的草稿', 'ok');
}

function reasonText(reason) {
  return {
    no_selection: '撰写窗口中没有选中文字', selection_changed: '选区已变化，请重新“读取选区”',
    script_unavailable: '无法连接撰写窗口编辑器（窗口可能已关闭或尚未加载完成）', exec_failed: '编辑器拒绝插入',
    draft_changed: '草稿已被修改', changed_after_apply: '应用后草稿已被修改'
  }[reason] || reason;
}

async function createReply() {
  const body = textToInsert();
  const r = await createReplyDraft(messageId, body);
  if (!r.ok) return toast(`创建回复失败：${reasonText(r.reason)}`, 'error');
  toast('已创建回复草稿（收件人为 Thunderbird 默认“回复发件人”）。请检查后自行发送。', 'ok');
}

function showPrompt() {
  const p = state.run?.prompt;
  if (!p) return;
  ask(dlg, [h('h2', {}, '本次发送给模型的内容'), h('p', { class: 'muted' }, `服务：${PROVIDERS[state.settings.provider].label}`),
    h('h3', {}, 'system'), h('pre', { class: 'code' }, p.system), h('h3', {}, 'user'), h('pre', { class: 'code' }, p.user)],
  [{ value: 'close', label: '关闭', primary: true }]);
}

function updateServiceChip() {
  const s = state.settings;
  const p = PROVIDERS[s.provider];
  $('service').textContent = s.provider === 'mock' ? '模拟服务（非真实译文）' : `${p.label} · ${s.providers[s.provider].model}`;
  $('service').className = `chip ${s.provider === 'mock' ? 'warn' : 'ok'}`;
}

function bindEvents() {
  $('task').addEventListener('change', onTaskChange);
  for (const id of ['targetLang', 'sourceLang', 'customer', 'product']) $(id).addEventListener('input', scheduleDetect);
  const input = $('input');
  input.addEventListener('compositionstart', () => { state.composing = true; });
  input.addEventListener('compositionend', () => { state.composing = false; scheduleDetect(); });
  input.addEventListener('input', scheduleDetect);
  $('lookup').addEventListener('compositionstart', () => { state.composing = true; });
  $('lookup').addEventListener('compositionend', () => { state.composing = false; runLookup(); });
  $('lookup').addEventListener('input', () => { if (!state.composing) { clearTimeout(lookupTimer); lookupTimer = setTimeout(runLookup, 250); } });
  $('includeHistory').addEventListener('change', showIncoming);
  $('generate').addEventListener('click', generate);
  $('cancel').addEventListener('click', cancel);
  $('subject').addEventListener('input', () => { onResultEdited(); renderResultState(); });
  $('body').addEventListener('input', onResultEdited);
  $('applyTop').addEventListener('click', () => apply('top'));
  $('applyCursor').addEventListener('click', () => apply('cursor'));
  $('applySelection').addEventListener('click', () => apply('replaceSelection'));
  $('applyReplace').addEventListener('click', async () => {
    const c = await ask(dlg, [h('h2', {}, '替换正文'), h('p', {}, '将用结果替换正文中您输入的部分；签名、引用、转发内容和附件保持不变。可随后撤销。')],
      [{ value: 'cancel', label: '取消' }, { value: 'ok', label: '替换', primary: true }]);
    if (c === 'ok') apply('replaceUserPart');
  });
  $('applySubject').addEventListener('click', () => apply('subject'));
  $('undo').addEventListener('click', undo);
  $('createReply').addEventListener('click', createReply);
  $('copy').addEventListener('click', () => navigator.clipboard.writeText(textToInsert()).then(() => toast('已复制', 'ok')));
  $('showPrompt').addEventListener('click', showPrompt);
  $('parallel').addEventListener('change', () => { $('sourceView').hidden = !$('parallel').checked; });
  $('readSelection').addEventListener('click', async () => {
    const s = await getSelection(composeTabId);
    if (s.unavailable) return toast(reasonText('script_unavailable'), 'error');
    if (!s.hasSelection) return toast('撰写窗口中没有选中文字', 'error');
    state.selectionText = s.text;
    $('input').value = s.text;
    scheduleDetect();
  });
  $('readDraft').addEventListener('click', async () => {
    const d = await readDraft(composeTabId);
    $('input').value = userPartText(d);
    if (!$('subject').value && d.subject) $('subject').placeholder = `当前主题：${d.subject}`;
    scheduleDetect();
  });
  $('openDict').addEventListener('click', () => messenger.tabs.create({ url: messenger.runtime.getURL('ui/dictionary.html') }));
  $('openOptions').addEventListener('click', () => messenger.runtime.openOptionsPage());
  messenger.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'local' && changes.settings) { state.settings = await loadSettings(); updateServiceChip(); }
  });
  window.addEventListener('focus', async () => { await refreshIndex(); scheduleDetect(); });
}
