/**
 * lib/registry.js —— 多风格加载与“主 + 追加”组合。
 *
 * 设计要点：
 * - 主风格（primary）：整段进提示词，决定基本人格与说话方式；
 * - 追加风格（extras）：只作“加味层”，拆成风格池短条目，不得压过主风格；
 * - 占比 25/50/75 决定池子里的条数与每条长度，0 = 关闭；不再用每轮随机数。
 */
const fs = require('node:fs');
const path = require('node:path');
const { loadSkillFromDir, listSkillDirs } = require('./loader');
const {
  parseStyleUnits,
  buildStylePool,
  renderStylePool,
  normalizeLevel,
} = require('./style-pool');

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

/** 旧配置迁移：probability 0~1 → amount 0/25/50/75；enabled=false → 0。 */
function resolveAmount(entry) {
  if (!entry || typeof entry !== 'object') return 50;
  const raw = Number(entry.amount);
  if ([0, 25, 50, 75].includes(raw)) return raw;
  if (entry.enabled === false) return 0;
  const probability = Number(entry.probability);
  if (Number.isFinite(probability)) {
    if (probability <= 0) return 0;
    if (probability < 0.4) return 25;
    if (probability < 0.75) return 50;
    return 75;
  }
  if (Number.isFinite(raw)) return normalizeLevel(raw);
  return 50;
}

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

    const amount = resolveAmount(entry);
    if (amount === 0) {
      disabled.push({ index, style: wanted, amount });
      warnings.push(
        `追加风格 #${index + 1}「${wanted}」占比为 0%，已关闭；想启用请把占比调到 25/50/75`,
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

    const units = parseStyleUnits(found.skill.body);
    const pool = buildStylePool(units, amount);
    extras.push({
      index,
      id: found.id,
      name: found.skill.name,
      skill: found.skill,
      amount,
      units,
      pool,
      minChars: Math.max(10, Number(entry.maxChars) || Number(config.maxChars) || 60),
      maxLines: Math.max(1, Number(entry.maxLines) || Number(config.maxLines) || 3),
    });
  });

  return { primary, extras, disabled, warnings, available };
}

/** 主风格段：与旧版行为一致，整段进入提示词。 */
function primarySection(primary, config, options = {}) {
  const { buildStylePrompt } = require('./prompt');
  return buildStylePrompt(primary.skill, config, options);
}

/** 把所有追加风格的池子合并成一段，只注入选中的短条目。 */
function stylePoolSection(extras, options = {}) {
  const active = (extras || []).filter((extra) => extra.amount > 0 && extra.pool?.units?.length);
  if (!active.length) return '';

  const seen = new Set();
  const units = [];
  for (const extra of active) {
    for (const unit of extra.pool.units) {
      const key = `${unit.kind}|${unit.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      units.push(unit);
    }
  }

  // 安全上限：多风格叠加时也不让风格池吃掉太多上下文
  const limit = Math.max(200, Number(options.maxChars) || 1600);
  let total = units.reduce((sum, unit) => sum + unit.text.length + 3, 0);
  while (total > limit && units.length > 4) {
    const removed = units.pop();
    total -= removed.text.length + 3;
  }

  const levels = [...new Set(active.map((extra) => `${extra.amount}%`))];
  return renderStylePool({ level: '', units }, {
    label: levels.length === 1 ? levels[0] : levels.join('/'),
  });
}

module.exports = {
  listAvailable,
  pickByName,
  buildStyleSet,
  primarySection,
  stylePoolSection,
  resolveAmount,
};
