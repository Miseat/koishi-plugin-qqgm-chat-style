/**
 * 黑话/梗池：把主风格和追加风格里的口癖、梗、术语抽成“只用于理解”的知识。
 *
 * 与追加风格不同，这一层不受触发概率影响：即使某个追加风格这一轮没抽中，
 * 它带的黑话仍然进池子，保证模型能听懂群友在说什么；但提示词明确要求
 * “只理解，不主动解释、不每句都用”，避免变成口癖复读机。
 *
 * 池子按 skill 正文哈希缓存在 `<skillDir>/.slang-pool.json`，重启复用。
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parseStyleUnits } = require('./style-parse');

const FILE = '.slang-pool.json';
/** 提取规则版本：改了过滤/提取逻辑就 +1，旧缓存自动重建 */
const SLANG_VERSION = 2;
const STOP = new Set([
  '这个', '那个', '什么', '就是', '不是', '可以', '没有', '一个', '这种', '那种',
  '我们', '你们', '他们', '自己', '时候', '东西', '事情', '问题', '感觉', '意思',
  '真的', '其实', '所以', '但是', '因为', '如果', '然后', '还是', '已经', '现在',
  '一句', '一段', '一条', '第一', '第二', '第三', '默认', '规则', '例子', '正例', '反例',
  '口癖', '口头禅', '零件', '台词', '铺垫', '话题', '游戏', '压力', '无语', '收尾',
  '首先', '其次', '综上所述', '值得注意的是', '总的来说', '解说', '锐评', '回嘴',
]);
const SINGLE_STOP = new Set(['的', '了', '是', '在', '和', '与', '就', '都', '也', '很', '我', '你', '他', '她', '它']);

function cleanTerm(value) {
  return String(value || '')
    .replace(/^[\s"'“”‘’「」『』]+|[\s"'“”‘’「」『』]+$/g, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/^[A-C]\s*/, '')
    .replace(/[。！？!?；;，,、：:]+$/g, '')
    .trim();
}

function validTerm(term) {
  if (!term || term.length > 16) return false;
  if (term.length === 1) return /[\u4e00-\u9fa5]/.test(term) && !SINGLE_STOP.has(term);
  if (term.length < 2) return false;
  if (STOP.has(term)) return false;
  if (/^[\d\s.]+$/.test(term)) return false;
  if (/[。！？!?；;，,、：:\n]/.test(term)) return false;
  if (/[的地得]$/.test(term)) return false;
  if (/^(?:口头禅|不需要|不用|几句|默认|随时|层|零件|规则)/.test(term)) return false;
  if (/骨架|独立成立|风格说明|这段|本文|原文|上面|下面/.test(term)) return false;
  if (!/[\u4e00-\u9fa5A-Za-z]/.test(term)) return false;
  return true;
}

function splitList(text) {
  return String(text || '')
    .split(/\s*[\/｜|、]\s*/)
    .map(cleanTerm)
    .filter(validTerm);
}

function cleanSpokenTerm(value) {
  return cleanTerm(String(value || '').replace(/^(?:说|用|来一句|一句)\s*/, ''))
    .replace(/[“”"「」『』]/g, '')
    .trim();
}

function sourceLabel(skill) {
  return `《${skill.name || skill.id}》`;
}

/** 从一条风格单元里提取黑话/梗。 */
function extractFromUnit(unit, skill, out) {
  const text = String(unit.text || '').trim();
  if (!text) return;
  const parts = text.split(/[；;|]/);
  const label = parts[0] || '';
  const isFlavor = unit.kind === '口癖';
  const isTableFlavor = /口癖|压力|看海|零件|单句/.test(label);
  if (!isFlavor && !isTableFlavor) return;

  // “术语：含义” / “术语 表示 含义”
  if (isFlavor) {
    const colon = /^([^：:；;]{2,12})[：:]\s*(.{2,40})$/.exec(text);
    if (colon) {
      const term = cleanTerm(colon[1]);
      if (validTerm(term)) out.push({ term, meaning: colon[2].trim(), source: skill.id });
    }
    const explain = /([^，。；：:\s]{2,16})\s*(?:表示|指的是|意思是|就是)\s*([^。；]{2,40})/.exec(text);
    if (explain) {
      const term = cleanSpokenTerm(explain[1]);
      if (validTerm(term)) out.push({ term, meaning: explain[2].trim(), source: skill.id });
    }
    for (const match of text.matchAll(/[“"「『]([^”"」』]{1,16})[”"」』]/g)) {
      const term = cleanSpokenTerm(match[1]);
      if (validTerm(term)) out.push({ term, meaning: sourceLabel(skill), source: skill.id });
    }
  }

  // 表格第二列是零件列表；普通口癖条目直接看第一段
  const listSource = isTableFlavor ? (parts[1] || '') : (parts[0] || '');
  const items = splitList(listSource);
  if (items.length >= (isTableFlavor ? 2 : 3)) {
    for (const term of items) {
      out.push({ term, meaning: sourceLabel(skill), source: skill.id });
    }
  }

  // 口癖条目本身就是一个短词/短句
  if (isFlavor && !isTableFlavor && !/[“"「『]|表示|意思是|指的是/.test(text)) {
    const term = cleanTerm(text);
    if (validTerm(term)) {
      out.push({ term, meaning: sourceLabel(skill), source: skill.id });
    }
  }
}

/** 从若干 skill 提取，去重并优先保留具体含义。 */
function buildSlangEntries(skills, { maxEntries = 40 } = {}) {
  const out = [];
  for (const skill of skills || []) {
    if (!skill || !skill.body) continue;
    const units = parseStyleUnits(skill.body);
    for (const unit of units) {
      const label = String(unit.text || '').split(/[；;|]/)[0];
      if (unit.kind !== '口癖' && !/口癖|压力|看海|零件|单句/.test(label)) continue;
      extractFromUnit(unit, skill, out);
    }
  }

  const map = new Map();
  for (const item of out) {
    const term = cleanTerm(item.term);
    if (!validTerm(term)) continue;
    const old = map.get(term);
    const generic = /^《.+》$/.test(item.meaning || '');
    if (!old || (generic && !/^《.+》$/.test(old.meaning || ''))) {
      map.set(term, { term, meaning: item.meaning || '', source: item.source });
    }
  }
  return [...map.values()].slice(0, Math.max(1, Number(maxEntries) || 40));
}

function matchSlangEntries(entries, texts, { limit = 6 } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return [];
  const joined = (Array.isArray(texts) ? texts : [texts])
    .map((t) => String(t || '').toLowerCase())
    .join('\n');
  if (!joined.trim()) return [];
  const lim = Math.max(1, Math.min(20, Number(limit) || 6));
  const matched = [];
  for (const item of list) {
    const term = String(item?.term || '').trim();
    if (!term) continue;
    const lower = term.toLowerCase();
    if (joined.includes(lower)) {
      matched.push(item);
      if (matched.length >= lim) break;
    }
  }
  return matched;
}

function renderSlang(entries, { maxChars = 500 } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return '';
  const lines = ['【群友黑话/梗】只用于理解群友在说什么，不要主动解释，也不要每句都用：'];
  let total = lines[0].length;
  for (const item of list) {
    const line = `- ${item.term}${item.meaning ? `（${item.meaning}）` : ''}`;
    if (total + line.length + 1 > maxChars) break;
    lines.push(line);
    total += line.length + 1;
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

class SlangPoolStore {
  constructor({ root, logger } = {}) {
    this.root = root;
    this.logger = logger;
    this.file = path.join(root || '.', FILE);
    this.entries = [];
    this.hash = '';
    this.load();
  }

  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (data && Array.isArray(data.entries)) {
        this.entries = data.entries;
        this.hash = String(data.hash || '');
      }
    } catch { /* 没有缓存就重建 */ }
  }

  write() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ hash: this.hash, entries: this.entries }, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (error) {
      this.logger?.warn?.(`[slang] 写入黑话池失败：${String(error)}`);
    }
  }

  refresh(skills, options = {}) {
    const maxEntries = Number(options.maxEntries) || 40;
    const hash = crypto.createHash('sha256')
      .update(`${SLANG_VERSION}|${maxEntries}|${(skills || []).map((skill) => `${skill.id}:${skill.body}`).join('\n')}`)
      .digest('hex')
      .slice(0, 16);
    if (hash === this.hash && this.entries.length) return this.entries;
    this.entries = buildSlangEntries(skills, { ...options, maxEntries });
    this.hash = hash;
    this.write();
    return this.entries;
  }

  section(options = {}) {
    return renderSlang(this.entries, options);
  }

  sectionForContext(texts, options = {}) {
    const mode = String(options.mode || 'context');
    if (mode === 'always') return this.section(options);
    const matched = matchSlangEntries(this.entries, texts, { limit: options.limit || 6 });
    if (!matched.length) return '';
    return renderSlang(matched, options);
  }
}

module.exports = {
  SlangPoolStore,
  buildSlangEntries,
  matchSlangEntries,
  renderSlang,
  extractFromUnit,
};
