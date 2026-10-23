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

test('设置迁移 v1 → v2：OpenAI 配置与密钥迁到 openai，实时翻译默认 OpenCode Go', () => {
  const { settings, keyMoves } = migrateSettings({ provider: 'openai_compatible', providers: { openai_compatible: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-x', maxTokens: 4000 } }, defaultTargetLang: 'de' });
  assert.equal(settings.profiles.openai.model, 'gpt-x');
  assert.equal(settings.liveProfile, 'opencodego');
  assert.equal(settings.regenProfile, 'openai');
  assert.equal(settings.defaultTargetLang, 'de');
  assert.deepEqual(keyMoves, [['openai_compatible', 'openai']]);
  assert.equal(settings.profiles.deepseek.baseUrl, 'https://api.deepseek.com');
  const again = migrateSettings(settings);
  assert.deepEqual(again.keyMoves, []);
  assert.equal(again.settings.profiles.openai.model, 'gpt-x');
});

test('OpenCode Go：按模型自动选接口、发送会话标识，不支持的模型给出提示', async () => {
  const { opencodeRoute, isFreeModel, mayTrainOn, parseModelList } = await import('../extension/src/ai/providers/opencode.js');
  const { resolveProfile, DEFAULT_PROFILES } = await import('../extension/src/settings/settings.js');
  assert.deepEqual(['deepseek-v4.1-flash', 'claude-haiku-5-5', 'qwen3.8-max', 'minimax-m3', 'glm-5.3', 'kimi-k3'].map(m => opencodeRoute(m).endpoint),
    ['chat', 'anthropic', 'anthropic', 'anthropic', 'chat', 'chat']);
  for (const m of ['gpt-6-luna', 'grok-4.7', 'muse-spark-1.3-contributor', 'gemini-4-argon-contributor']) assert.equal(opencodeRoute(m).supported, false, m);
  assert.equal(DEFAULT_PROFILES.opencode, undefined, 'Zen 配置应已移除');
  const chat = resolveProfile(DEFAULT_PROFILES.opencodego, { sessionId: 'abc' });
  assert.equal(chat.type, 'openai_compatible');
  assert.equal(chat.baseUrl, 'https://opencode.ai/inference/go/openai/v1');
  assert.equal(chat.extraHeaders['x-opencode-session'], 'abc');
  const haiku = resolveProfile({ ...DEFAULT_PROFILES.opencodego, model: 'claude-haiku-5-5' });
  assert.equal(haiku.type, 'anthropic');
  assert.equal(haiku.baseUrl, 'https://opencode.ai/inference/go/anthropic');
  assert.equal(haiku.fallbacks, false);
  assert.match(resolveProfile({ ...DEFAULT_PROFILES.opencodego, model: 'gpt-6-luna' }).error, /Responses/);
  assert.ok(isFreeModel('beam-free') && isFreeModel('step-5-preview') && !isFreeModel('glm-5.3'));
  assert.ok(mayTrainOn('gemini-4-argon-contributor') && !mayTrainOn('kimi-k3'));
  assert.deepEqual(parseModelList({ data: [{ id: 'b' }, { id: 'a' }] }), ['a', 'b']);
  assert.deepEqual(parseModelList(['x', 'x', 'y']), ['x', 'y']);
});

test('设置迁移：0.2.1 的 OpenCode Zen 配置被移除并清除其密钥；自定义服务保留', () => {
  const { settings, keyDeletes } = migrateSettings({
    version: 2, liveProfile: 'opencode', regenProfile: 'custom1',
    profiles: { openai: { model: 'm' }, opencode: { type: 'gateway', gateway: 'opencode', model: 'x' },
      custom1: { type: 'anthropic', custom: true, label: 'My API', baseUrl: 'https://x.example/api', model: 'y' } }
  });
  assert.equal(settings.profiles.opencode, undefined);
  assert.deepEqual(keyDeletes, ['opencode']);
  assert.equal(settings.liveProfile, 'opencodego');
  assert.equal(settings.regenProfile, 'custom1');
  assert.equal(settings.profiles.custom1.label, 'My API');
  assert.equal(settings.profiles.opencodego.gateway, 'opencode-go');
  assert.equal(settings.profiles.openai.model, 'm');
});

test('自定义服务：编号、参数名与 JSON 模式按设置发送，附加请求头', async () => {
  const { newCustomId, makeCustomProfile } = await import('../extension/src/settings/settings.js');
  const { openAiCompatibleProvider } = await import('../extension/src/ai/providers/openai-compatible.js');
  assert.equal(newCustomId({ custom1: {}, custom2: {} }), 'custom3');
  assert.equal(makeCustomProfile(3).label, '自定义服务 3');
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { status: 200 }); };
  try {
    const p = { system: 's', user: 'u' };
    await openAiCompatibleProvider.complete(p, { baseUrl: 'https://router.example/api/v1', model: 'a/b', apiKey: 'k', maxTokens: 500, tokenParam: 'max_completion_tokens', jsonMode: 'on', extraHeaders: { 'x-opencode-session': 's1' } });
    await openAiCompatibleProvider.complete(p, { baseUrl: 'https://api.deepseek.com', model: 'm', apiKey: 'k', jsonMode: 'off' });
    assert.equal(calls[0].url, 'https://router.example/api/v1/chat/completions');
    assert.equal(calls[0].body.max_completion_tokens, 500);
    assert.deepEqual(calls[0].body.response_format, { type: 'json_object' });
    assert.equal(calls[0].init.headers['x-opencode-session'], 's1');
    assert.equal(calls[1].body.response_format, undefined, 'jsonMode off 应覆盖默认');
    assert.equal(calls[1].body.max_tokens, 4000);
  } finally { globalThis.fetch = orig; }
});

test('Anthropic 适配器：经网关时附带 Bearer 认证，且不发送 effort/fallbacks', async () => {
  const { anthropicProvider } = await import('../extension/src/ai/providers/anthropic.js');
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"body":"ok"}' }], stop_reason: 'end_turn' }), { status: 200 }); };
  try {
    await anthropicProvider.complete({ system: 's', user: 'u' }, { baseUrl: 'https://opencode.ai/inference/go/anthropic', model: 'claude-sonnet-5-5', apiKey: 'k', fallbacks: false });
    await anthropicProvider.complete({ system: 's', user: 'u' }, { baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5', apiKey: 'k', effort: 'medium', fallbacks: true });
    assert.equal(calls[0].url, 'https://opencode.ai/inference/go/anthropic/v1/messages');
    assert.equal(calls[0].init.headers.authorization, 'Bearer k');
    assert.equal(calls[0].body.output_config, undefined);
    assert.equal(calls[0].body.fallbacks, undefined);
    assert.equal(calls[1].init.headers.authorization, undefined);
    assert.equal(calls[1].body.fallbacks, 'default');
  } finally { globalThis.fetch = orig; }
});

test('默认实时翻译改为 OpenCode Go：只迁移仍是旧默认值的设置，一次性', () => {
  const base = { version: 2, regenProfile: 'openai', profiles: {} };
  assert.equal(migrateSettings({ ...base, liveProfile: 'deepseek' }).settings.liveProfile, 'opencodego', '旧默认值应迁移');
  assert.equal(migrateSettings({ ...base, liveProfile: 'claude' }).settings.liveProfile, 'claude', '用户手动选择应保留');
  const migrated = migrateSettings({ ...base, liveProfile: 'deepseek' }).settings;
  assert.equal(migrated.defaultsVersion, 2);
  // 迁移后用户又手动改回 DeepSeek：不再被改动
  assert.equal(migrateSettings({ ...migrated, liveProfile: 'deepseek' }).settings.liveProfile, 'deepseek');
  assert.equal(migrateSettings(undefined).settings.liveProfile, 'opencodego', '新安装默认 OpenCode Go');
});

test('只改主题（正文无改动）也会翻译主题', async () => {
  const idx = makeIndex();
  const cache = new Map();
  const base = { mode: 'new', text: '样品', sourceLang: 'zh', targetLang: 'en', tone: 'formal' };
  await translateSegments(base, { index: idx, settings: mock, cache });
  const r = await translateSegments({ ...base, subject: '代理商协议' }, { index: idx, settings: mock, cache });
  assert.equal(r.translatedCount, 0);
  assert.equal(r.subject, '[MOCK] 代理商协议');
  const onlySubject = await translateSegments({ ...base, text: '', subject: '报价' }, { index: idx, settings: mock, cache: new Map() });
  assert.match(onlySubject.subject, /quotation/);
});
