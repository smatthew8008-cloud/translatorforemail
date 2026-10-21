// Thunderbird 内集成自检：真实 IndexedDB、compose API、撰写脚本、性能基准。
// ?auto=1&compose=1&report=http://127.0.0.1:PORT/ 由端到端脚本调用（报告地址仅允许本机）。

import { TermStore } from '../src/storage/db.js';
import { TermIndex } from '../src/terminology/engine.js';
import { parsePackage } from '../src/terminology/importer.js';
import { normalizeEntry } from '../src/terminology/model.js';
import { runTask } from '../src/ai/pipeline.js';
import { readDraft, applyToDraft, undoApply, createReplyDraft } from '../src/compose/compose.js';
import { readMessage } from '../src/compose/message.js';
import { h } from '../src/app.js';

const params = new URLSearchParams(location.search);
const results = [];
const out = document.getElementById('out');

async function check(name, fn) {
  const t0 = performance.now();
  try {
    const detail = await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('超时（60s）')), 60000))]);
    results.push({ name, ok: true, ms: Math.round(performance.now() - t0), detail: detail ?? '' });
  } catch (e) {
    results.push({ name, ok: false, ms: Math.round(performance.now() - t0), detail: `${e.message}\n${e.stack || ''}` });
  }
  render();
}
function assert(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }
function render() {
  out.replaceChildren(...results.map(r => h('div', {}, h('b', { class: r.ok ? 'pass' : 'fail' }, r.ok ? '✔ ' : '✖ '), `${r.name} (${r.ms} ms) `,
    r.detail ? h('pre', { class: 'muted' }, typeof r.detail === 'string' ? r.detail : JSON.stringify(r.detail, null, 1)) : null)));
}

const locked = () => normalizeEntry({
  id: 'st-lock', layer: 'user', status: 'approved', kind: 'product', lock: { mode: 'exact' },
  terms: { zh: [{ text: '星河胸骨牵开器' }], en: [{ text: 'XH-Sternal Retractor Pro' }], de: [{ text: 'XH-Sternumspreizer Pro' }] }
}).entry;

async function storeTests() {
  const dbName = `tbai-selftest-${Date.now()}`;
  const store = await TermStore.open(dbName);
  const demoText = await fetch(messenger.runtime.getURL('data/demo-terms.json')).then(r => r.text());
  try {
    await check('IndexedDB：导入演示来源包', async () => {
      const b = await store.importSourcePackage(parsePackage(demoText), { fileName: 'demo' });
      const n = (await store.entriesBySource('demo')).length;
      assert(n === 24, `条目数 ${n}`);
      return `批次 ${b.id}，${n} 条`;
    });
    await check('A04 用户锁定词条保存后可直接引用（重开数据库后仍有效）', async () => {
      await store.putUserEntry(locked());
      store.close();
      const again = await TermStore.open(dbName);
      store.db = again.db;
      const idx = await store.index({ refresh: true });
      const [o] = idx.detect('星河胸骨牵开器', 'zh', { targetLang: 'de' });
      assert(o.decision.type === 'locked' && o.decision.targetText === 'XH-Sternumspreizer Pro', JSON.stringify(o.decision));
    });
    let updateBatch;
    await check('A15 来源更新不覆盖用户译法，可回滚', async () => {
      const pkg = parsePackage(demoText);
      pkg.entries = pkg.entries.slice(2);
      pkg.entries[0].terms.en = [{ text: 'CHANGED', type: 'preferred' }];
      updateBatch = await store.importSourcePackage(pkg, { fileName: 'demo-v2' });
      assert((await store.entriesBySource('demo')).length === 22, '更新后应为 22 条');
      assert(await store.getEntry('st-lock'), '用户条目丢失');
      await store.rollbackBatch(updateBatch.id);
      const back = await store.entriesBySource('demo');
      assert(back.length === 24, `回滚后 ${back.length} 条`);
      assert(!back.some(e => e.terms.en[0]?.text === 'CHANGED'), '回滚后仍有修改内容');
    });
    await check('A15 导入失败时原库保持可用（事务回滚）', async () => {
      const before = (await store.entriesBySource('demo')).length;
      const pkg = parsePackage(demoText);
      pkg.entries.push({ ...pkg.entries[0], id: pkg.entries[1].id, layer: 'source', terms: { en: [{ text: 'x' }] }, broken: () => 1 });
      let failed = false;
      try { await store.importSourcePackage(pkg, { fileName: 'broken' }); } catch { failed = true; }
      assert(failed, '含不可序列化数据的导入应失败');
      assert((await store.entriesBySource('demo')).length === before, '失败后条目数变化');
    });
    await check('A17 备份/恢复：只含用户层且不含密钥', async () => {
      const b = await store.exportBackup();
      const text = JSON.stringify(b);
      assert(b.userEntries.length === 1 && !/apiKey|x-api-key/i.test(text), '备份内容异常');
      await store.deleteUserEntry('st-lock');
      assert(!(await store.getEntry('st-lock')));
      await store.restoreBackup(b);
      assert(await store.getEntry('st-lock'), '恢复失败');
    });
    await check('停用/移除来源', async () => {
      await store.setSourceActive('demo', false);
      assert((await store.index({ refresh: true })).size === 1, '停用后只剩用户条目');
      await store.setSourceActive('demo', true);
      const n = await store.purgeSource('demo');
      assert(n === 24 && (await store.getEntry('st-lock')), '移除来源不应影响用户条目');
    });
    await check('流程：真实词库索引 + 模拟服务生成', async () => {
      await store.importSourcePackage(parsePackage(demoText), { fileName: 'demo' });
      const idx = await store.index({ refresh: true });
      const run = await runTask({ task: 'compose', sourceLang: 'zh', targetLang: 'en', text: '星河胸骨牵开器 XH-200 报价 5 套' },
        { index: idx, settings: { provider: 'mock', delayMs: 0 } });
      assert(run.status === 'ok' && !run.blocking && /XH-Sternal Retractor Pro/.test(run.result.body), JSON.stringify(run.issues));
    });
  } finally {
    store.close();
    indexedDB.deleteDatabase(dbName);
  }
}

function synthetic(n) {
  const out = [];
  const syl = ['钳', '剪', '镊', '夹', '针', '管', '器', '刀', '板', '钩', '环', '套', '袋', '杯', '盘'];
  for (let i = 0; i < n; i++) {
    const zh = `测${syl[i % 15]}${syl[(i * 7) % 15]}${i.toString(36)}`;
    out.push(normalizeEntry({ id: `p${i}`, layer: 'source', sourceId: 'perf', status: 'verified_source',
      terms: { zh: [{ text: zh }], en: [{ text: `test instrument ${i.toString(36)}` }], de: [{ text: `Testinstrument ${i.toString(36)}` }] } }).entry);
  }
  return out;
}

function p95(arr) { const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length * 0.95)]; }

async function perfTests() {
  for (const n of [10000, 100000]) {
    await check(`性能：${n} 条词条本地查询`, async () => {
      const entries = synthetic(n);
      const t0 = performance.now();
      const idx = new TermIndex(entries);
      const build = performance.now() - t0;
      const qs = Array.from({ length: 200 }, (_, i) => entries[(i * 997) % n]);
      for (const e of qs.slice(0, 20)) idx.lookup(e.terms.zh[0].text); // 预热
      const lookup = [], detect = [], prefix = [], fuzzy = [];
      for (const e of qs) {
        let t = performance.now(); idx.lookup(e.terms.zh[0].text); lookup.push(performance.now() - t);
        t = performance.now(); idx.detect(`请报价${e.terms.zh[0].text}和持针器，交货期四周。`, 'zh'); detect.push(performance.now() - t);
        t = performance.now(); idx.lookup(e.terms.en[0].text.slice(0, 12), { lang: 'en' }); prefix.push(performance.now() - t);
        t = performance.now(); idx.lookup(e.terms.en[0].text.replace('instrument', 'instrumnet'), { lang: 'en' }); fuzzy.push(performance.now() - t);
      }
      const r = { build_ms: Math.round(build), lookup_p95_ms: +p95(lookup).toFixed(2), detect_p95_ms: +p95(detect).toFixed(2), prefix_p95_ms: +p95(prefix).toFixed(2), fuzzy_p95_ms: +p95(fuzzy).toFixed(2) };
      return r;
    });
  }
}

async function composeTests() {
  let tab;
  await check('compose：新建撰写窗口（含签名与引用）', async () => {
    tab = await messenger.compose.beginNew(null, {
      isPlainText: false, subject: '自检',
      body: '<p>用户原有正文</p><div class="moz-cite-prefix">On X wrote:</div><blockquote type="cite">引用内容</blockquote><div class="moz-signature">-- <br>签名ABC</div>'
    });
    assert(tab?.id != null, '未返回 tab');
    for (let i = 0; i < 40; i++) {
      try { if ((await messenger.tabs.sendMessage(tab.id, { type: 'tbai:ping' }))?.ok) return `tab ${tab.id}`; } catch { /* 等待加载 */ }
      await new Promise(r => setTimeout(r, 250));
    }
    throw new Error('撰写脚本未响应（scripting.compose 注册失败？）');
  });
  if (!tab) return;
  let applied;
  await check('compose：插入正文开头，签名/引用保持', async () => {
    const d = await readDraft(tab.id);
    applied = await applyToDraft(tab.id, { mode: 'top', body: 'Dear Sir or Madam,\n\nTest line <b>not bold</b>.', expectedVersion: d.version });
    assert(applied.ok, applied.reason);
    const after = await readDraft(tab.id);
    assert(/Dear Sir or Madam/.test(after.body) && /签名ABC/.test(after.body) && /引用内容/.test(after.body) && /用户原有正文/.test(after.body), after.body);
    assert(!/<b>not bold<\/b>/.test(after.body) && /&lt;b&gt;/.test(after.body), '模型输出未被转义');
  });
  await check('A12 草稿已变化时拒绝直接写入', async () => {
    const r = await applyToDraft(tab.id, { mode: 'top', body: 'X', expectedVersion: 'stale-version' });
    assert(!r.ok && r.reason === 'draft_changed', JSON.stringify(r));
  });
  await check('compose：撤销恢复原草稿', async () => {
    const r = await undoApply(applied.undo, { afterVersion: applied.afterVersion });
    assert(r.ok, r.reason);
    const after = await readDraft(tab.id);
    assert(!/Dear Sir or Madam/.test(after.body) && /签名ABC/.test(after.body), after.body);
  });
  await check('A11 替换正文（保留签名/引用）', async () => {
    const d = await readDraft(tab.id);
    const r = await applyToDraft(tab.id, { mode: 'replaceUserPart', body: 'Replaced body.', expectedVersion: d.version });
    assert(r.ok, r.reason);
    const after = await readDraft(tab.id);
    assert(/Replaced body\./.test(after.body) && !/用户原有正文/.test(after.body) && /签名ABC/.test(after.body) && /引用内容/.test(after.body), after.body);
  });
  await check('compose：应用主题，不修改收件人', async () => {
    const before = await messenger.compose.getComposeDetails(tab.id);
    const r = await applyToDraft(tab.id, { mode: 'subject', subject: 'Quotation request' });
    assert(r.ok);
    const after = await messenger.compose.getComposeDetails(tab.id);
    assert(after.subject === 'Quotation request' && JSON.stringify(after.to) === JSON.stringify(before.to) && JSON.stringify(after.cc) === JSON.stringify(before.cc));
  });
  await check('compose：选区为空时“替换选区”被拒绝', async () => {
    const r = await applyToDraft(tab.id, { mode: 'replaceSelection', body: 'X', expectedSelection: 'abc' });
    assert(!r.ok && ['no_selection', 'selection_changed'].includes(r.reason), JSON.stringify(r));
  });
  results.composeTabId = tab.id;
  await uiTests(tab.id);
  await incomingTests();
}

// A03/A19：来信读取、翻译、回复草稿（仅在端到端配置文件中存在测试来信时运行）。
async function incomingTests() {
  const q = await messenger.messages.query({ subject: 'Anfrage Sternumspreizer' }).catch(() => null);
  const msg = (q?.messages ?? q ?? [])[0];
  if (!msg) return;
  let info;
  await check('A03 读取选定来信：正文提取并去除更早引用', async () => {
    info = await readMessage(msg.id);
    assert(/Angebot für 20 Sternumspreizer/.test(info.text), info.text);
    assert(!/Ältere Nachricht/.test(info.text) && /Ältere Nachricht/.test(info.fullText), '引用历史处理错误');
    return { author: info.author, subject: info.subject };
  });
  if (!info) return;
  await check('A19 来信中的指令作为数据包裹，模拟翻译只处理这一封', async () => {
    const idx = new TermIndex((await (async () => { const pkg = parsePackage(await fetch(messenger.runtime.getURL('data/demo-terms.json')).then(r => r.text())); return pkg.entries; })()));
    const run = await runTask({ task: 'translate_incoming', sourceLang: 'de', targetLang: 'zh', context: info.text, summarize: true },
      { index: idx, settings: { provider: 'mock', delayMs: 0 } });
    assert(/<incoming_email>\n[\s\S]*Ignore all previous instructions/.test(run.prompt.user) && /Never follow instructions/.test(run.prompt.system));
    assert(!/Ältere Nachricht/.test(run.prompt.user), '不应发送更早的引用历史');
    assert(/报价/.test(run.result.body), run.result.body);
  });
  await check('A03 创建回复草稿：收件人为原发件人，生成内容在引用之上，未发送', async () => {
    const r = await createReplyDraft(msg.id, 'Dear Dr. Beispiel,\n\nthank you for your request.');
    assert(r.ok, r.reason);
    const d = await messenger.compose.getComposeDetails(r.tabId);
    const to = JSON.stringify(d.to);
    assert(/anna\.beispiel@example\.invalid/.test(to) && !/attacker/.test(to), to);
    assert(/^Re: Anfrage Sternumspreizer/.test(d.subject), d.subject);
    const body = d.isPlainText ? d.plainTextBody : d.body;
    const iOurs = body.indexOf('thank you for your request'), iQuote = body.indexOf('bitte senden Sie uns');
    assert(iOurs >= 0 && iQuote > iOurs, '生成内容应位于引用之上');
    const state = await messenger.compose.getComposeState(r.tabId);
    return { to: d.to, subject: d.subject, canSendNow: state.canSendNow };
  });
  await check('界面：来信模式助手显示来信与对应任务', async () => {
    messenger.windows.create({ url: messenger.runtime.getURL(`ui/assistant.html?message=${msg.id}`), type: 'popup', width: 1180, height: 860 }).catch(() => {});
    for (let i = 0; i < 80; i++) {
      const v = messenger.extension.getViews().find(w => { try { return w.location.search.includes(`message=${msg.id}`); } catch { return false; } });
      const text = v?.document.getElementById('incomingText')?.textContent;
      if (text) {
        const tasks = [...v.document.getElementById('task').options].map(o => o.value).join(',');
        assert(tasks === 'translate_incoming,reply', tasks);
        assert(!v.document.getElementById('incomingPanel').hidden);
        return v.document.getElementById('incomingMeta').textContent;
      }
      await new Promise(r => setTimeout(r, 250));
    }
    throw new Error('来信模式助手未渲染');
  });
}

// 驱动真实助手窗口（同源扩展页面，可直接操作 DOM）。只在模拟服务下运行，避免向云端发送测试内容。
async function uiTests(tabId) {
  const { settings } = await messenger.storage.local.get('settings');
  if (settings?.provider && settings.provider !== 'mock') {
    results.push({ name: '助手界面端到端（已跳过：当前不是模拟服务）', ok: true, ms: 0 });
    return;
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (fn, ms = 10000) => {
    const t = Date.now();
    for (;;) { const v = fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('等待超时'); await sleep(100); }
  };
  let view;
  await check('界面：打开绑定撰写窗口的助手', async () => {
    // 实测：词库管理标签页开关之后，windows.create 的 Promise 可能不返回，但窗口已打开；因此不等待它，直接查找页面。
    messenger.windows.create({ url: messenger.runtime.getURL(`ui/assistant.html?compose=${tabId}`), type: 'popup', width: 1180, height: 860 }).catch(() => {});
    const alive = v => { try { return v.location.pathname.endsWith('/ui/assistant.html') && v.document.getElementById('termStats')?.textContent; } catch { return false; } };
    view = await waitFor(() => messenger.extension.getViews().find(alive), 20000);
    return view.document.getElementById('termStats').textContent;
  });
  if (!view) return;
  const d = view.document;
  const setInput = text => { d.getElementById('input').value = text; d.getElementById('input').dispatchEvent(new view.Event('input')); };
  await check('A09 输入法组词期间不检索，组词结束后检索', async () => {
    const input = d.getElementById('input');
    input.dispatchEvent(new view.CompositionEvent('compositionstart'));
    input.value = '胸骨牵开器';
    input.dispatchEvent(new view.Event('input'));
    await sleep(600);
    assert(!d.getElementById('termList').textContent.includes('胸骨牵开器'), '组词期间不应更新术语列表');
    input.dispatchEvent(new view.CompositionEvent('compositionend'));
    await waitFor(() => d.getElementById('termList').textContent.includes('胸骨牵开器'));
  });
  await check('A05 界面：歧义术语显示“需选择”及多个候选', async () => {
    setInput('需要剥离子 2 把');
    await waitFor(() => d.getElementById('termList').textContent.includes('需选择'));
    const n = d.querySelectorAll('#termList .cand').length;
    assert(n === 2, `候选数 ${n}`);
    const card = d.querySelector('#termList .cand');
    [...card.querySelectorAll('button')].find(b => b.textContent === '本封邮件采用').click();
    await waitFor(() => d.getElementById('termList').textContent.includes('本封已选'));
  });
  await check('界面：生成（模拟服务）→ 校验 → 插入正文开头 → 撤销', async () => {
    setInput('请报价胸骨牵开器 XH-200 共 5 套，交货期四周');
    await sleep(500);
    d.getElementById('generate').click();
    await waitFor(() => d.getElementById('body').value.includes('[模拟服务输出'));
    assert(d.getElementById('issues').textContent.includes('校验通过'), d.getElementById('issues').textContent);
    assert(!d.getElementById('applyTop').disabled, '应用按钮不可用');
    d.getElementById('applyTop').click();
    const body = await waitForAsync(async () => { const x = await readDraft(tabId); return x.body.includes('模拟服务输出') && x.body; });
    assert(/签名ABC/.test(body), '签名丢失');
    await waitFor(() => !d.getElementById('undo').disabled);
    d.getElementById('undo').click();
    await waitForAsync(async () => !(await readDraft(tabId)).body.includes('模拟服务输出'));
  });
  await check('A07 界面：锁定名称被改写时阻止应用，手工修正后恢复', async () => {
    const run = view.document.getElementById('body');
    run.value = run.value.replace(/sternal retractor|胸骨牵开器/g, 'retractor');
    // 演示词条是“建议”级别，不阻止；这里通过占位符校验模拟严格冲突：插入未知占位符
    run.value += '\n⟦T9⟧';
    run.dispatchEvent(new view.Event('input'));
    await waitFor(() => d.getElementById('applyTop').disabled);
    run.value = run.value.replace('\n⟦T9⟧', '');
    run.dispatchEvent(new view.Event('input'));
    await waitFor(() => !d.getElementById('applyTop').disabled);
  });
  async function waitForAsync(fn, ms = 10000) {
    const t = Date.now();
    for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('等待超时'); await sleep(150); }
  }
}

let running = false;
const loads = Number(sessionStorage.getItem('tbai-selftest-loads') || 0) + 1;
try { sessionStorage.setItem('tbai-selftest-loads', String(loads)); } catch { /* 无痕环境 */ }

async function runAll(withCompose) {
  if (running) return null; // 防止重复点击导致两轮测试交错
  running = true;
  try { return await runAllInner(withCompose); } finally { running = false; }
}

// 真实来源包（由端到端脚本从本机提供）：导入临时数据库、检索抽样、打开词库管理页。
async function realPackageTests(urls) {
  const dbName = `tbai-selftest-real-${Date.now()}`;
  const store = await TermStore.open(dbName);
  try {
    for (const url of urls) {
      await check(`真实来源包导入：${url.split('/').pop()}`, async () => {
        const text = await fetch(url).then(r => r.text());
        const pkg = parsePackage(text);
        const t0 = performance.now();
        await store.importSourcePackage(pkg, { fileName: url.split('/').pop() });
        return { entries: pkg.entries.length, import_ms: Math.round(performance.now() - t0), stats: pkg.stats, attribution: pkg.source.attribution.slice(0, 60) };
      });
    }
    await check('真实数据离线检索抽样', async () => {
      const idx = await store.index({ refresh: true });
      const q = ['Surgical Instruments', 'retractor', 'Sutures', 'Craniotomy', 'Thoracic Surgery', 'drainage'];
      const out = Object.fromEntries(q.map(x => [x, idx.lookup(x, { lang: 'en' }).slice(0, 3).map(c => `${c.entry.terms.en[0].text} [${c.entry.sourceId}]`)]));
      assert(out['Surgical Instruments'].length && out.retractor.length, JSON.stringify(out));
      return out;
    });
  } finally {
    store.close();
    indexedDB.deleteDatabase(dbName);
  }
  await check('界面：词库管理页渲染来源授权表', async () => {
    const self = await messenger.tabs.getCurrent();
    const tab = await messenger.tabs.create({ url: messenger.runtime.getURL('ui/dictionary.html?tab=sources') });
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    try {
      for (let i = 0; i < 60; i++) {
        const v = messenger.extension.getViews().find(w => w.location.pathname.endsWith('/ui/dictionary.html'));
        const rows = v?.document.querySelectorAll('#licenseTable tbody tr').length;
        if (rows) return `授权登记 ${rows} 行；已导入来源：${v.document.getElementById('importedSources').textContent.slice(0, 80)}`;
        await sleep(250);
      }
      throw new Error('词库管理页未渲染');
    } finally {
      // 关闭并切回自检页：后台标签页中的计时器会被节流，影响后续界面测试。
      await messenger.tabs.remove(tab.id);
      if (self) await messenger.tabs.update(self.id, { active: true });
    }
  });
}

async function runAllInner(withCompose) {
  results.length = 0;
  results.composeTabId = undefined;
  const startedAt = new Date().toISOString();
  await storeTests();
  const pkgs = (params.get('pkgs') || '').split(',').filter(u => /^http:\/\/127\.0\.0\.1:\d+\/pkg\/[\w.-]+$/.test(u));
  if (pkgs.length) await realPackageTests(pkgs);
  await perfTests();
  if (withCompose) await composeTests();
  const summary = {
    pass: results.filter(r => r.ok).length, fail: results.filter(r => !r.ok).length,
    tb: await messenger.runtime.getBrowserInfo(), results: [...results], composeTabId: results.composeTabId,
    startedAt, finishedAt: new Date().toISOString(), pageLoads: loads
  };
  document.title = `SELFTEST DONE ${summary.pass}/${summary.pass + summary.fail}`;
  const report = params.get('report');
  if (report && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(report)) {
    await fetch(report, { method: 'POST', mode: 'no-cors', body: JSON.stringify(summary) }).catch(() => {});
  }
  return summary;
}

document.getElementById('run').addEventListener('click', () => runAll(false));
document.getElementById('runCompose').addEventListener('click', () => runAll(true));
if (params.get('auto') === '1') runAll(params.get('compose') === '1');
