# @nestim/koishi-plugin-qqgm-chat-style

> **这是主插件 [`@nestim/koishi-plugin-qq-group-manager`](https://github.com/Miseat/koishi-plugin-qq-group-manager) 的附属插件。**
> 主插件负责 AI 回复与提示词；本插件只通过它的扩展点注入风格段、输出过滤与黑话池。
> 需要先安装并启用主插件。

Koishi 聊天风格插件。

**一个主风格决定它是什么人；追加风格按独立概率触发，首次使用时压成加味卡；黑话池只负责听懂群友。**

## 相关插件

| 插件 | 作用 |
| --- | --- |
| [`@nestim/koishi-plugin-qq-group-manager`](https://github.com/Miseat/koishi-plugin-qq-group-manager) | **主插件**：群管、消息管控、记忆、AI 回复、识图、定时提醒 |
| **[`@nestim/koishi-plugin-qqgm-chat-style`](https://github.com/Miseat/koishi-plugin-qqgm-chat-style)** | **本插件**：聊天风格 |
| [`@nestim/koishi-plugin-qqgm-meme`](https://github.com/Miseat/koishi-plugin-qqgm-meme) | 表情包：按情绪标签抽图补发 |
| [`@nestim/koishi-plugin-qqgm-private`](https://github.com/Miseat/koishi-plugin-qqgm-private) | 私聊：AI 自动回复 + 定时主动私发 |
| [`@nestim/koishi-plugin-qqgm-sqlite`](https://github.com/Miseat/koishi-plugin-qqgm-sqlite) | 统一数据库（记忆/黑名单/词库） |
| [`@nestim/koishi-plugin-qqgm-monitor`](https://github.com/Miseat/koishi-plugin-qqgm-monitor) | 监控与计费 |
| [`@nestim/koishi-plugin-qqgm-webui`](https://github.com/Miseat/koishi-plugin-qqgm-webui) | 图形化管理台 |

配套 skill（可直接放进 `data/chat-styles/`）：

- [northern-netizen-chat](https://github.com/Miseat/northern-netizen-chat) —— 中文北方网友，短句、带刺、归因降维
- [naruto-mobile-chat](https://github.com/Miseat/naruto-mobile-chat) —— 火影忍者手游圈口癖，适合当追加风格

## 特性

| 能力 | 说明 |
| --- | --- |
| **主风格** | 读取一个 `.skill`（`SKILL.md`），整段/风格卡并入 AI 系统提示词，决定基本人格与说话方式 |
| **追加风格** | 每条独立概率，互不影响；抽中多个可同时注入，绝对冲突时自动裁到一个 |
| **加味卡** | 追加风格首次使用时让模型压成 300 字左右的加味卡，存入 `.style-cards.json`，之后复用 |
| **黑话池** | 从主风格+追加风格抽口癖/梗，作为“只用于理解”的知识；没抽中的风格也能听懂 |
| **不喧宾夺主** | 每条加味卡都带约束：主风格的语气、句式、长度优先，冲突按主风格 |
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

配置页分六组。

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
| 概率 | `0.3` | 每轮独立触发；0 关闭，1 每次都叠；多条互不影响，可同时命中 |
| 字数上限 | `60` | 叠加时的输出上限 |
| 行数上限 | `3` | 叠加时的输出上限 |

旧配置仍能读：`amount` 会按 `0/25/50/75 → 0/0.25/0.5/0.75` 换算；`enabled=false` 等价于概率 0。新配置不再使用这两个字段。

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
| 调试日志 | `false` | 打印命中/冲突/黑话池与过滤细节 |

### 分群配置

按群覆盖主风格、追加风格、系统提示词和字数/行数上限；群号自动从主插件 `groupRules` 读取。没启用或没填的项回落到全局。

### 风格卡压缩

- 主风格压成风格卡（`compact` / `compactMaxChars`，默认 900 字）；
- 追加风格首次使用时压成加味卡（`compactExtras` / `compactExtraMaxChars`，默认 300 字），存入 `.style-cards.json`。

两者都只在首次或 skill 正文变更时调用一次模型，之后复用缓存。

### 黑话池

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| 启用黑话池 | `true` | 从主风格+追加风格抽词，不受触发概率影响 |
| 字数上限 | `500` | 注入提示词的上限 |
| 最大条数 | `40` | 池子最多保留多少条 |

## 它是怎么影响输出的

主插件的提示词里有一节【说话风格】，所有 `qqgmAiHooks` 的段落会按注册顺序拼进去。本插件注册一段：

1. **主风格段**（永远在）——完整 skill 或风格卡 + 边界声明；
2. **黑话池段**（永远在）——只用于理解的口癖/梗，明确“不要主动解释、不要每句都用”；
3. **追加风格段**（按概率）——每条抽中的风格注入一张压缩加味卡，带“主风格优先”约束。

多条追加风格同时命中时，按内容标签检测绝对冲突（礼貌 vs 嘴臭、抽象 vs 严肃），冲突时保留概率更高的一条，概率相同保留配置靠前的。

## 示例

```yaml
primaryStyle: northern-netizen-chat
extraStyles:
  - style: naruto-mobile-chat
    probability: 0.3
```

效果：始终是北方网友的口吻；每轮 30% 概率加一点火影手游圈的口癖，加味卡不会盖过主风格；火影口癖同时进黑话池，即使这轮没抽中也能听懂群友在说什么。

## 与主插件的接口

只依赖 `ctx.qqgmAiHooks`（接口版本 >= 1）：

- `registerPromptSection()` —— 返回风格段
- `registerOutputFilter()` —— 规范输出，返回 `null` 表示本条不发

不注册群管指令，不碰触发逻辑和上下文，不读写数据库。

## 开源

MIT。欢迎改、欢迎提 PR。

- GitHub: <https://github.com/Miseat/koishi-plugin-qqgm-chat-style>
- 主插件: <https://github.com/Miseat/koishi-plugin-qq-group-manager>
