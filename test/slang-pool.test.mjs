import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  buildSlangEntries, renderSlang, SlangPoolStore,
} = require('../lib/slang-pool.js');

const SKILL = {
  id: 'naruto',
  name: '火影手游',
  body: [
    '# 火影手游口癖',
    '',
    '## 三层零件',
    '',
    '| 层 | 零件 | 什么时候用 |',
    '|---|---|---|',
    '| **A 单句口癖** | 阿玛忒拉斯 / 汗流浃背了吧老弟 | 默认层，随时带 |',
    '| **B 看海式解说** | 必死无疑 / 算得太妙 | 解说、锐评、回嘴 |',
    '| **C 压力字** | 刚 / 蛋 / 珠 / 雷 | 压力外化、收尾 |',
    '',
    '## 这是什么',
    '',
    '这不是“几句台词”，而是一套口音。',
  ].join('\n'),
};

test('黑话池：从三层零件表提取，表头和元信息不进池子', () => {
  const entries = buildSlangEntries([SKILL], { maxEntries: 40 });
  const terms = entries.map((item) => item.term);
  assert.ok(terms.includes('阿玛忒拉斯'));
  assert.ok(terms.includes('汗流浃背了吧老弟'));
  assert.ok(terms.includes('必死无疑'));
  assert.ok(terms.includes('刚'));
  assert.equal(terms.includes('层'), false);
  assert.equal(terms.includes('零件'), false);
  assert.equal(terms.includes('几句台词'), false);
});

test('黑话池：渲染为“只理解”的紧凑段落', () => {
  const entries = buildSlangEntries([SKILL], { maxEntries: 40 });
  const text = renderSlang(entries, { maxChars: 500 });
  assert.match(text, /群友黑话\/梗/);
  assert.match(text, /只用于理解/);
  assert.match(text, /阿玛忒拉斯/);
  assert.ok(text.length <= 500);
});

test('黑话池：按 skill 正文哈希持久化，重启可复用', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slang-'));
  const store = new SlangPoolStore({ root: dir });
  const entries = store.refresh([SKILL], { maxEntries: 40 });
  assert.ok(entries.length > 0);
  const file = path.join(dir, '.slang-pool.json');
  assert.equal(fs.existsSync(file), true);

  const again = new SlangPoolStore({ root: dir });
  const loaded = again.refresh([SKILL], { maxEntries: 40 });
  assert.deepEqual(loaded.map((item) => item.term), entries.map((item) => item.term));
  fs.rmSync(dir, { recursive: true, force: true });
});
