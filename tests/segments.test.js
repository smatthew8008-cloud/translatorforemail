import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeIndex, LOCKED_PRODUCT } from './helpers.js';
import { segmentize, translateSegments, validateAssembled } from '../extension/src/ai/segments.js';
import { checkFacts } from '../extension/src/validation/facts.js';
import { migrateSettings } from '../extension/src/settings/settings.js';
import { buildSegmentPrompt, parseSegmentOutput } from '../extension/src/ai/prompt.js';

const mock = { provider: 'mock', profileId: 'mock', delayMs: 0 };

test('分段：按行（自写）与按段（来信，保留段内硬换行）', () => {
  const lines = segmentize('尊敬的Kamal医生，\n\n感谢您的来信');
  assert.deepEqual(lines.map(s => [s.text, s.blank]), [['尊敬的Kamal医生，', false], ['', true], ['感谢您的来信', false]]);
  const paras = segmentize('Dear Sirs\n\nI am Aya from\nAndalusia group.\n\n\nRegards', 'paragraph');
  const texts = paras.filter(p => !p.blank).map(p => p.text);
  assert.deepEqual(texts, ['Dear Sirs', 'I am Aya from\nAndalusia group.', 'Regards']);
  assert.equal(paras.map(p => p.text).join(''), 'Dear Sirs\n\nI am Aya from\nAndalusia group.\n\n\nRegards');
});

test('实时翻译：只翻译改动的行；手改的译文不被覆盖；拼接保留空行', async () => {
  const idx = makeIndex([LOCKED_PRODUCT()]);
  const cache = new Map();
  const overrides = new Map();
  const req = { mode: 'new', text: '尊敬的客户：\n\n星河胸骨牵开器 XH-200 共 5 套', sourceLang: 'zh', targetLang: 'en', tone: 'formal' };
  const r1 = await translateSegments(req, { index: idx, settings: mock, cache, overrides });
  assert.equal(r1.translatedCount, 2);
  assert.equal(r1.target.split('\n').length, 3);
  assert.match(r1.target, /XH-Sternal Retractor Pro XH-200/);
  assert.ok(!r1.prompt.user.includes('星河胸骨牵开器'), '受保护名称不应发送原文');
  assert.equal(r1.blocking, false, JSON.stringify(r1.issues));

  const r2 = await translateSegments({ ...req, text: req.text + '\n交货期四周' }, { index: idx, settings: mock, cache, overrides });
  assert.equal(r2.translatedCount, 1, '只应翻译新增的一行');
  assert.deepEqual(r2.segments.filter(s => s.state === 'cached').length, 2);

  overrides.set(r2.segments[0].key, 'Dear Customer,');
  const r3 = await translateSegments({ ...req, text: req.text + '\n交货期四周' }, { index: idx, settings: mock, cache, overrides, force: true });
  assert.equal(r3.segments[0].target, 'Dear Customer,');
  assert.equal(r3.segments[0].state, 'edited');
  assert.equal(r3.translatedCount, 2, '强制重译跳过手改段（3 行中 1 行手改）');
});

test('用强模型重新生成后，实时翻译不覆盖这些译文', async () => {
  const idx = makeIndex();
  const cache = new Map();
  const req = { mode: 'new', text: '样品\n报价', sourceLang: 'zh', targetLang: 'en', tone: 'formal' };
  await translateSegments(req, { index: idx, settings: mock, cache });
  const regen = await translateSegments(req, { index: idx, settings: { ...mock, profileId: 'openai' }, cache, force: true });
  assert.ok(regen.segments.every(s => s.by === 'openai'));
  const live = await translateSegments({ ...req, text: req.text + '\n交货期' }, { index: idx, settings: mock, cache });
  assert.equal(live.translatedCount, 1);
  assert.deepEqual(live.segments.map(s => s.by), ['openai', 'openai', 'mock']);
});

test('来信对照：按段翻译为中文，术语映射', async () => {
  const r = await translateSegments({ mode: 'incoming', text: 'Dear Sirs\n\nPlease send the quotation for 10 needle holders.', sourceLang: 'en', targetLang: 'zh', tone: 'formal' },
    { index: makeIndex(), settings: mock, cache: new Map() });
  assert.equal(r.segments.filter(s => s.state !== 'blank').length, 2);
  assert.match(r.target, /持针器/);
  assert.match(r.prompt.user, /received English email into Simplified Chinese/);
});

test('分段输出解析：缺段提示、单段兜底', () => {
  const p = parseSegmentOutput('{"segments":[{"id":"s1","text":"A"}],"notes":["x"]}', ['s1', 's2']);
  assert.equal(p.texts.get('s1'), 'A');
  assert.deepEqual(p.missing, ['s2']);
  assert.equal(parseSegmentOutput('{"text":"only"}', ['s1']).texts.get('s1'), 'only');
  const prompt = buildSegmentPrompt({ mode: 'reply', sourceLang: 'zh', targetLang: 'de', tone: 'formal', document: 'x', segments: [{ id: 's1', text: 'x' }], context: 'Hi' });
  assert.match(prompt.system, /json/);
  assert.match(prompt.system, /"segments": \[\{"id": "s1"/);
  assert.match(prompt.user, /<incoming_email>/);
});

test('数字单词：2 个 → two 不报缺失；“one of” 不算新增', () => {
  assert.equal(checkFacts('预计获得2个产品家族的CE认证', 'CE certification for the first two product families', { sourceLang: 'zh', targetLang: 'en' }).length, 0);
  assert.equal(checkFacts('我们是领先企业之一', 'We are one of the leading companies', { sourceLang: 'zh', targetLang: 'en' }).length, 0);
  assert.equal(checkFacts('两个样品', '2 samples', { sourceLang: 'zh', targetLang: 'en' }).length, 0);
  assert.equal(checkFacts('2 Muster', 'zwei Muster', { sourceLang: 'de', targetLang: 'de' }).length, 0);
  assert.equal(checkFacts('we may ship', 'we may ship', { sourceLang: 'en', targetLang: 'en' }).length, 0);
  assert.ok(checkFacts('共 5 套', 'six sets', { sourceLang: 'zh', targetLang: 'en' }).some(i => i.type === 'number_missing'));
});

test('手改译文后整篇重新校验', () => {
  const idx = makeIndex([LOCKED_PRODUCT()]);
  return translateSegments({ mode: 'new', text: '星河胸骨牵开器', sourceLang: 'zh', targetLang: 'en', tone: 'formal' }, { index: idx, settings: mock, cache: new Map() })
    .then(r => {
      const issues = validateAssembled(r.analysis, { mode: 'new', text: '星河胸骨牵开器', sourceLang: 'zh', targetLang: 'en' }, 'Sternal retractor');
      assert.ok(issues.some(i => i.severity === 'error'));
    });
});

test('设置迁移 v1 → v2：OpenAI 配置与密钥迁到 openai，实时翻译默认 DeepSeek', () => {
  const { settings, keyMoves } = migrateSettings({ provider: 'openai_compatible', providers: { openai_compatible: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-x', maxTokens: 4000 } }, defaultTargetLang: 'de' });
  assert.equal(settings.profiles.openai.model, 'gpt-x');
  assert.equal(settings.liveProfile, 'deepseek');
  assert.equal(settings.regenProfile, 'openai');
  assert.equal(settings.defaultTargetLang, 'de');
  assert.deepEqual(keyMoves, [['openai_compatible', 'openai']]);
  assert.equal(settings.profiles.deepseek.baseUrl, 'https://api.deepseek.com');
  const again = migrateSettings(settings);
  assert.deepEqual(again.keyMoves, []);
  assert.equal(again.settings.profiles.openai.model, 'gpt-x');
});
