import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  buildStyleSet, listAvailable, extraSection, resolveProbability,
} = require('../lib/registry.js');

const STYLE_BODY = [
  '# 测试风格',
  '',
  '## 口癖',
  '- 说“典”表示同意但懒得展开。',
  '- 说“急”表示对方破防了。',
  '- 说“孝”表示反讽。',
  '- 说“绷不住了”表示好笑。',
  '- 说“就这”表示不屑。',
  '- 说“行吧”表示懒得争。',
  '',
  '## 规则',
  '1. 先给结论，再解释；不要先铺垫三段。',
  '2. 一句最多一个梗，不要堆。',
  '3. 不主动攻击别人，除非对方先骂。',
  '4. 不解释自己为什么这么说。',
  '5. 不确定就说不确定，不要硬编。',
  '6. 结尾不加句号。',
].join('\n');

function makeSkill(root, id, { name = id, category = 'persona-chat', body = null } = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const text = body || [
    '---',
    `name: ${name}`,
    'description: test',
    'metadata:',
    `  category: ${category}`,
    '---',
    '',
    `# ${name}`,
    '',
    STYLE_BODY,
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'SKILL.md'), text, 'utf8');
  return dir;
}

test('buildStyleSet：主风格 + 追加风格按概率加载', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'));
  makeSkill(root, 'aaa-main');
  makeSkill(root, 'bbb-extra');
  const set = buildStyleSet(root, {
    primaryStyle: 'aaa-main',
    extraStyles: [{ style: 'bbb-extra', probability: 0.5 }],
  });
  assert.equal(set.primary.id, 'aaa-main');
  assert.equal(set.extras.length, 1);
  assert.equal(set.extras[0].id, 'bbb-extra');
  assert.equal(set.extras[0].probability, 0.5);
  fs.rmSync(root, { recursive: true, force: true });
});

test('buildStyleSet：追加风格缺省时回退第一个可用 skill', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'));
  makeSkill(root, 'only-one');
  const set = buildStyleSet(root, {});
  assert.equal(set.primary.id, 'only-one');
  assert.equal(set.extras.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('buildStyleSet：主风格与追加风格重复时跳过', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'));
  makeSkill(root, 'same');
  const set = buildStyleSet(root, {
    primaryStyle: 'same',
    extraStyles: [{ style: 'same', probability: 1 }],
  });
  assert.equal(set.primary.id, 'same');
  assert.equal(set.extras.length, 0);
  assert.ok(set.warnings.some((w) => w.includes('重复')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('buildStyleSet：旧 amount 0/25/50/75 自动换算成概率', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'));
  makeSkill(root, 'm');
  makeSkill(root, 'e');
  const set = buildStyleSet(root, {
    primaryStyle: 'm',
    extraStyles: [{ style: 'e', amount: 50 }],
  });
  assert.equal(set.extras[0].probability, 0.5);
  assert.equal(resolveProbability({ amount: 25 }), 0.25);
  assert.equal(resolveProbability({ amount: 75 }), 0.75);
  assert.equal(resolveProbability({ amount: 0 }), 0);
  assert.equal(resolveProbability({ amount: 75, probability: 0.3 }), 0.75, '旧 amount 优先于 Schema 默认概率');
  assert.equal(resolveProbability({ amount: 75, probability: 0.5 }), 0.5, '显式新概率优先');
  fs.rmSync(root, { recursive: true, force: true });
});

test('buildStyleSet：旧 enabled=false 等价于概率 0', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'));
  makeSkill(root, 'm2');
  makeSkill(root, 'e2');
  const set = buildStyleSet(root, {
    primaryStyle: 'm2',
    extraStyles: [{ style: 'e2', probability: 0.4, enabled: false }],
  });
  assert.equal(set.extras.length, 0);
  assert.equal(set.disabled.length, 1);
  assert.ok(set.warnings.some((w) => /概率为 0/.test(w)));
  fs.rmSync(root, { recursive: true, force: true });
});

test('buildStyleSet：概率越界会夹到 0..1', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'));
  makeSkill(root, 'm3');
  makeSkill(root, 'e3');
  const set = buildStyleSet(root, {
    primaryStyle: 'm3',
    extraStyles: [{ style: 'e3', probability: 5 }],
  });
  assert.equal(set.extras[0].probability, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test('extraSection：用加味卡，包含主风格优先约束', () => {
  const section = extraSection({
    id: 'e',
    name: '火影',
    skill: { body: '完整正文'.repeat(50) },
    probability: 0.5,
  }, 0.5, '短加味卡');
  assert.match(section, /主风格的语气、句式、长度始终优先/);
  assert.match(section, /50%/);
  assert.match(section, /短加味卡/);
  assert.doesNotMatch(section, /完整正文/);
});

test('listAvailable：坏 skill 会被标记不可用而不是抛出', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'));
  makeSkill(root, 'good');
  const badDir = path.join(root, 'bad');
  fs.mkdirSync(badDir, { recursive: true });
  fs.writeFileSync(
    path.join(badDir, 'SKILL.md'),
    ['---', 'name: bad', 'metadata:', '  category: coding', '---', 'print(1)'].join('\n'),
    'utf8',
  );
  const list = listAvailable(root);
  const bad = list.find((item) => item.id === 'bad');
  assert.equal(bad.ok, false);
  assert.ok(list.some((item) => item.id === 'good' && item.ok));
  fs.rmSync(root, { recursive: true, force: true });
});
