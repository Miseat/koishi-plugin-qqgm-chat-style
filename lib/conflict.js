/**
 * 多个追加风格同时命中时的冲突裁剪。
 *
 * 只处理“绝对对立”的强标签（礼貌 vs 嘴臭、抽象 vs 严肃），
 * 不碰“短句 vs 长句”这种可以共存的偏好。冲突时保留概率更高的一条，
 * 概率相同保留配置顺序靠前的；主风格不参与裁剪（它永远优先）。
 */

const TRAITS = [
  ['polite', /礼貌|客气|客服|温和|得体|分寸|正式|书面/],
  ['aggressive', /嘴臭|骂人|脏话|喷人|怼人|攻击性|阴阳怪气|对线/],
  ['abstract', /抽象|玩梗|整活|乐子|抽象话/],
  ['serious', /严肃|正经|理性|逻辑|干货|一板一眼/],
];

const OPPOSITE = [
  ['polite', 'aggressive'],
  ['abstract', 'serious'],
];

function styleTraits(skill) {
  const text = String((skill && skill.body) || '');
  const counts = {};
  for (const [name, pattern] of TRAITS) {
    const matches = text.match(new RegExp(pattern.source, 'g'));
    counts[name] = matches ? matches.length : 0;
  }
  // 只认“反复出现”的强标签，避免正文里提一句“客服/骂人”就误判
  const out = new Set();
  for (const [name] of TRAITS) {
    if (counts[name] >= 2) out.add(name);
  }
  // 同一组对立标签里明显占优的留下，另一侧当噪声
  for (const [a, b] of OPPOSITE) {
    if (counts[a] >= counts[b] * 2 && counts[a] >= 2) out.delete(b);
    if (counts[b] >= counts[a] * 2 && counts[b] >= 2) out.delete(a);
  }
  return out;
}

function conflictPair(a, b) {
  const left = styleTraits(a.skill);
  const right = styleTraits(b.skill);
  for (const [x, y] of OPPOSITE) {
    if ((left.has(x) && right.has(y)) || (left.has(y) && right.has(x))) return `${x} vs ${y}`;
  }
  return '';
}

/**
 * @param {Array} selected 已按概率抽中的追加风格（按配置顺序）
 * @returns {{ kept: Array, dropped: Array<{extra, reason}> }}
 */
function resolveStyleConflicts(selected) {
  const kept = [];
  const dropped = [];
  for (const extra of selected || []) {
    const hit = kept.find((item) => conflictPair(item, extra));
    if (!hit) {
      kept.push(extra);
      continue;
    }
    // 概率高者留下；相同概率保留先配置的
    const keepNew = Number(extra.probability) > Number(hit.probability);
    const loser = keepNew ? hit : extra;
    const winner = keepNew ? extra : hit;
    dropped.push({
      extra: loser,
      reason: `${loser.id} 与 ${winner.id} 存在绝对冲突（${conflictPair(loser, winner)}），保留 ${winner.id}`,
    });
    if (keepNew) {
      const index = kept.indexOf(hit);
      kept[index] = extra;
    }
  }
  return { kept, dropped };
}

module.exports = { styleTraits, conflictPair, resolveStyleConflicts };
