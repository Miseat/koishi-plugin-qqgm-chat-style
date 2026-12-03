/**
 * lib/registry.js —— 多风格加载与“主 + 追加”组合。
 *
 * 设计要点：
 * - 主风格（primary）：整段/风格卡进提示词，决定基本人格与说话方式；
 * - 追加风格（extras）：按各自概率独立触发，注入压缩后的“加味卡”；
 * - 多个追加风格同时命中时，检测绝对冲突并裁到只剩一个；
 * - 概率按 (会话, 轮次) 记忆，保证同一轮提示词与输出过滤器看到同一个结果。
 */
const fs = require('node:fs');
const path = require('node:path');
const { loadSkillFromDir, listSkillDirs } = require('./loader');

/** 追加风格一旦被抽中，本轮的固定种子；同一轮内多次取板块结果一致。 */
class RollCache {
  constructor() {
    this.map = new Map();
  }
  key(ctx, id) {
    const group = ctx && ctx.groupId != null ? String(ctx.groupId) : 'direct';
    return `${group}::${id}`;
  }
  roll(ctx, id, probability) {
    const key = this.key(ctx, id);
    const now = Date.now();
    const hit = this.map.get(key);
    // 8 秒内视为同一轮：足够覆盖一次模型调用 + 一次发送
    if (hit && now - hit.at < 8000) return hit.value;
    const value = Math.random() < probability;
    this.map.set(key, { at: now, value });
    // 顺手清理过期条目，避免长跑内存增长
    if (this.map.size > 256) {
      for (const [k, v] of this.map) {
        if (now - v.at > 60000) this.map.delete(k);
      }
    }
    return value;
  }
}

function listAvailable(rootDir) {
  const dirs = listSkillDirs(rootDir);
  const out = [];
  for (const dir of dirs) {
    const result = loadSkillFromDir(dir);
    out.push({
      id: path.basename(dir),
      ok: !!result.ok,
      name: result.ok ? result.skill.name : path.basename(dir),
      reason: result.ok ? '' : result.reason,
      skill: result.ok ? result.skill : null,
    });
  }
  return out;
}

function pickByName(available, wanted) {
  const target = String(wanted || '').trim();
  if (!target) return null;
  return (
    available.find((item) => item.ok && (item.id === target || item.name === target)) || null
  );
}

/** 旧配置迁移：amount 0/25/50/75 → 概率 0/0.25/0.5/0.75；enabled=false → 0。 */
function resolveProbability(entry) {
  if (!entry || typeof entry !== 'object') return 0.3;
  const probability = Number(entry.probability);
  const amount = Number(entry.amount);
  const hasProbability = Number.isFinite(probability);
  const hasAmount = [0, 25, 50, 75].includes(amount);
  // 旧 1.1.x 只有 amount；Schema 会补一个默认 probability=0.3，这时以 amount 为准
  if (hasAmount && (!hasProbability || probability === 0.3)) {
    return amount <= 0 ? 0 : amount / 100;
  }
  if (entry.enabled === false) return 0;
  if (hasProbability) return Math.min(1, Math.max(0, probability));
  if (hasAmount) return amount <= 0 ? 0 : amount / 100;
  return 0.3;
}

/**
 * @param {object} rootDir 技能目录
 * @param {object} config 插件配置
 * @returns {{ primary, extras, warnings, available }}
 */
function buildStyleSet(rootDir, config = {}) {
  const available = listAvailable(rootDir);
  const warnings = [];

  for (const item of available) {
    if (!item.ok) warnings.push(`跳过 ${item.id}：${item.reason}`);
  }

  const primaryWanted = String(config.primaryStyle || '').trim();
  let primary = pickByName(available, primaryWanted);
  if (primaryWanted && !primary) {
    warnings.push(
      `主风格「${primaryWanted}」不可用；可用：${available.filter((i) => i.ok).map((i) => i.id).join(', ') || '（无）'}`,
    );
  }
  if (!primary) {
    primary = available.find((item) => item.ok) || null;
    if (primary && !primaryWanted) {
      warnings.push(`未指定主风格，默认使用 ${primary.id}`);
    }
  }

  const extras = [];
  const disabled = [];
  const seen = new Set(primary ? [primary.id] : []);
  const rawExtras = Array.isArray(config.extraStyles) ? config.extraStyles : [];
  rawExtras.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const wanted = String(entry.style || '').trim();
    if (!wanted) return;

    const probability = resolveProbability(entry);
    if (probability <= 0) {
      disabled.push({ index, style: wanted, probability });
      warnings.push(
        `追加风格 #${index + 1}「${wanted}」概率为 0，已关闭；想启用请把概率调到 1%~100%`,
      );
      return;
    }

    const found = pickByName(available, wanted);
    if (!found) {
      warnings.push(`追加风格 #${index + 1}「${wanted}」不可用，已跳过`);
      return;
    }
    if (seen.has(found.id)) {
      warnings.push(`追加风格「${found.id}」与已有风格重复，已跳过`);
      return;
    }
    seen.add(found.id);
    extras.push({
      index,
      id: found.id,
      name: found.skill.name,
      skill: found.skill,
      probability,
      minChars: Math.max(10, Number(entry.maxChars) || Number(config.maxChars) || 60),
      maxLines: Math.max(1, Number(entry.maxLines) || Number(config.maxLines) || 3),
    });
  });

  return { primary, extras, disabled, warnings, available };
}

/** 主风格段：与旧版行为一致，整段/风格卡进入提示词。 */
function primarySection(primary, config, options = {}) {
  const { buildStylePrompt } = require('./prompt');
  return buildStylePrompt(primary.skill, config, options);
}

/** 追加风格不得反客为主：统一加一段约束。 */
function extraGuard(name, probability) {
  const percent = `${Math.round(probability * 100)}%`;
  return [
    `下面这段是「${name}」的加味卡，只是给主风格加味道用。`,
    '- 主风格的语气、句式、长度始终优先；这段只能增色，不能改写人设、不能换话题、不能抢主线；',
    '- 与主风格冲突时，一律按主风格来；',
    `- 这一轮触发概率约为 ${percent}；一句带一个就够，不要整段照搬，也不要解释这些词。`,
  ].join('\n');
}

/** 追加风格段：约束 + 压缩后的加味卡（没有卡时回退整段 skill）。 */
function extraSection(extra, probability, compactText) {
  const body = String(compactText || extra.skill.body || '').trim();
  return [extraGuard(extra.name, probability), '', body].join('\n');
}

module.exports = {
  RollCache,
  listAvailable,
  pickByName,
  buildStyleSet,
  primarySection,
  extraSection,
  extraGuard,
  resolveProbability,
};
