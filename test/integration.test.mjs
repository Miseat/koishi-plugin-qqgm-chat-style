import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const plugin = require('../index.js');

// 只依赖 qqgmAiHooks 的公开契约，不跨仓库 require 主插件
function createFakeHooks() {
  const sections = new Set();
  const filters = new Set();
  return {
    version: 1,
    registerPromptSection(fn) {
      sections.add(fn);
      return () => sections.delete(fn);
    },
    registerOutputFilter(fn) {
      filters.add(fn);
      return () => filters.delete(fn);
    },
    async collectSections(ctx) {
      const out = [];
      for (const fn of sections) {
        const text = await fn(ctx);
        if (text && String(text).trim()) out.push(String(text).trim());
      }
      return out;
    },
    async applyFilters(text, ctx) {
      let current = String(text);
      for (const fn of filters) {
        const next = await fn(current, ctx);
        if (next == null) return null;
        current = String(next);
      }
      return current;
    },
    get sectionCount() {
      return sections.size;
    },
    get filterCount() {
      return filters.size;
    },
  };
}

const FIXTURES = path.resolve('test/fixtures');
const baseConfig = {
  skillDir: '.',
  primaryStyle: 'northern-netizen-chat',
  extraStyles: [],
  maxChars: 40,
  maxLines: 2,
  bannedPatterns: ['首先', '其次'],
  replacements: [{ from: '……', to: '...' }],
  stripMarkdown: true,
  stripTrailingPeriod: true,
  debug: false,
  slangPool: false,
};

function makeCtx(hooks) {
  const warnings = [];
  const infos = [];
  const handlers = {};
  let dispose = null;
  const logger = {
    info(message) {
      infos.push(String(message));
    },
    warn(message) {
      warnings.push(String(message));
    },
  };
  const commands = [];
  return {
    ctx: {
      baseDir: FIXTURES,
      logger: () => logger,
      on(event, handler) {
        if (event === 'dispose') dispose = handler;
        else handlers[event] = handler;
      },
      command(name, desc) {
        const cmd = {
          alias() {
            return cmd;
          },
          action(fn) {
            commands.push({ name, desc, fn });
            return cmd;
          },
        };
        return cmd;
      },
      get(key) {
        return key === 'qqgmAiHooks' ? hooks : undefined;
      },
    },
    warnings,
    infos,
    commands,
    fireReady() {
      if (handlers.ready) handlers.ready();
    },
    runDispose() {
      if (dispose) dispose();
    },
  };
}

test('主风格注册为提示词段与输出过滤器，dispose 后注销', async () => {
  const hooks = createFakeHooks();
  const { ctx, runDispose } = makeCtx(hooks);
  plugin.apply(ctx, baseConfig);

  const sections = await hooks.collectSections({ groupId: 'g1' });
  assert.equal(sections.length, 1);
  assert.match(sections[0], /northern-netizen-chat|归因降维|北方/);
  assert.match(sections[0], /群聊/);

  const out = await hooks.applyFilters('首先，这事儿真的真的太长了'.repeat(4), { groupId: 'g1' });
  assert.ok(out);
  assert.ok(out.length <= 40);
  assert.doesNotMatch(out, /首先/);

  runDispose();
  assert.equal(hooks.sectionCount, 0);
  assert.equal(hooks.filterCount, 0);
});

test('没有 qqgmAiHooks 时安全跳过：ready 后才给出提示', () => {
  const { ctx, warnings, fireReady } = makeCtx(undefined);
  assert.doesNotThrow(() => plugin.apply(ctx, baseConfig));
  assert.ok(
    !warnings.some((line) => /未找到 qqgmAiHooks/.test(line)),
    'apply 阶段不应立即判定缺少扩展点',
  );
  fireReady();
  assert.ok(warnings.some((line) => /qqgmAiHooks/.test(line)), 'ready 后应提示缺少扩展点');
});

test('主插件晚于本插件挂载时，ready 能补挂成功', async () => {
  let hooks;
  const warnings = [];
  const handlers = {};
  const logger = { info() {}, warn: (m) => warnings.push(String(m)) };
  const ctx = {
    baseDir: FIXTURES,
    logger: () => logger,
    on(event, handler) {
      handlers[event] = handler;
    },
    command() {
      return {
        alias() {
          return this;
        },
        action() {
          return this;
        },
      };
    },
    get(key) {
      return key === 'qqgmAiHooks' ? hooks : undefined;
    },
  };
  plugin.apply(ctx, baseConfig);
  assert.ok(
    !warnings.some((line) => /未找到 qqgmAiHooks/.test(line)),
    'apply 阶段不应立即判定缺少扩展点',
  );

  hooks = createFakeHooks();
  handlers.ready();

  const sections = await hooks.collectSections({ groupId: 'late' });
  assert.equal(sections.length, 1, 'ready 后应补挂成功');
  assert.ok(!warnings.some((line) => /未找到 qqgmAiHooks/.test(line)));
});

test('inject 为空，不声明 Koishi 服务依赖', () => {
  assert.deepEqual(plugin.inject, [], 'inject 应为空，避免 Koishi 等待不存在的服务');
});

test('主风格不存在时安全跳过并提示可用列表', () => {
  const { ctx, warnings } = makeCtx(createFakeHooks());
  assert.doesNotThrow(() => plugin.apply(ctx, { ...baseConfig, primaryStyle: 'not-exist' }));
  assert.ok(warnings.some((line) => /不可用/.test(line)));
});

test('追加风格概率 100% 时注入加味卡，而不是整段正文', async () => {
  const hooks = createFakeHooks();
  const { ctx } = makeCtx(hooks);
  plugin.apply(ctx, {
    ...baseConfig,
    extraStyles: [{ style: 'extra-style', probability: 1 }],
  });
  const sections = await hooks.collectSections({ groupId: 'g2' });
  assert.equal(sections.length, 1);
  assert.match(sections[0], /加味卡/);
  assert.match(sections[0], /主风格的语气、句式、长度始终优先/);
  assert.match(sections[0], /100%/);
});

test('追加风格概率 0 时不注入', async () => {
  const hooks = createFakeHooks();
  const { ctx } = makeCtx(hooks);
  plugin.apply(ctx, {
    ...baseConfig,
    extraStyles: [{ style: 'extra-style', probability: 0 }],
  });
  const sections = await hooks.collectSections({ groupId: 'g3' });
  assert.equal(sections.length, 1);
  assert.doesNotMatch(sections[0], /加味卡/);
});

test('旧 amount 配置仍能迁移并注入', async () => {
  const hooks = createFakeHooks();
  const { ctx } = makeCtx(hooks);
  const originalRandom = Math.random;
  Math.random = () => 0;
  try {
    plugin.apply(ctx, {
      ...baseConfig,
      extraStyles: [{ style: 'extra-style', amount: 75 }],
    });
    const sections = await hooks.collectSections({ groupId: 'g4' });
    assert.equal(sections.length, 1);
    assert.match(sections[0], /75%/);
    assert.match(sections[0], /加味卡/);
  } finally {
    Math.random = originalRandom;
  }
});

test('分群配置使用自己的追加概率', async () => {
  const hooks = createFakeHooks();
  const { ctx } = makeCtx(hooks);
  plugin.apply(ctx, {
    ...baseConfig,
    groups: [{ groupId: 'g1', extraStyles: [{ style: 'extra-style', probability: 1 }] }],
  });
  const grouped = await hooks.collectSections({ groupId: 'g1' });
  assert.match(grouped[0], /100%/);
  assert.match(grouped[0], /加味卡/);
  const other = await hooks.collectSections({ groupId: 'g2' });
  assert.doesNotMatch(other[0], /加味卡/);
});

test('黑话池默认按上下文命中注入（slangMode=context），并兼容 always 全量模式与严肃场景降级', async () => {
  const hooks = createFakeHooks();
  const { ctx } = makeCtx(hooks);
  plugin.apply(ctx, {
    ...baseConfig,
    slangPool: true,
    slangMode: 'context',
    extraStyles: [{ style: 'extra-style', probability: 1 }],
  });
  // 1. 无关闲聊：不注入黑话池
  const plain = await hooks.collectSections({ groupId: 'g5', current: { text: '今天天气不错' }, recent: [] });
  assert.doesNotMatch(plain[0], /群友黑话\/梗/);
  // 2. 上下文提到“典”：按需命中注入，且位于动态标记后
  const hit = await hooks.collectSections({ groupId: 'g5', current: { text: '这也太典了吧' }, recent: [] });
  assert.match(hit[0], /<!--qqgm:dynamic-->/);
  assert.match(hit[0], /群友黑话\/梗/);
  assert.match(hit[0], /典/);
  // 3. 群管指令场景：自动跳过黑话与随机追加风格
  const admin = await hooks.collectSections({ groupId: 'g5', intent: 'admin_command', current: { text: '把这条典撤回' }, recent: [] });
  assert.doesNotMatch(admin[0], /群友黑话\/梗/);
  assert.doesNotMatch(admin[0], /加味卡/);

  // 4. slangMode=always 兼容全量注入
  const hooks2 = createFakeHooks();
  const { ctx: ctx2 } = makeCtx(hooks2);
  plugin.apply(ctx2, {
    ...baseConfig,
    slangPool: true,
    slangMode: 'always',
    extraStyles: [{ style: 'extra-style', probability: 1 }],
  });
  const alwaysRes = await hooks2.collectSections({ groupId: 'g6' });
  assert.match(alwaysRes[0], /群友黑话\/梗/);
  assert.match(alwaysRes[0], /典/);
  fs.rmSync(path.join(FIXTURES, '.slang-pool.json'), { force: true });
});

test('注册 [bot] style 查询命令', () => {
  const hooks = createFakeHooks();
  const { ctx, commands } = makeCtx(hooks);
  plugin.apply(ctx, baseConfig);
  const cmd = commands.find((item) => item.name === 'qqgm-style');
  assert.ok(cmd, '应注册风格查询命令');
  const output = cmd.fn();
  assert.match(output, /可用风格/);
  assert.match(output, /northern-netizen-chat/);
});
