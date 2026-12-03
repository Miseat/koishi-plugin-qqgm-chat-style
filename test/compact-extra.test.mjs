import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { StyleCardStore, buildExtraCompactPrompt } = require('../lib/compact.js');

function fakeCtx() {
  const runtime = {
    async chat({ system }) {
      assert.match(system, /加味卡/);
      return { ok: true, text: '短句、口癖、别抢主风格。'.repeat(10) };
    },
  };
  return { root: { get: (key) => (key === 'qqgmAiRuntime' ? runtime : null) } };
}

test('追加风格加味卡：首次生成并写入缓存', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'card-'));
  const skill = { id: 'extra', name: 'extra', body: '这是一段追加风格正文。'.repeat(30) };
  const store = new StyleCardStore({
    ctx: fakeCtx(),
    root: dir,
    logger: { info() {}, warn() {} },
    config: { compactExtras: true, compactExtraMaxChars: 120 },
  });
  store.ensureExtra(skill, 'extra');
  const pending = store.pending.get('extra:extra');
  assert.ok(pending, '应开始生成');
  await pending;
  const card = store.getExtra('extra');
  assert.ok(card && card.length <= 120);
  assert.equal(fs.existsSync(path.join(dir, '.style-cards.json')), true);

  const again = new StyleCardStore({
    ctx: fakeCtx(),
    root: dir,
    logger: { info() {}, warn() {} },
    config: { compactExtras: true, compactExtraMaxChars: 120 },
  });
  again.ensureExtra(skill, 'extra');
  assert.equal(again.getExtra('extra'), card, '重启后应命中缓存');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('加味卡提示词：明确不写人设', () => {
  const prompt = buildExtraCompactPrompt({ name: 'x', body: '正文' }, 200);
  assert.match(prompt.system, /加味卡/);
  assert.match(prompt.system, /不要写“你是谁”/);
});
