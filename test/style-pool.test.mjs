import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  parseStyleUnits,
  extractCore,
  buildStylePool,
  renderStylePool,
  normalizeLevel,
} = require('../lib/style-pool.js');

const BODY = [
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
  '',
  '## 句式',
  '1. 短句为主，一条不超过 20 字。',
  '2. 第一句先给反应，再讲道理。',
  '3. 长段用逗号连，不拆成诗。',
  '4. 少用排比，最多一次。',
  '5. 可以用半截话收尾。',
  '6. 问句只用一个问号。',
].join('\n');

test('解析：按标题分节，列表项拆成口癖/规则/句式', () => {
  const units = parseStyleUnits(BODY);
  const counts = {};
  for (const unit of units) counts[unit.kind] = (counts[unit.kind] || 0) + 1;
  assert.equal(units.length, 18);
  assert.equal(counts['口癖'], 6);
  assert.equal(counts['规则'], 6);
  assert.equal(counts['句式'], 6);
});

test('占比：50% 各取 3 条，25% 更少，75% 更多', () => {
  const units = parseStyleUnits(BODY);
  const at50 = buildStylePool(units, 50);
  const at25 = buildStylePool(units, 25);
  const at75 = buildStylePool(units, 75);
  assert.equal(at50.units.filter((u) => u.kind === '口癖').length >= 3, true);
  assert.equal(at50.units.length, 9);
  assert.equal(at25.units.length, 5);
  assert.equal(at75.units.length, 14);
  assert.ok(at25.units.length < at50.units.length);
  assert.ok(at50.units.length < at75.units.length);
});

test('占比 0 不产出池子', () => {
  const units = parseStyleUnits(BODY);
  assert.deepEqual(buildStylePool(units, 0).units, []);
  assert.equal(renderStylePool(buildStylePool(units, 0)), '');
});

test('越低越浓缩：25% 的条目比 75% 短', () => {
  const units = parseStyleUnits(BODY);
  const at25 = buildStylePool(units, 25).units.reduce((sum, unit) => sum + unit.text.length, 0);
  const at75 = buildStylePool(units, 75).units.reduce((sum, unit) => sum + unit.text.length, 0);
  assert.ok(at25 < at75);
});

test('核心提炼：去例子、去括号，保留可执行短句', () => {
  const core = extractCore('先给结论，再解释；不要先铺垫三段（例如先讲背景）。');
  assert.ok(core.length < 30);
  assert.ok(!core.includes('例如'));
  assert.ok(!core.includes('（'));
  assert.ok(core.includes('先给结论'));
});

test('渲染：紧凑分组，包含占比与约束，不整段搬运', () => {
  const units = parseStyleUnits(BODY);
  const pool = buildStylePool(units, 50);
  const text = renderStylePool(pool);
  assert.match(text, /风格池 · 50%/);
  assert.match(text, /主风格/);
  assert.match(text, /口癖：/);
  assert.match(text, /规则：/);
  assert.ok(text.length < BODY.length, '池子应显著短于原文');
});

test('占比越界会归一化到 0/25/50/75', () => {
  assert.equal(normalizeLevel(0), 0);
  assert.equal(normalizeLevel(10), 25);
  assert.equal(normalizeLevel(40), 25);
  assert.equal(normalizeLevel(60), 50);
  assert.equal(normalizeLevel(99), 75);
});

test('三层零件表：表头不进池子，A/B/C 各自归类', () => {
  const body = [
    '# 火影手游口癖',
    '',
    '## 三层零件',
    '',
    '| 层 | 零件 | 什么时候用 |',
    '|---|---|---|',
    '| **A 单句口癖** | 阿玛忒拉斯 / 汗流浃背了吧老弟 | 默认层，随时带 |',
    '| **B 看海式解说** | 必死无疑 / XX咬住 | 解说、锐评、回嘴 |',
    '| **C 压力字** | 刚 / 蛋 / 珠 / 雷 | 压力外化、收尾 |',
    '',
    '**规则**',
    '- 每段至少带一个（A 层最省事）',
    '- 抓 1-2 个零件就够，别整段照搬原句',
    '',
    '## 最重要的一条：默认带',
    '',
    '口头禅的意思是——说话的时候自动带出来。',
    '不是不合适，是还没习惯。',
  ].join('\n');
  const units = parseStyleUnits(body);
  assert.ok(units.some((unit) => unit.kind === '口癖' && unit.text.includes('A 单句口癖')));
  assert.ok(units.some((unit) => unit.kind === '句式' && unit.text.includes('B 看海式解说')));
  assert.ok(!units.some((unit) => /^层；零件；什么时候用/.test(unit.text)), '表头应被跳过');
  assert.ok(!units.some((unit) => unit.text.endsWith('的意思是')), '元信息碎片应被过滤');

  const pool = buildStylePool(units, 50);
  assert.ok(pool.units.some((unit) => unit.kind === '口癖'));
  assert.ok(pool.units.some((unit) => unit.kind === '句式'));
});
