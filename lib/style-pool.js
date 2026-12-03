/**
 * 风格池：把一份风格 skill 拆成可计量的“风格消息”，按 25/50/75% 存入池子。
 *
 * 目标不是“再总结一遍风格”，而是减少每轮提示词体积：
 *   - 追加风格不再整段注入，只注入池子里的若干短条目；
 *   - 占比越低：条数越少、每条越短（先留句子核心，再按上限截断）；
 *   - 主风格仍整段保留，风格池只负责“加味”。
 *
 * 该模块是纯函数，方便单测。
 */

const KIND_ORDER = ['口癖', '句式', '规则', '语气', '其他'];

const KIND_RULES = [
  ['口癖', /口癖|口头禅|零件|口音|发音|用词|用语|梗|黑话|语气词/],
  ['句式', /句式|句型|开头|回复|模式|节奏|长度|标点|话术|解说|示例|正例|反例/],
  ['规则', /规则|铁律|原则|禁止|不要|底线|自检|注意|边界|刹车|禁忌|默认带|最重要|判定/],
  ['语气', /底色|性格|气质|语气|态度|情绪|人设/],
];

const LEVELS = [0, 25, 50, 75];
const MAX_CHARS = { 25: 20, 50: 32, 75: 48 };

function normalizeLevel(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 50;
  if (n <= 0) return 0;
  if (n >= 75) return 75;
  if (n >= 50) return 50;
  return 25;
}

function cleanText(text) {
  return String(text || '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^\s*(?:[-*+·]|\d+[.)、])\s*/, '')
    .replace(/^>\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function kindOfTitle(title) {
  const text = String(title || '');
  for (const [kind, pattern] of KIND_RULES) {
    if (pattern.test(text)) return kind;
  }
  return '其他';
}

function inferKind(text) {
  const value = String(text || '');
  if (/^[ABC]\s*(?:层|单句|压力|看海)/.test(value)) {
    return /压力|单句/.test(value) ? '口癖' : '句式';
  }
  if (/口癖|口头禅|零件|发音/.test(value)) return '口癖';
  if (/解说|句式|开头|结尾|语气/.test(value)) return '句式';
  if (/^(?:说|用|来一句)/.test(value)) return '口癖';
  if (/(?:不要|不许|别|必须|先|再|最多|至少|禁止|不能|默认带)/.test(value)) return '规则';
  return '其他';
}

function splitSentences(text) {
  const value = cleanText(text);
  if (!value) return [];
  const parts = value.split(/(?<=[。！？!?；;])/).map((item) => item.trim()).filter(Boolean);
  const out = [];
  for (const part of parts) {
    if (part.length <= 120) {
      out.push(part);
      continue;
    }
    // 超长句再按逗号切成不超过 60 字的片段
    let buffer = '';
    for (const clause of part.split(/(?<=[，,])/)) {
      if ((buffer + clause).length > 60 && buffer) {
        out.push(buffer);
        buffer = clause;
      } else {
        buffer += clause;
      }
    }
    if (buffer) out.push(buffer);
  }
  return out;
}

function truncateAt(text, max) {
  const value = String(text || '').trim();
  if (value.length <= max) return value;
  const slice = value.slice(0, max);
  let cut = -1;
  for (const ch of ['。', '！', '？', '；', '，', ',', '、']) {
    cut = Math.max(cut, slice.lastIndexOf(ch));
  }
  if (cut >= Math.floor(max * 0.5)) return slice.slice(0, cut).trim();
  return `${slice.trim()}…`;
}

/** 提炼句子核心：去例子、去括号、去解释性冒号，只留最短的可执行句。 */
function extractCore(text, max = 32) {
  let value = cleanText(text);
  if (!value) return '';

  // 先去掉括号里的补充，再按“例如/比如”剪掉举例
  value = value.replace(/[（(][^）)]*[）)]/g, '');
  value = value.split(/(?:，?\s*(?:例如|比如|譬如|比如说|如：))/)[0];
  // 去掉破折号后的解释
  value = value.split(/——|--/)[0].trim();

  // “标签：内容”保留短标签，长标签只留内容
  const colon = /^([^：:]{1,12})[：:]\s*(.+)$/.exec(value);
  if (colon) {
    const label = colon[1].trim();
    const body = colon[2].trim();
    value = label.length <= 6 ? `${label}：${body}` : body;
  }

  // 优先保留完整短句；第一句太短时用下一句补满
  const sentences = splitSentences(value);
  if (sentences.length) {
    let out = '';
    for (const sentence of sentences) {
      const remain = max - out.length;
      if (remain <= 0) break;
      if (sentence.length <= remain) {
        out += sentence;
        continue;
      }
      out += truncateAt(sentence, remain);
      break;
    }
    value = out || sentences[0];
  }

  value = value.replace(/[。；;]+$/, '').trim();
  return truncateAt(value, max);
}

/**
 * 解析 skill 正文为风格单元。
 * 支持：标题分节、有序/无序列表、表格行、段落（按句拆分）。
 */
function parseStyleUnits(body) {
  const lines = String(body || '').split(/\r?\n/);
  const units = [];
  let sectionKind = '';
  let paragraph = [];
  let listBuffer = null;
  let tableRows = [];

  const pushUnit = (text, kind, order) => {
    const cleaned = cleanText(text);
    if (!cleaned || cleaned.length < 2) return;
    // 过滤“元信息/标题党”碎片：它们进池子只会浪费上下文
    if (/^(?:以下是|下面是|这部分|本段|注：|备注：|这句话|这段话|这些是|这不是|如果|那就是|意思是|正例|反例|规则|判定方法|实测里|练的不是)/.test(cleaned)) return;
    if (/(?:的意思是|是什么意思)$/.test(cleaned)) return;
    if (/[：:]$/.test(cleaned)) return;
    const inferred = inferKind(cleaned);
    // 标题是“口癖”时，组内明显是规则/句式的条目不要硬归到口癖
    const finalKind = kind === '口癖' && (inferred === '规则' || inferred === '句式')
      ? inferred
      : (kind || inferred);
    units.push({
      kind: finalKind,
      text: cleaned,
      order: units.length,
    });
  };

  const flushParagraph = () => {
    const text = paragraph.join(' ').trim();
    paragraph = [];
    if (!text) return;
    for (const sentence of splitSentences(text)) pushUnit(sentence, sectionKind || inferKind(sentence));
  };

  const flushList = () => {
    if (!listBuffer) return;
    const text = listBuffer.join(' ').trim();
    listBuffer = null;
    pushUnit(text, sectionKind || inferKind(text));
  };

  const flushTable = () => {
    if (!tableRows.length) return;
    const rows = tableRows;
    tableRows = [];
    // 第一行是表头、第二行是 |---| 分隔线，都不进池子
    const sep = rows.findIndex((cells) => cells.length && cells.every((cell) => /^:?-{2,}:?$/.test(cell)));
    const data = sep >= 0 ? rows.slice(sep + 1) : rows;
    for (const cells of data) {
      const text = cells.filter(Boolean).join('；');
      if (!text) continue;
      const rowKind = kindOfTitle(cells[0] || '');
      pushUnit(text, rowKind !== '其他' ? rowKind : (sectionKind || inferKind(text)));
    }
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      flushList();
      flushParagraph();
      flushTable();
      continue;
    }

    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (heading) {
      flushList();
      flushParagraph();
      flushTable();
      sectionKind = kindOfTitle(heading[1]);
      continue;
    }

    if (/^\|/.test(line)) {
      flushList();
      flushParagraph();
      const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cleanText(cell));
      tableRows.push(cells);
      continue;
    }
    flushTable();

    const bullet = /^(?:[-*+·]|\d+[.)、])\s+(.+)$/.exec(line);
    if (bullet) {
      flushList();
      flushParagraph();
      listBuffer = [bullet[1]];
      continue;
    }

    // 列表项的续行（原始行带缩进）
    if (listBuffer && /^\s{2,}\S/.test(raw)) {
      listBuffer.push(line);
      continue;
    }

    flushList();
    paragraph.push(line);
  }
  flushList();
  flushParagraph();
  flushTable();

  const out = [];
  const seen = new Set();
  for (const unit of units) {
    const key = `${unit.kind}|${unit.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unit.order = out.length;
    out.push(unit);
  }
  return out;
}

/** 把条目按 kind 分组，按比例分配名额，再在组内等距取样。 */
function pickUnits(units, amount) {
  const level = normalizeLevel(amount);
  if (!level || !units.length) return [];
  const target = Math.max(1, Math.ceil(units.length * (level / 100)));
  const groups = new Map();
  for (const kind of KIND_ORDER) groups.set(kind, []);
  for (const unit of units) {
    if (!groups.has(unit.kind)) groups.set(unit.kind, []);
    groups.get(unit.kind).push(unit);
  }
  const kinds = [...groups.keys()].filter((kind) => groups.get(kind).length);

  const plans = kinds.map((kind) => {
    const list = groups.get(kind);
    const exact = (target * list.length) / units.length;
    return { kind, list, count: Math.floor(exact), frac: exact - Math.floor(exact) };
  });

  // 名额不足时优先分给小数部分大的类别
  let assigned = plans.reduce((sum, plan) => sum + plan.count, 0);
  while (assigned < target) {
    const candidate = plans
      .filter((plan) => plan.count < plan.list.length)
      .sort((a, b) => b.frac - a.frac || b.list.length - a.list.length)[0];
    if (!candidate) break;
    candidate.count += 1;
    candidate.frac = Math.max(0, candidate.frac - 1);
    assigned += 1;
  }
  // 名额超出时从名额 >1 的类别里扣
  while (assigned > target) {
    const candidate = plans
      .filter((plan) => plan.count > 1)
      .sort((a, b) => a.frac - b.frac || a.list.length - b.list.length)[0];
    if (!candidate) break;
    candidate.count -= 1;
    candidate.frac += 1;
    assigned -= 1;
  }
  // 目标名额 ≥ 类别数时，每类至少留一条
  if (target >= kinds.length) {
    for (const plan of plans) {
      if (!plan.count && plan.list.length) {
        plan.count = 1;
        const donor = plans.filter((item) => item.count > 1).sort((a, b) => b.count - a.count)[0];
        if (donor) donor.count -= 1;
      }
    }
  }

  const picked = [];
  for (const plan of plans) {
    if (!plan.count) continue;
    for (let i = 0; i < plan.count; i += 1) {
      const index = Math.floor((i * plan.list.length) / plan.count);
      picked.push(plan.list[index]);
    }
  }

  // 兜底：名额没填满就从剩余条目里补
  if (picked.length < target) {
    const used = new Set(picked.map((unit) => unit.text));
    for (const unit of units) {
      if (picked.length >= target) break;
      if (used.has(unit.text)) continue;
      picked.push(unit);
      used.add(unit.text);
    }
  }

  return picked
    .filter(Boolean)
    .sort((a, b) => a.order - b.order);
}

function buildStylePool(units, amount) {
  const level = normalizeLevel(amount);
  const maxChars = MAX_CHARS[level] || MAX_CHARS[50];
  const picked = pickUnits(units, level);
  const seen = new Set();
  const pool = [];
  for (const unit of picked) {
    const text = extractCore(unit.text, maxChars);
    if (!text || seen.has(text)) continue;
    if (/^(?:层|零件|什么时候用|规则|正例|反例|判定方法)$/.test(text)) continue;
    if (/(?:的意思是|是什么意思)$/.test(text)) continue;
    seen.add(text);
    pool.push({ kind: unit.kind, text, source: unit.text });
  }
  return { level, units: pool };
}

/** 把池子渲染成一段紧凑提示词。 */
function renderStylePool(pool, options = {}) {
  const units = Array.isArray(pool?.units) ? pool.units : [];
  if (!units.length) return '';
  const label = options.label || `${pool.level}%`;
  const lines = [
    `【风格池 · ${label}】只给主风格加味；主风格的语气、句式、长度优先，冲突按主风格。不要解释这些词。`,
  ];
  for (const kind of KIND_ORDER) {
    const items = units.filter((unit) => unit.kind === kind).map((unit) => unit.text);
    if (items.length) lines.push(`${kind}：${items.join('；')}`);
  }
  return lines.join('\n');
}

module.exports = {
  KIND_ORDER,
  LEVELS,
  normalizeLevel,
  parseStyleUnits,
  extractCore,
  buildStylePool,
  renderStylePool,
  pickUnits,
};
