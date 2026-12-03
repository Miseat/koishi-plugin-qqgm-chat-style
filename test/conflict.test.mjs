import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { styleTraits, resolveStyleConflicts } = require('../lib/conflict.js');

function extra(id, probability, body) {
  return { id, probability, skill: { id, name: id, body } };
}

test('标签：识别礼貌/攻击、抽象/严肃', () => {
  assert.ok(styleTraits(extra('a', 1, '说话礼貌、客气，像客服一样温和').skill).has('polite'));
  assert.ok(styleTraits(extra('b', 1, '嘴臭、骂人、脏话、怼人').skill).has('aggressive'));
  assert.ok(styleTraits(extra('c', 1, '抽象、玩梗、整活').skill).has('abstract'));
  assert.ok(styleTraits(extra('d', 1, '严肃、认真、讲理、逻辑').skill).has('serious'));
});

test('绝对冲突：礼貌 vs 嘴臭只留概率高的一个', () => {
  const a = extra('polite', 0.3, '说话礼貌、客气，像客服一样温和');
  const b = extra('rude', 0.8, '嘴臭、骂人、脏话、怼人');
  const { kept, dropped } = resolveStyleConflicts([a, b]);
  assert.deepEqual(kept.map((item) => item.id), ['rude']);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0].reason, /冲突/);
});

test('概率相同保留先配置的', () => {
  const a = extra('polite', 0.5, '礼貌、客气');
  const b = extra('rude', 0.5, '嘴臭、骂人');
  const { kept } = resolveStyleConflicts([a, b]);
  assert.deepEqual(kept.map((item) => item.id), ['polite']);
});

test('不冲突的追加风格可以同时保留', () => {
  const a = extra('naruto', 0.5, '口癖、抽象、玩梗');
  const b = extra('northern', 0.5, '短句、骂人、讲理');
  const { kept, dropped } = resolveStyleConflicts([a, b]);
  assert.equal(kept.length, 2);
  assert.equal(dropped.length, 0);
});
