// Thunderbird 内集成自检：真实 IndexedDB、compose API、撰写脚本、性能基准。
// ?auto=1&compose=1&report=http://127.0.0.1:PORT/ 由端到端脚本调用（报告地址仅允许本机）。

import { TermStore } from '../src/storage/db.js';
import { TermIndex } from '../src/terminology/engine.js';
import { parsePackage, buildSyncFile, parseSyncFile, analyzeSync, resolveSync } from '../src/terminology/importer.js';
import { normalizeEntry } from '../src/terminology/model.js';
import { runTask } from '../src/ai/pipeline.js';
import { readDraft, applyToDraft, undoApply, createReplyDraft } from '../src/compose/compose.js';
import { readMessage } from '../src/compose/message.js';
import { h } from '../src/app.js';
import { loadSettings, saveSettings } from '../src/settings/settings.js';
import { sanitizeSignatureHtml, trimEmptyEdges, newSignature, saveSignatures, loadSignatures, signatureBlock, signatureText } from '../src/signatures/signatures.js';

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
  await signatureTests(tab.id);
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
  await workbenchReplyTests(msg.id);
}

// ---------- 工作台界面端到端（同源扩展页面，直接操作 DOM） ----------
// 只在端到端临时配置文件（auto=1）中运行，并把实时翻译/重新生成都切到模拟服务，绝不改动用户真实设置。
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 12000) {
  const t = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('等待超时'); await sleep(120); }
}
async function useMockServices() {
  if (params.get('auto') !== '1') return false;
  const s = await loadSettings();
  s.liveProfile = 'mock';
  s.regenProfile = 'mock';
  s.liveDelayMs = 600;
  s.profiles.mock.delayMs = 50;
  await saveSettings(s);
  return true;
}
async function openWorkbench(query) {
  messenger.windows.create({ url: messenger.runtime.getURL(`ui/workbench.html?${query}`), type: 'popup', width: 1360, height: 900 }).catch(() => {});
  return waitFor(() => messenger.extension.getViews().find(v => {
    try { return v.location.pathname.endsWith('/ui/workbench.html') && v.location.search.includes(query) && /本地词库/.test(v.document.getElementById('termStats')?.textContent); } catch { return false; }
  }), 20000);
}
const segTexts = d => [...d.querySelectorAll('#tgt .seg:not(.blank)')].map(e => e.firstChild?.textContent ?? '');

async function uiTests(tabId) {
  if (!(await useMockServices())) {
    results.push({ name: '工作台界面端到端（已跳过：仅在自动化临时配置文件中运行）', ok: true, ms: 0 });
    return;
  }
  await check('设置页：OpenCode Go 卡片（接口路由、风险提示）与“添加自定义服务”', async () => {
    const tab = await messenger.tabs.create({ url: messenger.runtime.getURL('ui/options.html') });
    try {
      const v = await waitFor(() => messenger.extension.getViews().find(w => { try { return w.location.pathname.endsWith('/ui/options.html') && w.document.querySelector('.card[data-profile="opencodego"]'); } catch { return false; } }));
      const doc = v.document;
      assert(!doc.querySelector('.card[data-profile="opencode"]'), 'OpenCode Zen 卡片应已移除');
      const card = doc.querySelector('.card[data-profile="opencodego"]');
      assert(/编程助手/.test(card.textContent), '应显示 Go 用途风险提示');
      const model = card.querySelector('input[list]');
      const warn = card.querySelector('.route').nextElementSibling;
      const set = m => { model.value = m; model.dispatchEvent(new v.Event('input')); return card.querySelector('.route').textContent; };
      assert(/OpenAI 兼容接口/.test(set('deepseek-v4.1-flash')), '默认模型应走 OpenAI 兼容接口');
      assert(/Anthropic 接口/.test(set('qwen3.8-max')));
      assert(/不支持/.test(set('gpt-6-luna')));
      set('beam-free');
      assert(!warn.hidden, '免费模型应显示配额提醒');
      set('glm-5.3');
      assert(warn.hidden);
      // 添加自定义服务
      const before = doc.querySelectorAll('.card').length;
      doc.getElementById('addCustom').click();
      const custom = await waitFor(() => doc.querySelectorAll('.card').length === before + 1 && doc.querySelector('.card[data-profile^="custom"]'));
      assert(/自定义服务 \d/.test(custom.querySelector('h3').textContent));
      assert([...doc.getElementById('liveProfile').options].some(o => /自定义服务/.test(o.textContent)), '新服务应出现在默认服务选择中');
      const type = custom.querySelector('select');
      const tokenParam = [...custom.querySelectorAll('select')].find(sel => [...sel.options].some(o => o.value === 'max_completion_tokens'));
      assert(!tokenParam.hidden);
      type.value = 'anthropic';
      type.dispatchEvent(new v.Event('change'));
      assert(tokenParam.hidden, '切换到 Anthropic 后应隐藏 OpenAI 专用选项');
      v.confirm = () => true;
      [...custom.querySelectorAll('button')].find(b => b.textContent === '删除此服务').click();
      await waitFor(() => !doc.querySelector('.card[data-profile^="custom"]'));
      return [...doc.querySelectorAll('.card h3')].map(e => e.firstChild.textContent).join(' / ');
    } finally {
      const self = await messenger.tabs.getCurrent();
      await messenger.tabs.remove(tab.id);
      if (self) await messenger.tabs.update(self.id, { active: true });
    }
  });
  let view;
  await check('工作台：打开绑定撰写窗口的工作台（新邮件双栏）', async () => {
    view = await openWorkbench(`compose=${tabId}`);
    const d = view.document;
    assert(!d.getElementById('editorSec').hidden && d.getElementById('incomingSec').hidden, '新邮件应直接显示编写区');
    return d.getElementById('termStats').textContent;
  });
  if (!view) return;
  const d = view.document;
  const src = d.getElementById('src');
  const type = text => { src.value = text; src.dispatchEvent(new view.Event('input')); };

  await check('A09 输入法组词期间不翻译，组词结束后实时翻译', async () => {
    src.dispatchEvent(new view.CompositionEvent('compositionstart'));
    src.value = '尊敬的客户：';
    src.dispatchEvent(new view.Event('input'));
    await sleep(1200);
    assert(!segTexts(d).length, '组词期间不应翻译');
    src.dispatchEvent(new view.CompositionEvent('compositionend'));
    await waitFor(() => segTexts(d).some(t => t.includes('[MOCK-EN]')));
  });
  await check('实时翻译：逐行出译文，只重译改动的行，校验通过', async () => {
    type('尊敬的客户：\n\n胸骨牵开器 XH-200 共 5 套');
    await waitFor(() => segTexts(d).length === 2 && segTexts(d)[1].includes('sternal retractor'));
    type('尊敬的客户：\n\n胸骨牵开器 XH-200 共 5 套\n交货期四周');
    await waitFor(() => segTexts(d).length === 3);
    assert(/已译 1 行/.test(d.getElementById('tgtStatus').textContent), d.getElementById('tgtStatus').textContent);
    assert(d.getElementById('issues').textContent.includes('校验通过'), d.getElementById('issues').textContent);
    return d.getElementById('tgtStatus').textContent;
  });
  await check('右侧手改：保留手改译文，新增行不覆盖它', async () => {
    const first = d.querySelector('#tgt .seg:not(.blank)');
    first.firstChild.textContent = 'Dear valued customer,';
    first.dispatchEvent(new view.Event('input'));
    await waitFor(() => first.classList.contains('edited'));
    type(src.value + '\n请确认');
    await waitFor(() => segTexts(d).length === 4);
    assert(segTexts(d)[0] === 'Dear valued customer,', segTexts(d)[0]);
  });
  await check('A05 歧义术语：侧栏显示“需选择”，选择后该行按所选译法重译', async () => {
    type(src.value + '\n剥离子 2 把');
    await waitFor(() => d.getElementById('termList').textContent.includes('需选择'));
    const card = [...d.querySelectorAll('#termList .term')].find(t => t.querySelector('.surface')?.textContent === '剥离子');
    assert(card && card.querySelectorAll('.cand').length === 2, '剥离子应有 2 个候选');
    [...card.querySelectorAll('.cand button')].find(b => b.textContent === '本封采用').click();
    await waitFor(() => segTexts(d).some(t => /periosteal elevator|nerve dissector/.test(t)));
  });
  await check('选中文字加入词典（固定译法）→ 含该词的行自动重译', async () => {
    type(src.value + '\n星光吸引头 2 个');
    await waitFor(() => segTexts(d).length === 6);
    const start = src.value.indexOf('星光吸引头');
    src.focus();
    src.setSelectionRange(start, start + 5);
    src.dispatchEvent(new view.MouseEvent('mouseup'));
    assert(d.getElementById('qaZh').value === '星光吸引头', `未自动填入：${d.getElementById('qaZh').value}`);
    d.getElementById('qaEn').value = 'Starlight Suction Tip';
    d.getElementById('qaSave').click();
    await waitFor(() => segTexts(d).some(t => t.includes('Starlight Suction Tip')));
    assert(d.getElementById('termList').textContent.includes('固定译法'));
  });
  await check('A07 手改破坏固定译法 → 写入按钮禁用；恢复后可写入', async () => {
    const seg = [...d.querySelectorAll('#tgt .seg')].find(e => e.textContent.includes('Starlight Suction Tip'));
    const orig = seg.firstChild.textContent;
    seg.firstChild.textContent = orig.replace('Starlight Suction Tip', 'suction tip');
    seg.dispatchEvent(new view.Event('input'));
    await waitFor(() => d.getElementById('writeTop').disabled && /固定译法/.test(d.getElementById('issues').textContent));
    seg.firstChild.textContent = orig;
    seg.dispatchEvent(new view.Event('input'));
    await waitFor(() => !d.getElementById('writeTop').disabled);
  });
  await check('重新生成：用所选服务重译全部，手改行保留', async () => {
    const before = segTexts(d).length;
    d.getElementById('tgtStatus').textContent = '';
    d.getElementById('regen').click();
    const status = await waitFor(() => { const t = d.getElementById('tgtStatus').textContent; return /^已译 \d+ 行/.test(t) && t; });
    const n = Number(status.match(/已译 (\d+) 行/)[1]);
    const edited = d.querySelectorAll('#tgt .seg.edited').length;
    assert(n === before - edited, `应重译 ${before - edited} 行（共 ${before} 行，手改 ${edited} 行），实际 ${n}`);
    assert(segTexts(d)[0] === 'Dear valued customer,', '手改行被覆盖');
    return status;
  });
  await check('主题：填写中文主题后自动翻译（正文无改动时也翻译，主题术语生效）', async () => {
    const s = d.getElementById('subjectSrc');
    s.value = '报价'; s.dispatchEvent(new view.Event('input'));
    await waitFor(() => /quotation/.test(d.getElementById('subjectOut').value));
    return d.getElementById('subjectOut').value;
  });
  await check('润色：逐行对比 → 采用（不锁定）→ 还能再次重新生成', async () => {
    d.getElementById('polish').click();
    const ok = await waitFor(() => d.getElementById('dlg').open && d.querySelector('#dlgButtons button[value="ok"]'));
    assert(d.querySelectorAll('#dlgBody .grid2 .r').length >= 3, '应逐行对比');
    ok.click();
    await waitFor(() => segTexts(d).every(t => t.startsWith('[POLISHED]')) && !d.getElementById('dlg').open);
    assert(!d.querySelector('#tgt .seg.edited'), '润色结果不应被当作手改锁定');
    assert([...d.querySelectorAll('#tgt .seg .by')].some(b => b.textContent === '润色'), '应标注“润色”');
    d.getElementById('regen').click();
    await waitFor(() => segTexts(d).every(t => t.startsWith('[MOCK-EN]')));
  });
  await check('写入撰写窗口：附所选签名 + 同时应用主题 → 一次撤销全部恢复', async () => {
    const sigs = await loadSignatures();
    assert(sigs.length, '需要已保存的签名');
    const sel = d.getElementById('sigSelect');
    await waitFor(() => sel.options.length > 1);
    sel.value = sigs[0].id; sel.dispatchEvent(new view.Event('change'));
    assert(d.getElementById('applySubjectOnWrite').checked, '新邮件默认应同时应用主题');
    const before = await messenger.compose.getComposeDetails(tabId);
    d.getElementById('writeTop').click();
    const after = await waitFor(async () => { const x = await readDraft(tabId); return x.body.includes('[MOCK-EN]') && x; });
    assert(/签名ABC/.test(after.body) && /tbai-signature/.test(after.body) && /Max Muster/.test(after.body), '写入内容或签名异常');
    assert(after.body.indexOf('[MOCK-EN]') < after.body.indexOf('tbai-signature'), '签名应在译文之后');
    assert(after.subject === d.getElementById('subjectOut').value, `主题未应用：${after.subject}`);
    await waitFor(() => !d.getElementById('undo').disabled);
    d.getElementById('undo').click();
    const back = await waitFor(async () => { const x = await readDraft(tabId); return !x.body.includes('[MOCK-EN]') && x; });
    assert(back.subject === before.subject, '撤销应恢复原主题');
  });
}

async function workbenchReplyTests(messageId) {
  if (params.get('auto') !== '1') return;
  let view;
  await check('工作台来信：原文 | 中文逐段对照，自动翻译', async () => {
    view = await openWorkbench(`message=${messageId}`);
    const d = view.document;
    await waitFor(() => d.querySelectorAll('#incomingGrid .tr').length && [...d.querySelectorAll('#incomingGrid .tr')].every(e => !e.classList.contains('pending')));
    assert(d.getElementById('editorSec').hidden, '创建回复前不应显示编写区');
    const rows = d.querySelectorAll('#incomingGrid .r').length;
    assert(![...d.querySelectorAll('#incomingGrid .orig')].some(e => /Ältere Nachricht/.test(e.textContent)), '默认不应包含更早引用');
    return `${rows} 段；${d.querySelector('#incomingGrid .tr').textContent.slice(0, 40)}`;
  });
  if (!view) return;
  const d = view.document;
  await check('工作台来信：点“创建回复”展开编写区，写中文 → 实时译文 → 写入回复草稿 → 再次更新', async () => {
    d.getElementById('startReply').click();
    assert(!d.getElementById('editorSec').hidden && d.getElementById('incomingSec').classList.contains('compact'));
    assert(/^Re: Anfrage Sternumspreizer/.test(d.getElementById('subjectOut').value), d.getElementById('subjectOut').value);
    assert(!d.getElementById('applySubjectOnWrite').checked, '回复时默认不应用新主题');
    const subj = d.getElementById('subjectSrc');
    subj.value = '新报价'; subj.dispatchEvent(new view.Event('input'));
    await waitFor(() => /^Re: \[MOCK\]/.test(d.getElementById('subjectOut').value));
    subj.value = ''; subj.dispatchEvent(new view.Event('input'));
    assert(/^Re: Anfrage Sternumspreizer/.test(d.getElementById('subjectOut').value), '清空中文主题应恢复 Re: 原主题');
    const src = d.getElementById('src');
    src.value = '尊敬的 Beispiel 博士：\n感谢询价，20 套胸骨牵开器可在 4 周内交货。\n此致';
    src.dispatchEvent(new view.Event('input'));
    await waitFor(() => segTexts(d).length === 3 && !d.getElementById('writeReply').disabled);
    d.getElementById('writeReply').click();
    const find = async marker => {
      for (const t of await messenger.tabs.query({ type: 'messageCompose' })) {
        const x = await messenger.compose.getComposeDetails(t.id);
        const body = x.isPlainText ? x.plainTextBody : x.body;
        if (/^Re: Anfrage Sternumspreizer/.test(x.subject) && body.includes(marker)) return { ...x, body };
      }
      return null;
    };
    const created = await waitFor(() => find('感谢询价'));
    assert(/anna\.beispiel@example\.invalid/.test(JSON.stringify(created.to)), JSON.stringify(created.to));
    assert(created.body.indexOf('感谢询价') < created.body.indexOf('bitte senden Sie uns'), '回复应位于引用之上');
    assert(/sternal retractor/.test(created.body), '草稿应为译文');
    await waitFor(() => d.getElementById('writeReply').textContent === '更新回复草稿');
    src.value += '\n附件为产品目录。';
    src.dispatchEvent(new view.Event('input'));
    await waitFor(() => segTexts(d).length === 4);
    d.getElementById('writeReply').click();
    const updated = await waitFor(() => find('附件为产品目录'));
    assert((updated.body.match(/感谢询价/g) || []).length === 1 && /bitte senden Sie uns/.test(updated.body), '更新应替换而不是重复插入，并保留引用');
  });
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
  await syncTests();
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

// ---------- 签名：编辑器、净化、插入到光标处；词典多设备同步 ----------
const SIG_FIXTURE = '<p><br></p><div class="moz-signature">--<div><b><font size="4">Max Muster</font></b></div><div><font size="2">Mobile: +49 170 0000000</font></div>' +
  '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" width="151" height="80" alt="">' +
  '<img src="x" onerror="alert(1)"><script>alert(2)</script><a href="javascript:alert(3)">bad</a><a href="https://www.example.com">web</a></div>';

async function signatureTests(tabId) {
  if (params.get('auto') !== '1') return; // 只在临时配置文件中运行：会写入签名存储
  let sig;
  await check('签名：导入的 HTML 被净化（脚本/事件/危险链接移除，图片与格式保留）', async () => {
    const clean = trimEmptyEdges(sanitizeSignatureHtml(SIG_FIXTURE));
    assert(!/script|onerror|javascript:/i.test(clean), clean);
    assert(/data:image\/png;base64/.test(clean) && /Max Muster/.test(clean) && /https:\/\/www\.example\.com/.test(clean), '应保留图片、文字与安全链接');
    assert(!/^<p><br><\/p>/.test(clean), '应去掉开头空段落');
    sig = { ...newSignature(1), name: '销售', purpose: '报价邮件', html: clean, lineHeight: 1.5 };
    await saveSignatures([sig]);
  });
  await check('签名管理页：编辑字号与行间距、源码模式净化、保存', async () => {
    const tab = await messenger.tabs.create({ url: messenger.runtime.getURL('ui/signatures.html') });
    try {
      const v = await waitFor(() => messenger.extension.getViews().find(w => { try { return w.location.pathname.endsWith('/ui/signatures.html') && w.document.querySelector('.sigitem'); } catch { return false; } }));
      const d = v.document;
      const ed = d.getElementById('editor');
      assert(/Max Muster/.test(ed.textContent) && ed.querySelector('img[src^="data:image/png"]'), '应载入已保存签名');
      // 选中“Max Muster”并设为 18px
      const b = [...ed.querySelectorAll('b')].find(x => /Max Muster/.test(x.textContent));
      const r = d.createRange(); r.selectNodeContents(b);
      ed.focus(); v.getSelection().removeAllRanges(); v.getSelection().addRange(r);
      ed.dispatchEvent(new v.MouseEvent('mouseup'));
      const fs = d.getElementById('fontSize'); fs.value = '18'; fs.dispatchEvent(new v.Event('change'));
      assert(ed.querySelector('span[style*="font-size: 18px"]'), `字号未应用：${ed.innerHTML.slice(0, 300)}`);
      // 光标放在电话那一段，行间距 2.0
      const phone = [...ed.querySelectorAll('div')].find(x => /Mobile/.test(x.textContent) && !x.querySelector('div'));
      const r2 = d.createRange(); r2.selectNodeContents(phone); r2.collapse(true);
      ed.focus(); v.getSelection().removeAllRanges(); v.getSelection().addRange(r2); ed.dispatchEvent(new v.MouseEvent('mouseup'));
      const lh = d.getElementById('lineHeight'); lh.value = '2'; lh.dispatchEvent(new v.Event('change'));
      assert(phone.style.lineHeight === '2' || ed.style.lineHeight === '2', '行间距未应用');
      // 源码模式写入脚本 → 切回时被净化
      d.getElementById('toggleSource').click();
      const src = d.getElementById('source');
      src.value += '<script>alert(1)</script><div onclick="x()">Extra line</div>';
      src.dispatchEvent(new v.Event('input'));
      d.getElementById('toggleSource').click();
      assert(/Extra line/.test(ed.innerHTML) && !/script|onclick/.test(ed.innerHTML), '源码未净化');
      d.getElementById('name').value = '销售（已编辑）';
      d.getElementById('save').click();
      const saved = await waitFor(async () => { const l = await loadSignatures(); return l[0]?.name === '销售（已编辑）' && l[0]; });
      assert(/font-size: 18px/.test(saved.html) && /Extra line/.test(saved.html) && !/script/.test(saved.html), saved.html.slice(0, 300));
      sig = saved;
      return `已保存 ${saved.html.length} 字符`;
    } finally {
      const self = await messenger.tabs.getCurrent();
      await messenger.tabs.remove(tab.id);
      if (self) await messenger.tabs.update(self.id, { active: true });
    }
  });
  await check('签名：插入到撰写窗口光标处（带签名标记），写入正文时保留', async () => {
    const before = await readDraft(tabId);
    const r = await messenger.tabs.sendMessage(tabId, { type: 'tbai:insert', mode: 'cursor', plain: false, html: signatureBlock(sig), text: signatureText(sig.html) });
    assert(r?.ok, JSON.stringify(r));
    const after = await readDraft(tabId);
    assert(/tbai-signature/.test(after.body) && /Max Muster/.test(after.body) && /data:image\/png/.test(after.body), '签名未插入');
    assert(/line-height:\s*1\.5/.test(after.body), '签名整体行间距未带上');
    const w = await applyToDraft(tabId, { mode: 'replaceUserPart', body: 'Body text after signature insert.', expectedVersion: after.version });
    assert(w.ok);
    const final = await readDraft(tabId);
    assert(/Body text after signature insert/.test(final.body) && /Max Muster/.test(final.body), '写入正文时签名丢失');
    return `草稿长度 ${before.body.length} → ${final.body.length}`;
  });
}

async function syncTests() {
  const a = await TermStore.open(`tbai-selftest-syncA-${Date.now()}`);
  const b = await TermStore.open(`tbai-selftest-syncB-${Date.now()}`);
  try {
    await check('词典多设备同步：导出 → 另一设备导入，相同跳过、冲突按选择处理、可回滚', async () => {
      const mk = (id, zh, en, t) => normalizeEntry({ id, layer: 'user', status: 'approved', lock: { mode: 'exact' }, terms: { zh: [{ text: zh }], en: [{ text: en }] }, updatedAt: t }).entry;
      await a.applyUserChanges({ add: [mk('u1', '持针器', 'needle holder', '2026-10-01T00:00:00Z'), mk('u2', '吸引管', 'suction cannula', '2026-10-20T00:00:00Z'), mk('a3', '交货期', 'delivery time', '2026-10-21T00:00:00Z')] });
      await b.applyUserChanges({ add: [mk('u1', '持针器', 'needle holder', '2026-10-01T00:00:00Z'), mk('u2', '吸引管', 'suction tube', '2026-10-01T00:00:00Z')] });
      const file = JSON.stringify(buildSyncFile(await a.userEntries(), { device: 'A' }));
      const parsed = parseSyncFile(file);
      const an = analyzeSync(await b.userEntries(), parsed.entries);
      assert(an.identical.length === 1 && an.add.length === 1 && an.conflicts.length === 1 && an.conflicts[0].newer === 'incoming', JSON.stringify({ i: an.identical.length, a: an.add.length, c: an.conflicts.length }));
      const batch = await b.applyUserChanges(resolveSync(an, ['incoming']), { fileName: 'sync', kind: 'sync' });
      const after = await b.userEntries();
      assert(after.length === 3 && after.find(e => e.id === 'u2').terms.en[0].text === 'suction cannula', '同步结果不正确');
      await b.rollbackBatch(batch.id);
      const back = await b.userEntries();
      assert(back.length === 2 && back.find(e => e.id === 'u2').terms.en[0].text === 'suction tube', '回滚失败');
    });
  } finally {
    for (const s of [a, b]) { const n = s.db.name; s.close(); indexedDB.deleteDatabase(n); }
  }
}
