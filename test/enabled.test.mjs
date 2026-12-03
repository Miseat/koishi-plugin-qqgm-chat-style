import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildStyleSet } = require('../lib/registry.js');

const BODY = [
  '# extra',
  '',
  '这是一段补足长度用的风格说明，确保能通过加载器的最小字节校验。',
  '',
  '## 口癖',
  '- 说“典”。',
  '- 说“急”。',
  '- 说“孝”。',
  '',
  '## 规则',
  '1. 先给结论。',
  '2. 不解释自己。',
  '3. 结尾不加句号。',
].join('\n');

function makeSkill(root, id) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    ['---', `name: ${id}`, 'metadata:', '  category: persona-chat', '---', '', BODY].join('\n'),
    'utf8',
  );
}

function tmpRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-'));
  makeSkill(root, 'main');
  makeSkill(root, 'extra');
  return root;
}

test('amount=0 会被跳过，并给出可见告警', () => {
  const root = tmpRoot();
  const set = buildStyleSet(root, {
    primaryStyle: 'main',
    extraStyles: [{ style: 'extra', amount: 0 }],
  });
  assert.equal(set.extras.length, 0, '关闭的项不应加入');
  assert.equal(set.disabled.length, 1, '应记录为已关闭');
  assert.ok(set.warnings.some((w) => /占比为 0%/.test(w)));
  fs.rmSync(root, { recursive: true, force: true });
});

test('amount 未填默认 50%', () => {
  const root = tmpRoot();
  const set = buildStyleSet(root, {
    primaryStyle: 'main',
    extraStyles: [{ style: 'extra' }],
  });
  assert.equal(set.extras.length, 1);
  assert.equal(set.extras[0].amount, 50);
  assert.equal(set.disabled.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('25/50/75 三档都能生成池子，且占比越高条目越多', () => {
  const root = tmpRoot();
  const at25 = buildStyleSet(root, {
    primaryStyle: 'main',
    extraStyles: [{ style: 'extra', amount: 25 }],
  });
  const at50 = buildStyleSet(root, {
    primaryStyle: 'main',
    extraStyles: [{ style: 'extra', amount: 50 }],
  });
  const at75 = buildStyleSet(root, {
    primaryStyle: 'main',
    extraStyles: [{ style: 'extra', amount: 75 }],
  });
  assert.ok(at25.extras[0].pool.units.length < at50.extras[0].pool.units.length);
  assert.ok(at50.extras[0].pool.units.length < at75.extras[0].pool.units.length);
  fs.rmSync(root, { recursive: true, force: true });
});

test('旧 probability=1 迁到 75%，不再每次注入整段', () => {
  const root = tmpRoot();
  const set = buildStyleSet(root, {
    primaryStyle: 'main',
    extraStyles: [{ style: 'extra', probability: 1 }],
  });
  assert.equal(set.extras[0].amount, 75);
  assert.ok(set.extras[0].pool.units.length < set.extras[0].units.length, '池子只保留一部分条目');
  fs.rmSync(root, { recursive: true, force: true });
});

test('多行追加风格按各自占比加载', () => {
  const root = tmpRoot();
  makeSkill(root, 'extra2');
  makeSkill(root, 'extra3');
  const set = buildStyleSet(root, {
    primaryStyle: 'main',
    extraStyles: [
      { style: 'extra', amount: 25 },
      { style: 'extra2', amount: 75 },
      { style: 'extra3', amount: 0 },
    ],
  });
  assert.equal(set.extras.length, 2);
  assert.deepEqual(set.extras.map((e) => e.id), ['extra', 'extra2']);
  assert.equal(set.disabled.length, 1);
  fs.rmSync(root, { recursive: true, force: true });
});
