import { openStore, sourceRegistry, sourcesById, download, pickFile, h, toast, today } from '../src/app.js';
import { preferred, STATUS_LABELS, DOMAINS } from '../src/terminology/model.js';
import { describeCandidate } from '../src/terminology/engine.js';
import {
  userEntriesFromCsv, userEntriesFromJson, previewUserImport, entriesToCsv, parsePackage, diffSource
} from '../src/terminology/importer.js';
import { sha256Hex } from '../src/lib/html.js';
import { editEntry, ask } from './entry-editor.js';

const $ = id => document.getElementById(id);
const dlg = $('dlg');
let store;

init().catch(e => toast(`初始化失败：${e.message}`, 'error'));

async function init() {
  store = await openStore();
  for (const b of $('tabs').querySelectorAll('button')) b.addEventListener('click', () => showTab(b.dataset.tab));
  $('userFilter').addEventListener('input', renderUser);
  $('addEntry').addEventListener('click', () => edit(null));
  $('importUserFile').addEventListener('click', importUserFile);
  $('importSourceFile').addEventListener('click', importSourceFile);
  $('exportCsv').addEventListener('click', async () => download(`my-dictionary-${today()}.csv`, entriesToCsv(await store.userEntries()), 'text/csv'));
  $('exportJson').addEventListener('click', async () => download(`my-dictionary-${today()}.json`,
    JSON.stringify({ format: 'tb-ai-user-dict/1', exportedAt: new Date().toISOString(), entries: await store.userEntries() }, null, 1)));
  $('backup').addEventListener('click', backup);
  $('restore').addEventListener('click', restore);
  $('browseQuery').addEventListener('input', browse);
  const tab = new URLSearchParams(location.search).get('tab');
  showTab(tab || 'user');
  await renderAll();
}

function showTab(name) {
  for (const b of $('tabs').querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const p of document.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== name;
}

async function renderAll() {
  const c = await store.counts();
  $('counts').textContent = `本地词条 ${c.total}，其中我的词典 ${c.user}`;
  await Promise.all([renderUser(), renderSources()]);
}

const termsText = (e, l) => e.terms[l].map((t, i) => (i ? h('span', { class: 'muted' }, ` | ${t.text}`) : t.text));

async function renderUser() {
  const q = $('userFilter').value.trim().toLowerCase();
  const list = (await store.userEntries())
    .filter(e => !q || JSON.stringify([e.terms, e.scope, e.notes]).toLowerCase().includes(q))
    .sort((a, b) => (preferred(a, 'zh') || '').localeCompare(preferred(b, 'zh') || '', 'zh'));
  const rows = list.map(e => h('tr', {},
    h('td', {}, termsText(e, 'zh')),
    h('td', {}, e.terms.en.length ? termsText(e, 'en') : h('span', { class: 'chip err' }, '缺英文')),
    h('td', {}, e.terms.de.length ? termsText(e, 'de') : h('span', { class: 'chip err' }, '缺德文')),
    h('td', {}, e.lock.mode === 'none' ? '—' : h('span', { class: 'chip lock' }, e.lock.mode)),
    h('td', {}, [...e.scope.customers.map(c => `客户:${c}`), ...e.scope.products.map(p => `产品:${p}`)].join(' ') || '全局'),
    h('td', {}, e.domains.map(d => DOMAINS[d]).join('、')),
    h('td', {}, STATUS_LABELS[e.status]),
    h('td', {}, h('button', { onclick: () => edit(e) }, '编辑'), ' ', h('button', { class: 'danger', onclick: () => del(e) }, '删除'))));
  $('userTable').replaceChildren(list.length
    ? h('table', {}, h('thead', {}, h('tr', {}, ...['中文', '英文', '德文', '锁定', '作用域', '领域', '状态', ''].map(t => h('th', {}, t)))), h('tbody', {}, rows))
    : h('p', { class: 'muted' }, q ? '没有匹配的词条。' : '我的词典还是空的。可新建词条，或从 CSV 导入。'));
}

async function edit(entry) {
  const saved = await editEntry(dlg, entry || {});
  if (!saved) return;
  await store.putUserEntry(saved);
  toast('已保存', 'ok');
  await renderAll();
}

async function del(entry) {
  const c = await ask(dlg, [h('h2', {}, '删除词条'), h('p', {}, `确定删除“${preferred(entry, 'zh') || preferred(entry, 'en')}”？`),
    h('p', { class: 'muted' }, '删除前建议先创建备份。')],
  [{ value: 'cancel', label: '取消', primary: true }, { value: 'ok', label: '删除' }]);
  if (c !== 'ok') return;
  await store.deleteUserEntry(entry.id);
  await renderAll();
}

// ---------- 导入 ----------
async function importUserFile() {
  const file = await pickFile('.csv,.tsv,.txt,.json');
  if (!file) return;
  const text = await file.text();
  let parsed;
  try {
    parsed = /\.json$/i.test(file.name) ? userEntriesFromJson(text) : userEntriesFromCsv(text);
  } catch (e) { return toast(e.message, 'error'); }
  const existing = await store.userEntries();
  const p = previewUserImport(existing, parsed.entries, { onDuplicate: $('dupMode').value });
  const line = e => [preferred(e, 'zh'), preferred(e, 'en'), preferred(e, 'de')].map(x => x || '（缺）').join(' / ');
  const box = $('importPreview');
  box.replaceChildren(
    h('h3', {}, `预览：${file.name}`),
    h('div', {}, h('span', { class: 'stat' }, `新增 ${p.add.length}`), h('span', { class: 'stat' }, `更新 ${p.update.length}`),
      h('span', { class: 'stat' }, `重复跳过 ${p.duplicates.length}`), h('span', { class: 'stat' }, `冲突待处理 ${p.conflicts.length}`),
      h('span', { class: 'stat' }, `问题 ${parsed.problems.length}`)),
    parsed.problems.length ? h('details', { open: true }, h('summary', {}, '问题列表'), h('ul', {}, ...parsed.problems.slice(0, 200).map(x => h('li', {}, x)))) : null,
    p.conflicts.length ? h('details', { open: true }, h('summary', {}, '冲突（同一中文与作用域已有不同译法；不会自动合并）'),
      h('ul', {}, ...p.conflicts.map(c => h('li', {}, `导入：${line(c.incoming)} ⟷ 已有：${c.existing.map(line).join('；')}`)))) : null,
    h('label', { class: 'row' }, h('input', { type: 'checkbox', id: 'importConflicts' }), '将冲突条目作为新的“待审核”词条导入（不锁定），稍后人工处理'),
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: commit }, '确认导入'), h('button', { onclick: () => box.replaceChildren() }, '放弃')));

  async function commit() {
    const add = [...p.add];
    if ($('importConflicts').checked) {
      for (const c of p.conflicts) add.push({ ...c.incoming, status: 'pending', lock: { ...c.incoming.lock, mode: 'none' }, notes: `${c.incoming.notes}\n导入冲突，待审核`.trim() });
    }
    try {
      const batch = await store.applyUserChanges({ add, update: p.update }, { fileName: file.name, problems: parsed.problems });
      toast(`导入完成：新增 ${add.length}，更新 ${p.update.length}（批次 ${batch.id}，可在“来源与授权”中回滚）`, 'ok');
      box.replaceChildren();
      await renderAll();
    } catch (e) { toast(`导入失败，词库未改变：${e.message}`, 'error'); }
  }
}

async function importSourceFile() {
  const file = await pickFile('.json');
  if (!file) return;
  const text = await file.text();
  let pkg;
  try { pkg = parsePackage(text); } catch (e) { return toast(e.message, 'error'); }
  const reg = (await sourceRegistry()).sources.find(s => s.id === pkg.source.id || s.id === pkg.source.registryId);
  const lic = { ...(reg?.license || {}), ...(pkg.source.license || {}) };
  const blocked = ['localStorage', 'internalUse'].filter(k => (lic[k]?.status ?? lic[k]) === 'not_allowed');
  const unknown = ['localStorage', 'internalUse'].filter(k => !lic[k] || (lic[k]?.status ?? lic[k]) === 'unconfirmed');
  const old = await store.entriesBySource(pkg.source.id);
  const d = diffSource(old, pkg.entries);
  const sha = await sha256Hex(text);
  const s = pkg.stats;
  const box = $('sourcePreview');
  box.replaceChildren(
    h('h3', {}, `${pkg.source.name || pkg.source.id}（${pkg.source.version || '未注明版本'}）`),
    h('p', { class: 'muted' }, `文件 ${file.name} · SHA-256 ${sha.slice(0, 16)}…`),
    h('div', {}, ...[`词条 ${s.total}`, `含中文 ${s.zh}`, `含英文 ${s.en}`, `含德文 ${s.de}`, `三语齐全 ${s.trilingual}`].map(x => h('span', { class: 'stat' }, x))),
    h('div', {}, ...Object.entries(s.byDomain).map(([k, v]) => h('span', { class: 'chip' }, `${DOMAINS[k] || k} ${v}`))),
    h('div', {}, ...[`新增 ${d.added.length}`, `变更 ${d.updated.length}`, `删除 ${d.removed.length}`, `不变 ${d.unchanged.length}`].map(x => h('span', { class: 'stat' }, x))),
    pkg.source.attribution ? h('p', {}, '署名：', pkg.source.attribution) : null,
    blocked.length ? h('p', { class: 'issue error' }, `许可登记显示不允许：${blocked.join(', ')}。不能导入。`) : null,
    unknown.length ? h('p', { class: 'issue warn' }, `许可未确认：${unknown.join(', ')}。请先核实条款。`) : null,
    pkg.problems.length ? h('details', {}, h('summary', {}, `问题 ${pkg.problems.length}`), h('ul', {}, ...pkg.problems.slice(0, 200).map(x => h('li', {}, x)))) : null,
    h('div', { class: 'row' },
      h('button', { class: 'primary', disabled: blocked.length > 0, onclick: commit }, unknown.length ? '我已核实许可，确认导入' : '确认导入'),
      h('button', { onclick: () => box.replaceChildren() }, '放弃')));

  async function commit() {
    try {
      pkg.source.license = lic;
      const batch = await store.importSourcePackage(pkg, { fileName: file.name, sha256: sha,
        counts: { total: s.total, added: d.added.length, updated: d.updated.length, removed: d.removed.length, trilingual: s.trilingual } });
      toast(`导入完成（批次 ${batch.id}）`, 'ok');
      box.replaceChildren();
      await renderAll();
    } catch (e) { toast(`导入失败，原词库保持不变：${e.message}`, 'error'); }
  }
}

// ---------- 备份 ----------
async function backup() {
  const b = await store.exportBackup();
  download(`tb-ai-backup-${today()}.json`, JSON.stringify(b, null, 1));
  await store.setMeta('lastBackup', b.createdAt);
  toast(`备份已生成：我的词典 ${b.userEntries.length} 条`, 'ok');
}

async function restore() {
  const file = await pickFile('.json');
  if (!file) return;
  let b;
  try { b = JSON.parse(await file.text()); } catch { return toast('文件不是有效 JSON', 'error'); }
  if (b?.format !== 'tb-ai-backup/1') return toast('不是本助手的备份文件', 'error');
  const current = await store.userEntries();
  const c = await ask(dlg, [h('h2', {}, '从备份恢复'),
    h('p', {}, `备份时间 ${b.createdAt}，包含我的词典 ${b.userEntries.length} 条；当前为 ${current.length} 条。`),
    h('p', {}, '恢复会用备份内容替换当前“我的词典”。当前内容会自动保存为快照，可在“导入批次”中回滚。'),
    h('p', { class: 'muted' }, '来源库词条不在备份中，不受影响。')],
  [{ value: 'cancel', label: '取消', primary: true }, { value: 'ok', label: '恢复' }]);
  if (c !== 'ok') return;
  try {
    await store.restoreBackup(b);
    toast('已恢复', 'ok');
    await renderAll();
  } catch (e) { toast(`恢复失败，当前词库未改变：${e.message}`, 'error'); }
}

// ---------- 来源与授权 ----------
const PERM_LABEL = { allowed: '允许', conditional: '有条件', not_allowed: '不允许', unconfirmed: '未确认' };
const PERM_CLASS = { allowed: 'ok', conditional: 'warn', not_allowed: 'err', unconfirmed: '' };
const PERM_KEYS = [['localStorage', '本地存储'], ['internalUse', '内部使用'], ['commercial', '商业用途'], ['modify', '修改'],
  ['translate', '翻译'], ['cloudProcessing', '发送云端'], ['redistribution', '再分发'], ['attribution', '署名']];

async function renderSources() {
  const imported = await store.listSources();
  const map = await sourcesById(store);
  $('importedSources').replaceChildren(imported.length ? h('table', {},
    h('thead', {}, h('tr', {}, ...['来源', '版本', '词条', '导入时间', '状态', '署名', ''].map(t => h('th', {}, t)))),
    h('tbody', {}, ...imported.map(s => h('tr', {},
      h('td', {}, s.name || s.id), h('td', {}, s.version || ''), h('td', {}, s.entryCount ?? ''), h('td', {}, (s.importedAt || '').slice(0, 19)),
      h('td', {}, s.active === false ? h('span', { class: 'chip err' }, '已停用') : h('span', { class: 'chip ok' }, '启用')),
      h('td', { class: 'muted' }, map.get(s.id)?.attribution || s.attribution || ''),
      h('td', {},
        h('button', { onclick: async () => { await store.setSourceActive(s.id, s.active === false); await renderAll(); } }, s.active === false ? '启用' : '停用'), ' ',
        h('button', { class: 'danger', onclick: () => purge(s) }, '移除')))))) : h('p', { class: 'muted' }, '尚未导入来源数据。'));

  const batches = await store.listBatches();
  $('batches').replaceChildren(batches.length ? h('table', {},
    h('thead', {}, h('tr', {}, ...['时间', '来源', '文件', '统计', '状态', ''].map(t => h('th', {}, t)))),
    h('tbody', {}, ...batches.slice(0, 50).map(b => h('tr', {},
      h('td', {}, b.importedAt.slice(0, 19)), h('td', {}, b.sourceId === 'user' ? '我的词典' : b.sourceId),
      h('td', {}, b.fileName, b.sha256 ? h('div', { class: 'muted' }, `SHA-256 ${b.sha256.slice(0, 16)}…`) : null),
      h('td', { class: 'muted' }, Object.entries(b.counts || {}).map(([k, v]) => `${k}:${v}`).join(' ')),
      h('td', {}, { active: '有效', superseded: '已被新版本取代', rolled_back: '已回滚' }[b.status] || b.status),
      h('td', {}, b.status === 'rolled_back' ? '' : h('button', { onclick: () => rollback(b) }, '回滚到此批次之前')))))) : h('p', { class: 'muted' }, '无'));

  const reg = await sourceRegistry();
  $('checkedAt').textContent = reg.checkedAt;
  $('licenseTable').replaceChildren(h('table', { class: 'lic' },
    h('thead', {}, h('tr', {}, h('th', {}, '来源'), h('th', {}, '下载'), ...PERM_KEYS.map(([, l]) => h('th', {}, l)))),
    h('tbody', {}, ...reg.sources.map(s => h('tr', {},
      h('td', {}, s.url ? h('a', { href: s.url, target: '_blank' }, s.name) : s.name, h('div', { class: 'muted' }, s.notes || '')),
      h('td', { class: 'muted' }, s.downloaded ? `已下载 ${s.downloaded}` : '未下载', s.downloadMethod ? h('div', {}, s.downloadMethod) : null),
      ...PERM_KEYS.map(([k]) => {
        const v = s.license?.[k];
        const st = v?.status || 'unconfirmed';
        return h('td', { title: v?.basis || '登记表未记录，视为未确认' }, h('span', { class: `chip ${PERM_CLASS[st]}` }, PERM_LABEL[st]));
      }))))));
}

async function rollback(b) {
  const c = await ask(dlg, [h('h2', {}, '回滚'), h('p', {}, `将${b.sourceId === 'user' ? '我的词典' : `来源 ${b.sourceId}`}恢复到批次 ${b.importedAt.slice(0, 19)} 导入之前的状态。`)],
    [{ value: 'cancel', label: '取消', primary: true }, { value: 'ok', label: '回滚' }]);
  if (c !== 'ok') return;
  try { await store.rollbackBatch(b.id); toast('已回滚', 'ok'); } catch (e) { toast(e.message, 'error'); }
  await renderAll();
}

async function purge(s) {
  const c = await ask(dlg, [h('h2', {}, `移除来源 ${s.name || s.id}`),
    h('p', {}, '将删除该来源的全部词条与回滚快照（例如授权被撤销时）。我的词典中的条目不受影响。')],
  [{ value: 'cancel', label: '取消', primary: true }, { value: 'ok', label: '移除' }]);
  if (c !== 'ok') return;
  const n = await store.purgeSource(s.id);
  toast(`已移除 ${n} 条`, 'ok');
  await renderAll();
}

// ---------- 全部词条查询 ----------
let browseTimer;
function browse() {
  clearTimeout(browseTimer);
  browseTimer = setTimeout(async () => {
    const q = $('browseQuery').value;
    const idx = await store.index();
    const res = idx.lookup(q, { limit: 50 });
    $('browseResults').replaceChildren(res.length ? h('table', {},
      h('thead', {}, h('tr', {}, ...['中文', '英文', '德文', '领域', '层级/状态', '来源', '匹配'].map(t => h('th', {}, t)))),
      h('tbody', {}, ...res.map(c => {
        const i = describeCandidate(c);
        return h('tr', {}, h('td', {}, i.zh || '—'), h('td', {}, i.en || '—'), h('td', {}, i.de || '—'),
          h('td', {}, i.domains.map(d => DOMAINS[d]).join('、')), h('td', {}, `${i.layer} · ${i.status}`), h('td', { class: 'muted' }, i.source), h('td', { class: 'muted' }, i.reason));
      }))) : h('p', { class: 'muted' }, q ? '未找到' : ''));
  }, 250);
}

