// 导入/导出的纯逻辑：解析、校验、差异预览。写入由 storage/db.js 在单个事务中完成。

import { parseCsv, rowsToObjects, toCsv } from '../lib/csv.js';
import { normalizeEntry, preferred, newId } from './model.js';
import { normZh, normLatin } from '../lib/normalize.js';

export const PACKAGE_FORMAT = 'tb-ai-terms/1';
export const CSV_COLUMNS = ['zh', 'en', 'de', 'domain', 'product_scope', 'customer_scope', 'lock_mode', 'status', 'source', 'notes'];
const MAX_IMPORT_BYTES = 200 * 1024 * 1024;
const MAX_ENTRIES = 500000;

// 来源数据包（由 tools/ 下的导入脚本生成，或内置演示包）。
export function parsePackage(text) {
  const problems = [];
  if (text.length > MAX_IMPORT_BYTES) throw new Error('文件过大，超过 200 MB 限制');
  let pkg;
  try { pkg = JSON.parse(text); } catch (e) { throw new Error(`JSON 格式错误：${e.message}`); }
  if (pkg?.format !== PACKAGE_FORMAT) throw new Error(`不支持的数据包格式：${pkg?.format ?? '(无)'}，需要 ${PACKAGE_FORMAT}`);
  const src = pkg.source || {};
  if (!src.id || !/^[a-z0-9][a-z0-9_.-]{1,60}$/i.test(src.id)) throw new Error('数据包缺少合法的 source.id');
  if (src.id === 'user') throw new Error('来源 ID 不能为 user');
  if (!Array.isArray(pkg.entries)) throw new Error('数据包缺少 entries 数组');
  if (pkg.entries.length > MAX_ENTRIES) throw new Error(`词条数超过上限 ${MAX_ENTRIES}`);
  const entries = [];
  const seen = new Set();
  pkg.entries.forEach((raw, i) => {
    // 来源数据只能进入来源/精选/建议层，不能冒充用户词典或锁定规则。
    const layer = ['source', 'curated', 'suggestion'].includes(raw.layer) ? raw.layer : 'source';
    const { entry, problems: p } = normalizeEntry({ ...raw, layer, sourceId: src.id, lock: { mode: 'none' } });
    if (seen.has(entry.id)) { problems.push(`第 ${i + 1} 条：ID 重复 ${entry.id}，已跳过`); return; }
    seen.add(entry.id);
    p.filter(x => !/锁定/.test(x)).forEach(x => problems.push(`第 ${i + 1} 条：${x}`));
    if (entry.terms.zh.length + entry.terms.en.length + entry.terms.de.length === 0) return;
    entries.push(entry);
  });
  return { source: { ...src, license: src.license || {} }, entries, problems, stats: stats(entries) };
}

export function stats(entries) {
  const s = { total: entries.length, zh: 0, en: 0, de: 0, trilingual: 0, byDomain: {} };
  for (const e of entries) {
    const has = { zh: e.terms.zh.length > 0, en: e.terms.en.length > 0, de: e.terms.de.length > 0 };
    for (const l of ['zh', 'en', 'de']) if (has[l]) s[l]++;
    if (has.zh && has.en && has.de) s.trilingual++;
    for (const d of e.domains) s.byDomain[d] = (s.byDomain[d] || 0) + 1;
  }
  return s;
}

const contentKey = e => JSON.stringify([e.terms, e.domains, e.definition, e.status, e.sourceRef, e.notes]);

// 来源包更新差异：按 ID 对比。用户层不参与。
export function diffSource(existing, incoming) {
  const old = new Map(existing.map(e => [e.id, e]));
  const added = [], updated = [], unchanged = [];
  for (const e of incoming) {
    const prev = old.get(e.id);
    if (!prev) added.push(e);
    else {
      old.delete(e.id);
      if (contentKey(prev) === contentKey(e)) unchanged.push(e); else updated.push({ before: prev, after: e });
    }
  }
  return { added, updated, removed: [...old.values()], unchanged };
}

// CSV → 用户词条。多个写法用 | 分隔，第一个为首选。
export function userEntriesFromCsv(text, { mapping = {} } = {}) {
  const rows = rowsToObjects(parseCsv(text));
  const col = name => mapping[name] || name;
  const problems = [];
  const entries = [];
  for (const r of rows) {
    if (looksGarbled(Object.values(r).join(''))) problems.push(`第 ${r.__line} 行：疑似编码错误（请确认文件为 UTF-8）`);
    const split = v => String(v ?? '').split('|').map(s => s.trim()).filter(Boolean);
    const terms = {};
    for (const l of ['zh', 'en', 'de']) terms[l] = split(r[col(l)]).map((text, i) => ({ text, type: i ? 'synonym' : 'preferred' }));
    const lockMode = String(r[col('lock_mode')] || 'none').trim();
    const { entry, problems: p } = normalizeEntry({
      layer: 'user',
      sourceId: 'user',
      terms,
      domains: split(r[col('domain')]),
      scope: { products: split(r[col('product_scope')]), customers: split(r[col('customer_scope')]) },
      lock: { mode: lockMode },
      status: r[col('status')] || 'pending',
      notes: [r[col('notes')], r[col('source')] ? `来源：${r[col('source')]}` : ''].filter(Boolean).join('\n'),
      provenance: { method: 'csv_import', date: new Date().toISOString().slice(0, 10) }
    });
    if (!['none', 'exact', 'approved_variants'].includes(lockMode)) p.push(`lock_mode “${lockMode}”无效，已按 none 处理`);
    p.forEach(x => problems.push(`第 ${r.__line} 行：${x}`));
    if (!p.includes('词条没有任何语言的名称')) entries.push(entry);
  }
  return { entries, problems };
}

export function userEntriesFromJson(text) {
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error(`JSON 格式错误：${e.message}`); }
  const list = Array.isArray(data) ? data : data.entries;
  if (!Array.isArray(list)) throw new Error('JSON 中没有词条数组');
  const problems = [];
  const entries = [];
  list.forEach((raw, i) => {
    const layer = raw.layer === 'scoped' ? 'scoped' : 'user';
    const { entry, problems: p } = normalizeEntry({ ...raw, layer, sourceId: 'user' });
    p.forEach(x => problems.push(`第 ${i + 1} 条：${x}`));
    if (!p.includes('词条没有任何语言的名称')) entries.push(entry);
  });
  return { entries, problems };
}

function looksGarbled(s) {
  // U+FFFD 替换符，或 UTF-8 中文被当作 Latin-1 读取的典型乱码（首字节字符后接 0x80–0xBF 区字符）。
  return /�/.test(s) || /([ÃÂäåæçèé][\u0080-¿]{1,2}){2,}/.test(s);
}

const sig = e => [normZh(preferred(e, 'zh') ?? ''), normLatin(preferred(e, 'en') ?? ''), normLatin(preferred(e, 'de') ?? '')];
const scopeKey = e => JSON.stringify([e.scope.products, e.scope.customers]);

// 用户词典导入预览：完全相同 → 重复；同一中文/作用域但译法不同 → 冲突（不自动合并，进入待处理）。
export function previewUserImport(existing, incoming, { onDuplicate = 'skip' } = {}) {
  const byZh = new Map();
  for (const e of existing) {
    const [zh] = sig(e);
    if (!zh) continue;
    const k = zh + scopeKey(e);
    if (!byZh.has(k)) byZh.set(k, []);
    byZh.get(k).push(e);
  }
  const add = [], duplicates = [], conflicts = [], update = [];
  for (const e of incoming) {
    const s = sig(e);
    const k = s[0] + scopeKey(e);
    const same = s[0] ? (byZh.get(k) || []) : [];
    const dup = same.find(x => JSON.stringify(sig(x)) === JSON.stringify(s));
    if (dup) {
      if (onDuplicate === 'update') update.push({ before: dup, after: { ...e, id: dup.id, createdAt: dup.createdAt } });
      else duplicates.push({ existing: dup, incoming: e });
    } else if (same.length) {
      conflicts.push({ existing: same, incoming: e });
    } else add.push(e);
  }
  return { add, update, duplicates, conflicts };
}

export function entriesToCsv(entries) {
  const join = list => list.map(t => t.text).join('|');
  return toCsv(entries.map(e => ({
    zh: join(e.terms.zh), en: join(e.terms.en), de: join(e.terms.de),
    domain: e.domains.join('|'),
    product_scope: e.scope.products.join('|'), customer_scope: e.scope.customers.join('|'),
    lock_mode: e.lock.mode, status: e.status, source: e.sourceId, notes: e.notes
  })), CSV_COLUMNS);
}

// 导出时依据许可过滤来源数据；返回被排除的来源说明。
export function filterExportable(entries, sources) {
  const allowed = new Set(sources.filter(s => permission(s, 'redistribution') === 'allowed').map(s => s.id));
  allowed.add('user');
  const excluded = new Map();
  const kept = [];
  for (const e of entries) {
    if (e.layer === 'user' || e.layer === 'scoped' || allowed.has(e.sourceId)) kept.push(e);
    else excluded.set(e.sourceId, (excluded.get(e.sourceId) || 0) + 1);
  }
  return { kept, excluded: [...excluded].map(([id, n]) => ({ sourceId: id, count: n })) };
}

// 许可字段既可能是 {status, basis} 也可能是简单字符串。
export function permission(source, key) {
  const v = source?.license?.[key];
  return (typeof v === 'string' ? v : v?.status) || 'unconfirmed';
}

// 来源词条是否可以作为术语片段发送给云端模型。用户词典由用户自行决定，默认允许。
export function cloudShareable(entry, sourcesById) {
  if (!entry || entry.layer === 'user' || entry.layer === 'scoped') return true;
  return ['allowed', 'conditional'].includes(permission(sourcesById.get(entry.sourceId), 'cloudProcessing'));
}

export function makeBatch({ sourceId, fileName, sha256, version, counts, problems, previousBatchId }) {
  return {
    id: newId('b'), sourceId, fileName: fileName || '', sha256: sha256 || '', version: version || '',
    importedAt: new Date().toISOString(), counts, problems: (problems || []).slice(0, 500),
    previousBatchId: previousBatchId || null, status: 'active'
  };
}

// ---------- 多设备同步（我的词典） ----------

export const SYNC_FORMAT = 'tb-ai-sync/1';

export function buildSyncFile(userEntries, { device = '' } = {}) {
  return {
    format: SYNC_FORMAT,
    exportedAt: new Date().toISOString(),
    device,
    count: userEntries.length,
    entries: userEntries
  };
}

export function parseSyncFile(text) {
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error(`JSON 格式错误：${e.message}`); }
  // 兼容：同步文件、我的词典 JSON 导出（tb-ai-user-dict/1）、备份文件（tb-ai-backup/1）
  const list = data?.format === SYNC_FORMAT || data?.format === 'tb-ai-user-dict/1' ? data.entries
    : data?.format === 'tb-ai-backup/1' ? data.userEntries : null;
  if (!Array.isArray(list)) throw new Error('不是词典同步文件（需要本插件导出的同步文件、我的词典 JSON 或备份文件）');
  const problems = [];
  const entries = [];
  list.forEach((raw, i) => {
    const layer = raw.layer === 'scoped' ? 'scoped' : 'user';
    const { entry, problems: p } = normalizeEntry({ ...raw, layer, sourceId: 'user' });
    // 保留原修改时间，用于判断哪一边较新
    if (raw.updatedAt) entry.updatedAt = raw.updatedAt;
    if (raw.createdAt) entry.createdAt = raw.createdAt;
    p.forEach(x => problems.push(`第 ${i + 1} 条：${x}`));
    if (!p.includes('词条没有任何语言的名称')) entries.push(entry);
  });
  return { entries, problems, exportedAt: data.exportedAt || '', device: data.device || '' };
}

// 比较时忽略时间戳与内部来源字段
const syncKey = e => JSON.stringify([e.terms, e.lock, e.forbidden, e.scope, e.domains, e.kind, e.status, e.notes, e.definition]);

/**
 * 分析同步导入：
 *  - identical：内容完全相同（按 ID 或按中文+作用域匹配），自动跳过；
 *  - add：本机没有的新词条；
 *  - conflicts：需要用户选择。type = 'modified'（同一词条在两台设备上改得不同）
 *    或 'same_term'（同一中文与作用域，在两台设备上分别建立且译法/设置不同）。
 *    newer = 'local' | 'incoming' | 'same'（按 updatedAt）。
 */
export function analyzeSync(local, incoming) {
  const byId = new Map(local.map(e => [e.id, e]));
  const byTerm = new Map();
  for (const e of local) {
    const [zh] = sig(e);
    if (!zh) continue;
    const k = zh + scopeKey(e);
    if (!byTerm.has(k)) byTerm.set(k, []);
    byTerm.get(k).push(e);
  }
  const add = [], identical = [], conflicts = [];
  const newer = (a, b) => (a.updatedAt || '') > (b.updatedAt || '') ? 'local' : (a.updatedAt || '') < (b.updatedAt || '') ? 'incoming' : 'same';
  const seenIncoming = new Set();
  for (const inc of incoming) {
    if (seenIncoming.has(inc.id)) continue;
    seenIncoming.add(inc.id);
    const same = byId.get(inc.id);
    if (same) {
      if (syncKey(same) === syncKey(inc)) identical.push(inc);
      else conflicts.push({ type: 'modified', local: same, incoming: inc, newer: newer(same, inc) });
      continue;
    }
    const [zh] = sig(inc);
    const candidates = zh ? (byTerm.get(zh + scopeKey(inc)) || []) : [];
    const match = candidates.find(l => syncKey(l) === syncKey(inc));
    if (match) { identical.push(inc); continue; }
    if (candidates.length) {
      conflicts.push({ type: 'same_term', local: candidates[0], others: candidates.slice(1), incoming: inc, newer: newer(candidates[0], inc) });
      continue;
    }
    add.push(inc);
  }
  return { add, identical, conflicts };
}

/**
 * 按用户选择生成写入内容。choices[i] = 'local' | 'incoming' | 'both'
 * 返回 {add, update}，交给 TermStore.applyUserChanges 在单个事务中写入（可回滚）。
 */
export function resolveSync(analysis, choices) {
  const add = [...analysis.add];
  const update = [];
  analysis.conflicts.forEach((c, i) => {
    const choice = choices[i] || 'local';
    if (choice === 'incoming') {
      update.push({ before: c.local, after: { ...c.incoming, id: c.local.id, createdAt: c.local.createdAt, updatedAt: new Date().toISOString() } });
    } else if (choice === 'both') {
      // 两者都保留：导入的作为新词条（换新 ID）。之后写邮件时该中文会出现“需选择”。
      add.push({ ...c.incoming, id: newId('u'), updatedAt: new Date().toISOString() });
    }
  });
  return { add, update };
}
