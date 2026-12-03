/**
 * 风格 skill 解析：把正文拆成口癖/规则/句式等“风格消息”。
 *
 * 只负责结构化，不做抽样/量化。追加风格的概率由 registry 决定，
 * 黑话池也从这里拿口癖条目。
 */

const KIND_RULES = [
  ['口癖', /口癖|口头禅|零件|口音|发音|用词|用语|梗|黑话|语气词/],
  ['句式', /句式|句型|开头|回复|模式|节奏|长度|标点|话术|解说|示例|正例|反例/],
  ['规则', /规则|铁律|原则|禁止|不要|底线|自检|注意|边界|刹车|禁忌|默认带|最重要|判定/],
  ['语气', /底色|性格|气质|语气|态度|情绪|人设/],
];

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

  const pushUnit = (text, kind) => {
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

module.exports = { parseStyleUnits };
