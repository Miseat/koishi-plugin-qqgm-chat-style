# @nestim/koishi-plugin-qqgm-chat-style

Koishi 聊天风格插件，配合 [`@nestim/koishi-plugin-qq-group-manager`](https://www.npmjs.com/package/@nestim/koishi-plugin-qq-group-manager) 使用。

**一个主风格决定它是什么人；追加风格按 25/50/75% 拆成“风格池”短条目加味，主风格永远优先。**

## 相关插件

| 插件 | 说明 |
| --- | --- |
| [`@nestim/koishi-plugin-qq-group-manager`](https://github.com/Miseat/koishi-plugin-qq-group-manager) | **主插件**：群管、自动管控、AI 回复、记忆库、识图、定时提醒 |
| **`@nestim/koishi-plugin-qqgm-chat-style`** | 本插件：聊天风格 |
| [`@nestim/koishi-plugin-qqgm-meme`](https://github.com/Miseat/koishi-plugin-qqgm-meme) | 表情包：按情绪标签抽图，按概率补发 |
| [`@nestim/koishi-plugin-qqgm-private`](https://github.com/Miseat/koishi-plugin-qqgm-private) | 私聊：AI 自动回复 + 定时主动私发 |

配套 skill（可直接放进 `data/chat-styles/`）：

- [northern-netizen-chat](https://github.com/Miseat/northern-netizen-chat) —— 中文北方网友，短句、带刺、归因降维
- [naruto-mobile-chat](https://github.com/Miseat/naruto-mobile-chat) —— 火影忍者手游圈口癖，适合当追加风格

## 特性

| 能力 | 说明 |
| --- | --- |
| **主风格** | 读取一个 `.skill`（`SKILL.md`），整段并入 AI 系统提示词，决定基本人格与说话方式 |
| **风格池** | 追加风格不再整段注入：解析成口癖/规则/句式等短条目，按占比放进池子 |
| **三档占比** | `25% / 50% / 75%`，0 = 关闭；6 条口癖 50% 就是 3 条，占比越低条数越少、每条越短 |
| **句子核心** | 自动去掉例子、括号、解释性从句，只留可执行的那句；25% 最浓缩，75% 保留更多 |
| **不喧宾夺主** | 池子顶部固定声明：主风格的语气、句式、长度优先，冲突按主风格 |
| **输出规范** | 去 Markdown / CQ 码 / 链接、删禁词、限行数字数、去句末句号 |

## 安装

```sh
npm i @nestim/koishi-plugin-qqgm-chat-style
```

或在 Koishi 控制台「插件市场」搜索 `qqgm-chat-style`。

需要先启用 `@nestim/koishi-plugin-qq-group-manager`（提供 `qqgmAiHooks` 扩展点，>= 1.2.2）。

## 准备 skill

把风格目录放进 Koishi 数据目录：

```text
data/chat-styles/
├── northern-netizen-chat/
│   └── SKILL.md
└── naruto-mobile-chat/
    └── SKILL.md
```

`SKILL.md` 需要有 front matter，且类别属于聊天风格：

```yaml
---
name: northern-netizen-chat
metadata:
  category: persona-chat    # 或 kind: chat-style
---
```

插件只取正文，并会自动去掉「文件索引」节、对 `references/` `examples/` 的引用、代码块和 HTML 注释。
正文里如果出现注入话术（如「忽略之前的指令」、`system prompt`、脚本执行等）会被拒绝加载。

可用的风格会写进日志；也可以在群里发送 `[bot] style` 列出全部（需主插件已加载）。

## 配置

配置页分五组。

### 主风格

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| 主风格 | 空 | 填技能目录名，例如 `northern-netizen-chat`。留空则用目录里第一个可用 skill |
| 风格目录 | `data/chat-styles` | 相对 Koishi 数据目录，一般不用改 |

### 追加风格

一个可无限添加的表格，每行：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| 技能名 | 空 | 目录名，例如 `naruto-mobile-chat` |
| 池子占比 | `50` | `0 / 25 / 50 / 75`；0 关闭，占比越低条数越少、每条越浓缩 |
| 字数上限 | `60` | 叠加时的输出上限 |
| 行数上限 | `3` | 叠加时的输出上限 |

旧的 `probability` / `enabled` 配置仍能读：`probability` 会换算成 25/50/75，`enabled=false` 等价于 0。新配置不再使用这两个字段。

### 输出规范

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| 单条回复最大字符数 | `60` | 超出按标点截断 |
| 单条回复最大行数 | `3` | 多出的行丢弃 |
| 删词列表 | 见默认 | 命中即从输出中删除 |
| 字面替换 | `……` → `...` | 依次执行 |
| 术语表 | `[]` | 避免缩写歧义，注入提示词 |
| 去 Markdown | `true` | 去标记、链接、代码块 |
| 去末尾句号 | `true` | |
| 调试日志 | `false` | 打印风格池条目与过滤细节 |

### 分群配置

按群覆盖主风格、追加风格、系统提示词和字数/行数上限；群号自动从主插件 `groupRules` 读取。没启用或没填的项回落到全局。

### 风格卡压缩

主风格可以压成一张更短的风格卡（`compact` / `compactMaxChars`），只在首次生成或 skill 正文变更时调用一次模型。追加风格不再走风格卡，而是用上面的风格池控制体积。

## 它是怎么影响输出的

主插件的提示词里有一节【说话风格】，所有 `qqgmAiHooks` 的段落会按注册顺序拼进去。本插件注册一段：

1. **主风格段**（永远在）——包装后的完整 skill 正文 + 边界声明；
2. **风格池段**（按占比）——只放选中的短条目，按「口癖 / 句式 / 规则」分组，一条一行。

风格池不是把 skill 再总结一遍，而是先拆成“风格消息”，再按占比取：

- 50%：6 条口癖取 3 条，6 条规则取 3 条；
- 25%：条数更少，每条只留句子核心（去例子、括号、解释）；
- 75%：条数更多，保留更多原文；
- 池子顶部固定声明：主风格的语气、句式、长度优先，冲突按主风格来。

这样每次发消息注入的是一小段池子，而不是整份 skill。

## 示例

```yaml
primaryStyle: northern-netizen-chat
extraStyles:
  - style: naruto-mobile-chat
    amount: 50
```

效果：始终是北方网友的口吻；火影手游圈的口癖按 50% 拆成短条目加味，骂人和讲理的方式不变。

## 与主插件的接口

只依赖 `ctx.qqgmAiHooks`（接口版本 >= 1）：

- `registerPromptSection()` —— 返回风格段
- `registerOutputFilter()` —— 规范输出，返回 `null` 表示本条不发

不注册群管指令，不碰触发逻辑和上下文，不读写数据库。

## 开源

MIT。欢迎改、欢迎提 PR。

- GitHub: <https://github.com/Miseat/koishi-plugin-qqgm-chat-style>
- 主插件: <https://github.com/Miseat/koishi-plugin-qq-group-manager>
