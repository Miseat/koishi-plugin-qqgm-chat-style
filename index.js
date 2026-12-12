/**
 * qqgm-chat-style：依附于 @nestim/koishi-plugin-qq-group-manager 的聊天风格插件。
 *
 * 做三件事：
 *   1. 读取一个主风格 .skill，整段/风格卡并入 AI 系统提示词（决定基本人格与说话方式）；
 *   2. 读取任意多个追加风格，按各自概率独立触发，首次使用时压成加味卡；
 *   3. 从主风格+追加风格抽取黑话/梗，作为“只用于理解”的知识；
 *   4. 发送前统一做文本规范：去 Markdown/CQ/URL、删禁词、限行数/字数。
 *
 * 追加风格不再整段注入，也不再用占比；概率独立、可同时命中，绝对冲突时裁到一个。
 */
const path = require('node:path');
const { Schema } = require('koishi');
const { createOutputFilter } = require('./lib/filter');
const {
  RollCache,
  buildStyleSet,
  listAvailable,
  primarySection,
  extraSection,
} = require('./lib/registry');
const { resolveStyleConflicts } = require('./lib/conflict');
const { SlangPoolStore } = require('./lib/slang-pool');
const { StyleCardStore } = require('./lib/compact');

const name = 'qqgm-chat-style';
/**
 * 不写 inject。
 *
 * 原因：主插件把 qqgmAiHooks 用 `ctx.root.set()` 挂到 root，它不是 Koishi 的 Service，
 * 而 inject 只解析 Service——写了 inject 反而会让 Koishi 一直等一个永远不会出现的服务，
 * 配置页因此显示“未安装/未就绪”。这里改为运行时探测：拿不到就安静退出并给出日志。
 */
const inject = [];

const DEFAULT_BANNED = [
  '首先',
  '其次',
  '综上所述',
  '值得注意的是',
  '总的来说',
  '希望这对你有帮助',
  '作为AI',
  '作为一个AI',
  '你细品',
  '懂得都懂',
];

/** 追加风格：每条独立概率；抽中后注入压缩后的加味卡。 */
const ExtraStyle = Schema.object({
  style: Schema.string().default('')
    .description('技能名，填 data/chat-styles 下的目录名，例如 naruto-mobile-chat。留空表示这条不生效。'),
  probability: Schema.percent().default(0.3)
    .description('每轮独立触发概率：0 关闭，1 每次都叠；多条互不影响，可同时命中。'),
  maxChars: Schema.natural().min(10).max(500).default(60)
    .description('叠加时的字数上限；留默认即可，通常沿用主风格。'),
  maxLines: Schema.natural().min(1).max(10).default(3)
    .description('叠加时的行数上限；留默认即可。'),
  // 旧配置兼容：隐藏字段，读取时换算成概率；新配置不要填。
  amount: Schema.number().hidden().deprecated()
    .description('旧字段：风格池占比 0/25/50/75。已改为 probability，旧值会自动换算。'),
  enabled: Schema.boolean().hidden().deprecated()
    .description('旧字段：是否启用。已改为 probability=0 关闭。'),
}).description('追加风格');

/**
 * 从 Koishi 配置文件里读取主插件的群号，供配置页下拉选择。
 * 这样分群配置不用再手填一遍群号；新增群后重载本插件即可刷新列表。
 */
function collectMainGroupIds() {
  try {
    const fs = require('node:fs');
    const yaml = require('js-yaml');
    const candidates = ['koishi.yml', 'koishi.yaml', 'koishi.json'];
    let doc = null;
    for (const file of candidates) {
      const full = path.join(process.cwd(), file);
      if (!fs.existsSync(full)) continue;
      const raw = fs.readFileSync(full, 'utf8');
      doc = file.endsWith('.json') ? JSON.parse(raw) : yaml.load(raw);
      break;
    }
    const ids = new Set();
    const visit = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 8) return;
      for (const [key, value] of Object.entries(node)) {
        if (typeof key === 'string' && key.includes('qq-group-manager') && value && typeof value === 'object') {
          for (const rule of value.groupRules || []) {
            const id = String(rule?.guildId || '').trim();
            if (id) ids.add(id);
          }
        }
        if (value && typeof value === 'object') visit(value, depth + 1);
      }
    };
    visit(doc, 0);
    return [...ids].sort();
  } catch {
    return [];
  }
}

const MAIN_GROUP_IDS = collectMainGroupIds();

/** 单群风格配置：不填/不启用的项自动回落到全局 */
const GroupStyle = Schema.object({
  groupId: (MAIN_GROUP_IDS.length
    ? Schema.union(MAIN_GROUP_IDS.map((id) => Schema.const(id).description(id)))
    : Schema.string()).required()
    .description('群号。列表自动读取主插件 groupRules；新增群后重载本插件即可出现。'),
  enabled: Schema.boolean().default(true)
    .description('启用该群的独立配置；关闭则完全使用全局配置。'),
  systemPrompt: Schema.string().role('textarea').default('')
    .description('覆盖主插件的默认系统提示词（aiSystemPrompt）；留空则沿用主插件。'),
  primaryStyle: Schema.string().default('')
    .description('该群主风格；留空沿用全局主风格。'),
  extraStyles: Schema.array(ExtraStyle).default([])
    .description('该群追加风格；留空沿用全局追加风格。'),
  maxChars: Schema.natural().min(10).max(500)
    .description('该群单条回复最大字符数；留空沿用全局。'),
  maxLines: Schema.natural().min(1).max(10)
    .description('该群单条回复最大行数；留空沿用全局。'),
}).description('单群风格');

const Config = Schema.intersect([
  Schema.object({
    enabled: Schema.boolean().default(true)
      .description('总开关；关闭后不注入风格提示词，也不做输出过滤。'),
  }).description('总开关'),
  Schema.object({
    primaryStyle: Schema.string().default('')
      .description('填技能目录名，例如 northern-netizen-chat。留空则用目录里第一个可用 skill。'),
    skillDir: Schema.string().default('data/chat-styles')
      .description('风格目录（相对 Koishi 数据目录），一般不用改。'),
  }).description('主风格'),
  Schema.object({
    extraStyles: Schema.array(ExtraStyle).role('table').default([])
      .description('可无限添加；每条独立概率，抽中后注入压缩加味卡，只加味道，不盖主风格。'),
  }).description('追加风格'),
  Schema.object({
    maxChars: Schema.natural().min(10).max(500).default(60)
      .description('单条回复最大字符数，超出按标点截断。'),
    maxLines: Schema.natural().min(1).max(10).default(3)
      .description('单条回复最大行数，多出的行会被丢弃。'),
    bannedPatterns: Schema.array(String).role('table').default(DEFAULT_BANNED)
      .description('命中即从输出中删除的词/短语。'),
    replacements: Schema.array(Schema.object({
      from: Schema.string().required(),
      to: Schema.string().default(''),
    })).role('table').default([{ from: '……', to: '...' }])
      .description('输出中的字面替换。'),
    glossary: Schema.array(Schema.object({
      term: Schema.string().required(),
      meaning: Schema.string().required(),
    })).role('table').default([])
      .description('群聊术语解释，避免缩写歧义。'),
    stripMarkdown: Schema.boolean().default(true)
      .description('去掉 Markdown 标记、链接、代码块。'),
    stripTrailingPeriod: Schema.boolean().default(true)
      .description('去掉回复末尾的句号。'),
    debug: Schema.boolean().default(false)
      .description('日志里打印风格组合、随机结果与过滤细节。'),
  }).description('输出规范'),
  Schema.object({
    groups: Schema.array(GroupStyle).role('table').default([])
      .description('按群覆盖：不启用或不填的项自动使用全局配置。群号从主插件 groupRules 自动读取，不用重复录入。'),
  }).description('分群配置'),
  Schema.object({
    compact: Schema.boolean().default(true)
      .description('把主风格 skill 压缩成一张更短的风格卡（保留人设/语气/口癖，丢掉示例与说明），显著降低每次调用的输入 token。'),
    compactMaxChars: Schema.natural().min(200).max(3000).default(380)
      .description('风格卡的字数上限（默认 380 极简骨架档）。越小越省 token，想保留更细腻口癖可调回 600–900。'),
    compactModel: Schema.string().default('')
      .description('生成风格卡用的模型；留空沿用主插件的 aiModel。只在首次生成或 skill 正文变更时调用一次。'),
    compactExtras: Schema.boolean().default(true)
      .description('追加风格首次使用时也压成加味卡（默认开）；压缩后存入追加风格池。'),
    compactExtraMaxChars: Schema.natural().min(100).max(800).default(300)
      .description('追加风格加味卡的字数上限（默认 300）。多风格同时命中时总长度仍受主插件字数上限约束。'),
  }).description('风格卡压缩'),
  Schema.object({
    slangPool: Schema.boolean().default(true)
      .description('从主风格和追加风格里抽取黑话/梗，作为“只用于理解”的知识；不受触发概率影响。'),
    slangMode: Schema.union([
      Schema.const('context').description('按需命中（推荐）：仅当最近消息里出现对应黑话时注入，平时 0 字'),
      Schema.const('always').description('每轮全量注入（旧版行为）'),
    ]).default('context').description('黑话池注入策略。'),
    slangMaxChars: Schema.natural().min(200).max(1200).default(500)
      .description('黑话池注入提示词的字数上限（默认 500）。'),
    slangMaxEntries: Schema.natural().min(5).max(100).default(40)
      .description('黑话池最多保留多少条。'),
  }).description('黑话池'),
]);

function resolveSkillRoot(ctx, config) {
  const base = ctx.baseDir || process.cwd();
  return path.resolve(base, String(config.skillDir || 'data/chat-styles'));
}

/**
 * 运行时挂载。
 *
 * 主插件的 qqgmAiHooks 不是 Koishi Service（它是 ctx.root.set 上去的普通对象），
 * 所以不能用 inject 声明依赖——那样 Koishi 会一直等一个永不到来的服务。
 * 这里改成：启动时探测一次，拿不到就在 ready 时再试一次。
 */
function apply(ctx, config) {
  const logger = ctx.logger('qqgm-chat-style');
  if (config.enabled === false) {
    logger.info('已在配置中关闭，跳过聊天风格注入');
    return;
  }
  const root = resolveSkillRoot(ctx, config);

  let set;
  try {
    set = buildStyleSet(root, config);
  } catch (error) {
    logger.warn(`读取风格目录失败：${String(error)}`);
    return;
  }
  for (const warning of set.warnings) logger.warn(warning);

  if (!set.primary) {
    logger.warn(`未找到主风格 skill（目录：${root}），插件不启用`);
    return;
  }

  // 风格卡：主风格压成短卡；追加风格首次使用时压成加味卡（存入风格卡池）
  const cards = new StyleCardStore({ ctx, root, logger, config });
  cards.ensure(set.primary.skill, set.primary.id);
  const ensureExtraCards = (styleSet) => {
    for (const extra of styleSet.extras) cards.ensureExtra(extra.skill, extra.id);
  };
  ensureExtraCards(set);

  const globalProfile = {
    set,
    maxChars: Number(config.maxChars) || 60,
    maxLines: Number(config.maxLines) || 3,
    systemPrompt: '',
  };
  const groupProfiles = new Map();
  for (const entry of Array.isArray(config.groups) ? config.groups : []) {
    const gid = String(entry?.groupId || '').trim();
    if (!gid || entry.enabled === false) continue;
    const merged = {
      ...config,
      primaryStyle: String(entry.primaryStyle || '').trim() || config.primaryStyle,
      extraStyles: Array.isArray(entry.extraStyles) && entry.extraStyles.length
        ? entry.extraStyles
        : config.extraStyles,
    };
    let groupSet;
    try {
      groupSet = buildStyleSet(root, merged);
    } catch (error) {
      logger.warn(`[群 ${gid}] 读取风格失败：${String(error)}`);
      continue;
    }
    for (const warning of groupSet.warnings) logger.warn(`[群 ${gid}] ${warning}`);
    if (!groupSet.primary) {
      logger.warn(`[群 ${gid}] 没有可用的主风格，继续使用全局配置`);
      continue;
    }
    groupProfiles.set(gid, {
      set: groupSet,
      maxChars: Number(entry.maxChars) > 0 ? Number(entry.maxChars) : globalProfile.maxChars,
      maxLines: Number(entry.maxLines) > 0 ? Number(entry.maxLines) : globalProfile.maxLines,
      systemPrompt: String(entry.systemPrompt || '').trim(),
    });
    cards.ensure(groupSet.primary.skill, groupSet.primary.id);
    ensureExtraCards(groupSet);
  }
  const profileFor = (groupId) => groupProfiles.get(String(groupId || '')) || globalProfile;

  // 黑话池：从主风格 + 所有追加风格抽词，不受触发概率影响
  const slangSkills = new Map();
  for (const profile of [globalProfile, ...groupProfiles.values()]) {
    slangSkills.set(profile.set.primary.id, profile.set.primary.skill);
    for (const extra of profile.set.extras) slangSkills.set(extra.id, extra.skill);
  }
  const slangPool = new SlangPoolStore({ root, logger });
  const slangEnabled = config.slangPool !== false;
  const slangEntries = slangEnabled
    ? slangPool.refresh([...slangSkills.values()], {
      maxEntries: Number(config.slangMaxEntries) || 40,
    })
    : [];
  const slangSection = slangEnabled
    ? slangPool.section({ maxChars: Number(config.slangMaxChars) || 500 })
    : '';

  // 只用 get() 读取：直接访问未注册属性会触发 Koishi 的 "not registered" 告警
  const findHooks = () => {
    const read = (target, key) => {
      try {
        return target && typeof target.get === 'function' ? target.get(key) : null;
      } catch {
        return null;
      }
    };
    const sdk = read(ctx.root, 'qqgmSdk');
    return read(ctx.root, 'qqgmAiHooks')
      || (sdk && sdk.hooks)
      || read(ctx, 'qqgmAiHooks')
      || (read(ctx.root, 'nestimQqGroupManager') || {}).aiHooks
      || (read(ctx, 'nestimQqGroupManager') || {}).aiHooks
      || null;
  };

  // [bot] style —— 列出可用风格，省得用户去翻文件目录
  ctx.command('qqgm-style', '列出可用的聊天风格')
    .alias('style')
    .action(() => {
      const available = listAvailable(root);
      if (!available.length) return `目录里没有可用风格：${root}`;
      const lines = ['可用风格：'];
      for (const item of available) {
        const mark = item.id === set.primary.id ? ' ← 当前主风格' : '';
        lines.push(item.ok ? `- ${item.id}（${item.name}）${mark}` : `- ${item.id}（不可用：${item.reason}）`);
      }
      if (set.extras.length) {
        lines.push('', '当前追加风格：');
        for (const extra of set.extras) {
          const card = cards.getExtra(extra.id);
          lines.push(`- ${extra.id} · ${Math.round(extra.probability * 100)}%（加味卡 ${card ? `${card.length} 字` : '生成中/回退整段'}）`);
        }
      } else {
        lines.push('', '当前追加风格：（无）');
      }
      const card = cards.get(set.primary.id);
      lines.push('', `风格卡：${config.compact === false
        ? '已关闭（每次发送完整 skill）'
        : (card ? `已启用（${card.length} 字）` : '生成中/生成失败，暂用完整 skill')}`);
      lines.push(`黑话池：${slangEntries.length} 条${slangSection ? `（注入约 ${slangSection.length} 字）` : ''}`);
      if (groupProfiles.size) {
        lines.push('', '分群配置：');
        for (const [gid, profile] of groupProfiles) {
          const extras = profile.set.extras.length
            ? profile.set.extras.map((item) => `${item.id}(${Math.round(item.probability * 100)}%)`).join('、')
            : '无';
          lines.push(
            `- ${gid}：主 ${profile.set.primary.id}｜追加 ${extras}`
            + `｜提示词 ${profile.systemPrompt ? '覆盖' : '跟随全局'}`,
          );
        }
      } else {
        lines.push('', '分群配置：（无，全部使用全局）');
      }
      if (set.disabled && set.disabled.length) {
        lines.push('', '已关闭的追加风格：');
        for (const item of set.disabled) {
          lines.push(`- ${item.style}（概率 0%，不会注入）`);
        }
      }
      return lines.join('\n');
    });

  const rolls = new RollCache();
  const offs = [];
  let mounted = false;
  let tried = false;

  function mount(hooks) {
    mounted = true;

    // 主风格：静态主风格固定在前（利于模型前缀缓存），黑话按需命中与随机追加风格放到动态段
    offs.push(hooks.registerPromptSection(async (hookCtx) => {
      const profile = profileFor(hookCtx?.groupId);
      const active = profile.set;
      const primaryCard = cards.get(active.primary.id);
      if (!primaryCard) cards.ensure(active.primary.skill, active.primary.id);
      const staticPart = primarySection(active.primary, config, {
        direct: !!hookCtx?.session?.isDirect,
        compactText: primaryCard,
      });

      const isSeriousOrAdmin = hookCtx?.intent === 'admin_command' || hookCtx?.tone === 'serious';
      const dynamicParts = [];

      if (slangEnabled && !isSeriousOrAdmin) {
        const mode = String(config.slangMode || 'context');
        const recentTexts = [
          hookCtx?.current?.text || '',
          ...((Array.isArray(hookCtx?.recent) ? hookCtx.recent.slice(-5) : []).map((r) => r?.text || '')),
        ].filter(Boolean);
        const matchedSlang = slangPool.sectionForContext(recentTexts, {
          mode,
          maxChars: Number(config.slangMaxChars) || 500,
          limit: 6,
        });
        if (matchedSlang) dynamicParts.push(matchedSlang);
      }

      if (!isSeriousOrAdmin) {
        const selected = [];
        for (const extra of active.extras) {
          if (extra.probability <= 0) continue;
          if (!rolls.roll(hookCtx, extra.id, extra.probability)) continue;
          selected.push(extra);
        }
        const { kept, dropped } = resolveStyleConflicts(selected);
        for (const item of dropped) {
          if (config.debug) logger.info(`[style] ${item.reason}`);
        }
        for (const extra of kept) {
          const extraCard = cards.getExtra(extra.id);
          if (!extraCard) cards.ensureExtra(extra.skill, extra.id);
          dynamicParts.push(extraSection(extra, extra.probability, extraCard));
        }
      }

      if (!dynamicParts.length) return staticPart;
      return `${staticPart}\n<!--qqgm:dynamic-->\n${dynamicParts.join('\n\n')}`;
    }));

    // 分群系统提示词：覆盖主插件的 aiSystemPrompt（需要主插件 >= 1.4.11）
    if (typeof hooks.registerPersonaOverride === 'function') {
      offs.push(hooks.registerPersonaOverride((hookCtx) => {
        const profile = profileFor(hookCtx?.groupId);
        return profile.systemPrompt || null;
      }));
    } else {
      logger.warn('主插件 aiHooks 不支持 registerPersonaOverride（需要 >= 1.4.11），分群系统提示词不会生效');
    }

    // 输出规范：字数上限取本轮真正命中的追加风格里最宽的值
    offs.push(hooks.registerOutputFilter((text, hookCtx) => {
      const profile = profileFor(hookCtx?.groupId);
      const active = profile.set;
      let maxChars = Math.max(10, Number(profile.maxChars) || Number(config.maxChars) || 60);
      let maxLines = Math.max(1, Number(profile.maxLines) || Number(config.maxLines) || 3);
      const rolled = [];
      for (const extra of active.extras) {
        if (extra.probability <= 0) continue;
        if (!rolls.roll(hookCtx, extra.id, extra.probability)) continue;
        rolled.push(extra);
      }
      for (const extra of resolveStyleConflicts(rolled).kept) {
        maxChars = Math.max(maxChars, extra.minChars);
        maxLines = Math.max(maxLines, extra.maxLines);
      }
      return createOutputFilter({ ...config, maxChars, maxLines }, logger)(text);
    }));

    const extraDesc = set.extras.length
      ? set.extras.map((item) => `${item.id}(${Math.round(item.probability * 100)}%)`).join('、')
      : '无';
    const card = cards.get(set.primary.id);
    const cardDesc = config.compact === false
      ? '关'
      : (card ? `${card.length} 字` : '生成中（暂用完整 skill）');
    logger.info(
      `主风格「${set.primary.name}」(${set.primary.id})：正文 ${set.primary.skill.body.length} 字`
      + ` | 风格卡：${cardDesc} | 追加风格：${extraDesc}`
      + ` | 黑话池：${slangEntries.length} 条${slangSection ? `（${slangSection.length} 字）` : ''}`
      + ` | 分群配置：${groupProfiles.size} 个`,
    );
    for (const [gid, profile] of groupProfiles) {
      logger.info(
        `[群 ${gid}] 主风格「${profile.set.primary.name}」(${profile.set.primary.id})`
        + ` | 提示词：${profile.systemPrompt ? '覆盖' : '跟随全局'}`,
      );
    }
    if (config.debug) {
      logger.info(
        `[debug] skillDir=${root} 可用=${set.available.filter((i) => i.ok).map((i) => i.id).join(',')}`,
      );
    }
  }

  function tryMount() {
    if (mounted) return true;
    const hooks = findHooks();
    if (!hooks || typeof hooks.registerPromptSection !== 'function') {
      return false;
    }
    if (Number(hooks.version) < 1) {
      logger.warn(`aiHooks 版本过低（${hooks.version}），风格插件不启用`);
      return false;
    }
    mount(hooks);
    return true;
  }

  if (!tryMount()) {
    // 主插件可能还没把扩展点挂上，等 ready 再试一次
    ctx.on('ready', () => {
      if (mounted) return;
      if (!tryMount()) {
        tried = true;
        logger.warn(
          '未找到 qqgmAiHooks 扩展点：请确认已启用并与本插件同时加载 @nestim/koishi-plugin-qq-group-manager（>= 1.2.5）',
        );
      }
    });
  }

  ctx.on('dispose', () => {
    for (const off of offs) {
      try {
        off();
      } catch { /* 忽略 */ }
    }
    offs.length = 0;
    mounted = false;
  });
}

module.exports = { name, inject, Config, apply, MAIN_GROUP_IDS };
