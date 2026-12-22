import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalog, fromTemplate, modelRequest } from '../extension/src/settings/catalog.js';
import { migrateSettings, removeProfile, DEFAULT_PROFILES } from '../extension/src/settings/settings.js';

test('平台模板可重复添加，互不共享配置和密钥', () => {
  assert.equal(new Set(catalog.map(t => t.id)).size, catalog.length);
  for (const t of catalog) {
    const p = fromTemplate(t);
    assert.ok(new URL(t.docs));
    assert.ok(new URL(p.baseUrl));
    assert.ok(!p.apiKey);
    p.model = 'changed';
    assert.notEqual(fromTemplate(t).model, p.model);
  }
  assert.equal(fromTemplate(catalog.find(t => t.id === 'openai')).tokenParam, 'max_completion_tokens');
});

test('删除内置模型后重启不恢复，清除授权并保留其他配置', () => {
  const { settings: s } = migrateSettings(null);
  s.cloudConsent = { 'openai@api.openai.com': true, 'custom1@example.org': true };
  s.profiles.custom1 = { ...DEFAULT_PROFILES.openai, model: 'mine' };
  removeProfile(s, 'openai');
  removeProfile(s, 'opencodego');
  const next = migrateSettings(s).settings;
  assert.equal(next.liveProfile, 'mock');
  assert.equal(next.regenProfile, 'mock');
  assert.equal(next.profiles.openai, undefined);
  assert.equal(next.profiles.opencodego, undefined);
  assert.equal(next.profiles.custom1.model, 'mine');
  assert.deepEqual(next.cloudConsent, { 'custom1@example.org': true });
});

test('两类模型列表使用各自的路径和认证头', () => {
  const a = modelRequest('https://example.org/', 'anthropic', 'test');
  assert.equal(a.url, 'https://example.org/v1/models');
  assert.equal(a.headers['x-api-key'], 'test');
  assert.equal(a.headers.authorization, undefined);
  const b = modelRequest('https://example.org/v1/', 'openai_compatible', 'test');
  assert.equal(b.url, 'https://example.org/v1/models');
  assert.equal(b.headers.authorization, 'Bearer test');
  assert.deepEqual(modelRequest('http://localhost:11434/v1').headers, {});
  assert.throws(() => modelRequest('https://example.org/?key=test'));
});
