// IndexedDB 词库存储。所有批量写入都在单个事务中完成：失败时整体回滚，原库保持可用。
// 来源更新只替换该来源的条目，用户层（user/scoped）永不被来源导入覆盖。

import { TermIndex } from '../terminology/engine.js';
import { makeBatch } from '../terminology/importer.js';

const DB_NAME = 'tb-ai-terms';
const DB_VERSION = 1;
const USER_LAYERS = ['user', 'scoped'];

function promisify(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// 在事务中发出写请求；同步异常（如数据无法克隆）时显式中止，避免已发出的删除被提交。
function writeAll(tx, fn) {
  try { fn(); } catch (e) { try { tx.abort(); } catch { /* 已结束 */ } throw e; }
  return done(tx);
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('事务已中止'));
    tx.onerror = () => reject(tx.error);
  });
}

export function openDb(name = DB_NAME) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('entries')) {
        const s = db.createObjectStore('entries', { keyPath: 'id' });
        s.createIndex('layer', 'layer');
        s.createIndex('sourceId', 'sourceId');
      }
      if (!db.objectStoreNames.contains('sources')) db.createObjectStore('sources', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('batches')) db.createObjectStore('batches', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('snapshots')) db.createObjectStore('snapshots', { keyPath: 'batchId' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('词库被其他窗口占用，请关闭其他助手窗口后重试'));
  });
}

export class TermStore {
  constructor(db) {
    this.db = db;
    this._index = null;
  }

  static async open(name) {
    return new TermStore(await openDb(name));
  }

  close() { this.db.close(); }

  async #getAll(store, indexName, key) {
    const tx = this.db.transaction(store, 'readonly');
    const s = tx.objectStore(store);
    return promisify(indexName ? s.index(indexName).getAll(key) : s.getAll());
  }

  listSources() { return this.#getAll('sources'); }
  listBatches() { return this.#getAll('batches').then(b => b.sort((x, y) => y.importedAt.localeCompare(x.importedAt))); }
  entriesBySource(sourceId) { return this.#getAll('entries', 'sourceId', sourceId); }
  async userEntries() {
    const [u, s] = await Promise.all(USER_LAYERS.map(l => this.#getAll('entries', 'layer', l)));
    return [...u, ...s];
  }
  async getEntry(id) {
    return promisify(this.db.transaction('entries').objectStore('entries').get(id));
  }

  async getMeta(key, fallback = null) {
    const r = await promisify(this.db.transaction('meta').objectStore('meta').get(key));
    return r ? r.value : fallback;
  }
  async setMeta(key, value) {
    const tx = this.db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key, value });
    await done(tx);
  }

  // 当前有效索引：停用来源的条目不参与检索。
  async index({ refresh = false } = {}) {
    if (this._index && !refresh) return this._index;
    const [entries, sources] = await Promise.all([this.#getAll('entries'), this.listSources()]);
    const inactive = new Set(sources.filter(s => s.active === false).map(s => s.id));
    this._index = new TermIndex(entries.filter(e => !inactive.has(e.sourceId)));
    return this._index;
  }
  invalidate() { this._index = null; }

  async putUserEntry(entry) {
    if (!USER_LAYERS.includes(entry.layer)) throw new Error('只能编辑我的词典/客户词典中的条目');
    entry.updatedAt = new Date().toISOString();
    const tx = this.db.transaction('entries', 'readwrite');
    tx.objectStore('entries').put(entry);
    await done(tx);
    this.invalidate();
    return entry;
  }

  async deleteUserEntry(id) {
    const e = await this.getEntry(id);
    if (!e) return;
    if (!USER_LAYERS.includes(e.layer)) throw new Error('来源库条目不能删除，可停用整个来源');
    const tx = this.db.transaction('entries', 'readwrite');
    tx.objectStore('entries').delete(id);
    await done(tx);
    this.invalidate();
  }

  // 原子替换某来源的全部条目；旧条目存入快照以便回滚。
  async importSourcePackage({ source, entries, problems = [] }, { fileName, sha256, counts } = {}) {
    if (entries.some(e => USER_LAYERS.includes(e.layer))) throw new Error('来源数据包不能包含用户层条目');
    const old = await this.entriesBySource(source.id);
    const prevSource = (await this.listSources()).find(s => s.id === source.id);
    const batch = makeBatch({
      sourceId: source.id, fileName, sha256, version: source.version,
      counts: counts || { total: entries.length, previous: old.length }, problems,
      previousBatchId: prevSource?.batchId
    });
    const tx = this.db.transaction(['entries', 'sources', 'batches', 'snapshots'], 'readwrite');
    await writeAll(tx, () => {
      const es = tx.objectStore('entries');
      tx.objectStore('snapshots').put({ batchId: batch.id, sourceId: source.id, entries: old, source: prevSource || null });
      for (const e of old) es.delete(e.id);
      for (const e of entries) es.put({ ...e, sourceId: source.id, batchId: batch.id });
      tx.objectStore('sources').put({
        ...source, active: prevSource?.active ?? true, batchId: batch.id, importedAt: batch.importedAt, entryCount: entries.length
      });
      if (prevSource?.batchId) {
        const bs = tx.objectStore('batches');
        const r = bs.get(prevSource.batchId);
        r.onsuccess = () => { if (r.result) bs.put({ ...r.result, status: 'superseded' }); };
      }
      tx.objectStore('batches').put(batch);
    });
    this.invalidate();
    return batch;
  }

  // 回滚到某批次导入之前的状态（来源或用户层）。
  async rollbackBatch(batchId) {
    const snap = await promisify(this.db.transaction('snapshots').objectStore('snapshots').get(batchId));
    if (!snap) throw new Error('找不到该批次的快照，无法回滚');
    const current = snap.sourceId === 'user' ? await this.userEntries() : await this.entriesBySource(snap.sourceId);
    const tx = this.db.transaction(['entries', 'sources', 'batches'], 'readwrite');
    await writeAll(tx, () => {
      const es = tx.objectStore('entries');
      for (const e of current) es.delete(e.id);
      for (const e of snap.entries) es.put(e);
      if (snap.sourceId !== 'user') {
        if (snap.source) tx.objectStore('sources').put(snap.source);
        else tx.objectStore('sources').delete(snap.sourceId);
      }
      const bs = tx.objectStore('batches');
      const r = bs.get(batchId);
      r.onsuccess = () => { if (r.result) bs.put({ ...r.result, status: 'rolled_back', rolledBackAt: new Date().toISOString() }); };
    });
    this.invalidate();
  }

  // 用户词典批量导入/恢复：先快照整个用户层，再在同一事务中写入。
  async applyUserChanges({ add = [], update = [], replaceAll = null }, { fileName = '', kind = 'import', problems = [] } = {}) {
    // 先校验再开事务：事务中途抛异常会导致已发出的写请求被提交。
    for (const e of [...add, ...(replaceAll || []), ...update.map(u => u.after)]) assertUser(e);
    const before = await this.userEntries();
    const batch = makeBatch({
      sourceId: 'user', fileName, version: kind,
      counts: { added: replaceAll ? replaceAll.length : add.length, updated: update.length, previous: before.length }, problems
    });
    const tx = this.db.transaction(['entries', 'batches', 'snapshots'], 'readwrite');
    await writeAll(tx, () => {
      const es = tx.objectStore('entries');
      tx.objectStore('snapshots').put({ batchId: batch.id, sourceId: 'user', entries: before });
      if (replaceAll) {
        for (const e of before) es.delete(e.id);
        for (const e of replaceAll) es.put(e);
      } else {
        for (const e of add) es.put(e);
        for (const u of update) es.put({ ...u.after, updatedAt: new Date().toISOString() });
      }
      tx.objectStore('batches').put(batch);
    });
    this.invalidate();
    return batch;
  }

  async setSourceActive(id, active) {
    const src = (await this.listSources()).find(s => s.id === id);
    if (!src) throw new Error('来源不存在');
    const tx = this.db.transaction('sources', 'readwrite');
    tx.objectStore('sources').put({ ...src, active });
    await done(tx);
    this.invalidate();
  }

  // 撤销授权：删除该来源条目和快照；用户条目即使引用过该来源也保留。
  async purgeSource(id) {
    const old = await this.entriesBySource(id);
    const snaps = await this.#getAll('snapshots');
    const tx = this.db.transaction(['entries', 'sources', 'snapshots'], 'readwrite');
    await writeAll(tx, () => {
      for (const e of old) if (!USER_LAYERS.includes(e.layer)) tx.objectStore('entries').delete(e.id);
      for (const s of snaps) if (s.sourceId === id) tx.objectStore('snapshots').delete(s.batchId);
      tx.objectStore('sources').delete(id);
    });
    this.invalidate();
    return old.length;
  }

  // 备份只含用户层和来源元数据（不含第三方来源词条，不含任何密钥）。
  async exportBackup() {
    return {
      format: 'tb-ai-backup/1',
      createdAt: new Date().toISOString(),
      userEntries: await this.userEntries(),
      sources: (await this.listSources()).map(({ id, name, version, license, active, importedAt, entryCount }) =>
        ({ id, name, version, license, active, importedAt, entryCount })),
      batches: await this.listBatches()
    };
  }

  async restoreBackup(backup) {
    if (backup?.format !== 'tb-ai-backup/1' || !Array.isArray(backup.userEntries)) throw new Error('不是有效的助手备份文件');
    return this.applyUserChanges({ replaceAll: backup.userEntries }, { fileName: `backup ${backup.createdAt}`, kind: 'restore' });
  }

  async counts() {
    const tx = this.db.transaction(['entries', 'sources'], 'readonly');
    const total = await promisify(tx.objectStore('entries').count());
    const user = await Promise.all(USER_LAYERS.map(l => promisify(tx.objectStore('entries').index('layer').count(l))));
    return { total, user: user[0] + user[1] };
  }
}

function assertUser(e) {
  if (!USER_LAYERS.includes(e.layer)) throw new Error(`条目 ${e.id} 不是用户层`);
  return e;
}
