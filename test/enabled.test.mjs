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

test('概率 0 会被跳过，并给出可见告警', () => {
  const root = tmpRoot();
  const set = buildStyleSet(root, {
    primaryStyle: 'main',
    extraStyles: [{ style: 'extra', probability: 0 }],
  });
  assert.equal(set.extras.length, 0, '关闭的项不应加入');
  assert.equal(set.disabled.length, 1, '应记录为已关闭');
  assert.ok(set.warnings.some((w) => /概率为 0/.test(w)));
  fs.rmSync(root, { recursive: true, force: true });
});

test('概率未填默认 30%', () => {
  const root = tmpRoot();
  const set = buildStyleSet(root, {
    primaryStyle: 'main',
    extraStyles: [{ style: 'extra' }],
  });
  assert.equal(set.extras.length, 1);
  assert.equal(set.extras[0].probability, 0.3);
  assert.equal(set.disabled.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('多条追加风格各自独立概率，可同时加载', () => {
  const root = tmpRoot();
  makeSkill(root, 'extra2');
  const set = buildStyleSet(root, {
    primaryStyle: 'main',
    extraStyles: [
      { style: 'extra', probability: 0.25 },
      { style: 'extra2', probability: 0.75 },
    ],
  });
  assert.equal(set.extras.length, 2);
  assert.deepEqual(set.extras.map((e) => e.probability), [0.25, 0.75]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('旧 amount 配置迁到概率，不再按条数切碎', () => {
  const root = tmpRoot();
  const set = buildStyleSet(root, {
    primaryStyle: 'main',
    extraStyles: [{ style: 'extra', amount: 75 }],
  });
  assert.equal(set.extras[0].probability, 0.75);
  fs.rmSync(root, { recursive: true, force: true });
});
