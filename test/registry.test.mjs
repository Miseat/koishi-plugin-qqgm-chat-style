import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildStyleSet, listAvailable, stylePoolSection, resolveAmount } = require('../lib/registry.js');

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

test('buildStyleSet：主风格 + 追加风格按 amount 生成池子', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'));
  makeSkill(root, 'aaa-main');
  makeSkill(root, 'bbb-extra');
  const set = buildStyleSet(root, {
    primaryStyle: 'aaa-main',
    extraStyles: [{ style: 'bbb-extra', amount: 50 }],
  });
  assert.equal(set.primary.id, 'aaa-main');
  assert.equal(set.extras.length, 1);
  assert.equal(set.extras[0].id, 'bbb-extra');
  assert.equal(set.extras[0].amount, 50);
  assert.equal(set.extras[0].units.length, 12);
  assert.equal(set.extras[0].pool.units.length, 6);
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
    extraStyles: [{ style: 'same', amount: 75 }],
  });
  assert.equal(set.primary.id, 'same');
  assert.equal(set.extras.length, 0);
  assert.ok(set.warnings.some((w) => w.includes('重复')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('buildStyleSet：旧 probability 自动换算成 amount', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'));
  makeSkill(root, 'm');
  makeSkill(root, 'e');
  const set = buildStyleSet(root, {
    primaryStyle: 'm',
    extraStyles: [{ style: 'e', probability: 0.5 }],
  });
  assert.equal(set.extras[0].amount, 50);
  assert.equal(resolveAmount({ probability: 1 }), 75);
  assert.equal(resolveAmount({ probability: 0.1 }), 25);
  assert.equal(resolveAmount({ probability: 0 }), 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('buildStyleSet：旧 enabled=false 等价于 amount=0', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'));
  makeSkill(root, 'm2');
  makeSkill(root, 'e2');
  const set = buildStyleSet(root, {
    primaryStyle: 'm2',
    extraStyles: [{ style: 'e2', probability: 0.4, enabled: false }],
  });
  assert.equal(set.extras.length, 0);
  assert.equal(set.disabled.length, 1);
  assert.ok(set.warnings.some((w) => /占比为 0%/.test(w)));
  fs.rmSync(root, { recursive: true, force: true });
});

test('buildStyleSet：amount 越界会归一化', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'));
  makeSkill(root, 'm3');
  makeSkill(root, 'e3');
  const set = buildStyleSet(root, {
    primaryStyle: 'm3',
    extraStyles: [{ style: 'e3', amount: 30 }],
  });
  assert.equal(set.extras[0].amount, 25);
  fs.rmSync(root, { recursive: true, force: true });
});

test('stylePoolSection：只注入池子条目，并保留主风格优先约束', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'));
  makeSkill(root, 'm4');
  makeSkill(root, 'e4');
  const set = buildStyleSet(root, {
    primaryStyle: 'm4',
    extraStyles: [{ style: 'e4', amount: 50 }],
  });
  const section = stylePoolSection(set.extras);
  assert.match(section, /风格池 · 50%/);
  assert.match(section, /主风格的语气、句式、长度优先/);
  assert.match(section, /口癖：/);
  assert.match(section, /规则：/);
  assert.ok(section.length < STYLE_BODY.length, '池子应显著短于原文');
  assert.doesNotMatch(section, /这是一段测试用的聊天风格正文/);
  fs.rmSync(root, { recursive: true, force: true });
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
