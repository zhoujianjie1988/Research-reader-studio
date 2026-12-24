---
name: research-ingest
description: "单篇或混合资料的 6 步深度研读与草稿/入库工作流。支持自动推荐领域模板、并行子 Agent 中英文检索与反方核实、lint 校验，并调用 research_reader MCP（或 research-cli.mjs）安全落盘。"
---

# Skill：单篇与混合资料深度研读入库（research-ingest）

## 触发场景

用户提交论文 PDF/arXiv、工程博客 URL、商业观点/帖子、截图或混合资料包，要求生成结构化深度解读草稿或直接入库到 Obsidian 研读库。

## 依赖工具与 CLI 后备

- MCP（`research_reader`）：`research_get_active_context`、`research_render_chat_visual`、`research_append_user_note`、`research_get_config`、`research_list_sources`、`research_fetch_url`、`research_search_openalex`、`research_search_arxiv`、`research_search_github`、`research_browse_vault`、`research_search_vault`、`research_read_vault_file`、`research_manage_dirs`、`research_list_articles`、`research_list_templates`、`research_get_template`、`research_lint_markdown`、`research_create_draft`、`research_ingest_article`
- CLI 后备（MCP 不可用时使用；先 `--help` 核对具体参数）：
  `research-reader`（或 `node <repoRoot>/bin/research-cli.mjs`）

## 硬约束（不可跳过）

1. **三层提示词加载**：开始写作前必读 `kit/core/base-pipeline.md`、`kit/core/personal-style.md` 与本次选定的领域模板（`research_get_template`）。
2. **图片上下文隔离**：遇到大图、多张截图、PPT 页或长 PDF 关键图表时，**委托子 Agent 识读并只回传纯文本结构化摘录**（数值、单位、坐标轴、图注与页码），避免把大量图像塞入主会话。
3. **隐私脱敏**：对外部检索或委派子 Agent 前，剥离内部代号、姓名、账号、未公开指标、私有路径用户名与任何凭据。
4. **严禁公开分享**：绝不调用或输出 `artifacts share` 公开外链分享命令。
5. **默认单信源只留 1 份**：重新解读同一信源时 `research_create_draft` 会原地更新既有草稿（不再多生重复草稿）；若返回 `ALREADY_INGESTED`，先向用户说明已有正式入库文档并建议局部修订。**仅当用户明确要求「保留两份」或指定版本号（如 `v1.1`、`v1.2`）时**，才传入 `keepBoth: true` 或 `versionSuffix`；入库时会自动清理同信源残留草稿。

## 执行步骤

### 1. 合并准备与模板蓝图选定（避免重复调用）
- **一次性并行调用** `research_get_config`、`research_list_sources`、`research_list_templates`、`research_list_articles` 与 `research_manage_dirs`（确认 `vaultRoot`、`defaultDir`、资产模式 `relative`/`vault-wiki`、`researchDepth`、就绪 `fallbackChains` 与存量指纹/双链主题词）。**用户确认模板后严禁重复再调上述只读接口**，仅补调 **1 次** `research_get_template` 即可直接进入解析。
- 若 `confirmTemplateBeforeRun` 为 `true` 且用户未显式指定模板或“直接解读”，**必须将 `research_list_templates` 返回的全部启用中提示词（`1..N`）完整列出，绝不截断为 3–4 个**；每条紧凑 1 行（`序号. 直观名（id@ver · 精度）— 一句话侧重点`），标出 **`★ 当前默认`** 与 **`✨ 本篇推荐`**，并提示“直接回车或回复「继续」按 `★ 当前默认` 执行，或回复序号/名称切换”。
- 若用户已指定 `template_id`（可选版本号），直接 `research_get_template` 加载；否则按输入特征推荐最匹配模板（多视角拆解、行业拓展、论文/长文/观点/截图混合资料 → `cross-insight`；3–5 分钟知识拆解与视频分镜 → `video-script`；以及用户新建的自定义模板）。

### 2. 两阶段深度研究（速度优先分层）
按 `kit/core/base-pipeline.md` 严格推进：
0. **原文解析（`extract`）**：优先复用当前智能体自带的 PDF/图表多模态识读与读页能力（私密文件不上传第三方），静态公开网页可调用 `research_fetch_url`（本地 HTML→Markdown 净化兜底，含 SSRF 防护）；
1. **初读定锚与检索规划**：先提炼 2–4 个核心真问题、核心主张、隐含前提与待查缺口，结合模板的 `summary_focus` 与 `search_directions` 生成本次扩展检索清单。**若 `confirmBeforeSearch` 为 `true`**，先输出 5 行初读摘要与拟检索清单，等用户确认/补充后再执行第 2 步重度检索；
2. **分层扩展检索（先快后深）**：
   - **`standard`（默认极速模式）**：只调用 **智能体自带全网实时搜索（1 轮精准查询）+ `research_search_vault`（毫秒级）**；**禁止**出于惯性主动调 `research_search_openalex` / `research_search_arxiv` / `research_search_github`（仅用户点名查引用链/预印本版本/GitHub Issue 或宿主搜索明确漏查一手源时才按需补调 1 个）；
   - **`deep`（深度研究模式）**：并行激活 `OpenAlex` 引用图谱、`arXiv` 预印本、`GitHub` 仓库 & Issue 多轮交叉深挖；
3. **核实三分法**：严格区分事实、作者主张、推断；复算表格差值/比例/均值；不可核实处显式标 `待核实`；
4. **综合表达**：写齐公式（`$...$`/`$$...$$`）、GFM 表格（数值列右对齐；仅合并单元格时用简洁 HTML `<table>`）、必要本地化证据图、合规 Mermaid（双引号包裹含特殊字符节点），文末附**参考来源与证据分级表**；
5. **跨领域迁移**：给出至少 1 条可验证迁移假设与 1–3 个复用现有主题词的 `[[双链]]`；
6. **独立拟题**：独立拟定高信息密度 `title`，原文题名写入 `source_title`。

确保顶部包含完整 18 字段扁平 YAML Frontmatter（新入库默认 `ingested: true`、`read_status: "unread"`、`review_status: "pending"`、`archived: false`），文末固定保留空的 `USER_NOTES` 保护区。

### 3. 单次落盘 + 单次 Lint 校验
- **默认路径（草稿待复核）**：调用 `research_create_draft` 落盘草稿后，仅对落盘文件跑 **1 次** `research_lint_markdown`（有错才修并复检，避免落盘前后重复校验）；
- **显式一键入库**：仅当用户明确指令“直接入库 / 一键入库”时，调用 `research_ingest_article` 写入正式库（自动做去重指纹校验）并校验 1 次。

## 交付输出（对话区高密度可读版 + 独立文档锚点）

严禁在对话输出中泄露 `:codex-file-citation(...)` 等原始内部引用标记；出处统一用干净中文定位或标准 Markdown 链接。按以下结构在对话区就地展示：
0. **顶部强制 4 行「分析蓝图回执」（简明知情卡，绝不啰嗦）**：
   ```markdown
   > **提示词**：`<中文名>`（`<template_id>@<version>` · <精度> · 自动匹配/用户指定）
   > **初读聚焦**：<一句话概括本次总结切入点>
   > **扩展检索**：① <方向1> · ② <方向2> · ③ <方向3> · ④ <方向4>
   > **命中来源**：<实际命中源（如含降级简注）> · *可点右侧「换提示词重跑」，或直接在此调整方向*
   ```
1. **独立拟题** + 一行元信息（`id`、`template_id@template_version`、`DUPLICATE_SOURCE` 状态、三态）；
2. **核心判断与关键反例**（提炼最值得关注的结论与口径冲突）；
3. **关键证据 / 对比核实表**（保留核心数值、差异复算与仍为 `待核实` 的条目）；
4. **审稿局限与跨领域迁移要点**；
5. **尾部两段强制排版（手机快捷操作前置，用 `---` 与正文彻底隔开，绝不把文档链接混在正文段落里）**：
   - 先在 shell 运行 `printenv ORCA_CHAT_SCRATCH_DIR`（MCP 子进程不继承该变量，切勿不传 `scratchDir` 盲调导致 `NO_CHAT_SCRATCH_DIR`）；若返回非空路径，调用 `research_render_chat_visual({ id, scratchDir })`（或 CLI `visual render --id <id>`），把返回的 `::orca-visual{file="..." title="..."}` 独占一行输出，让手机端直接阅读带 `§1` / `§2.1` 编号、离线 MathML 公式、双主题 Mermaid SVG 与可点选复制口令按钮的渲染版全文（若环境变量为空则平滑跳过）；
   - **`### 🧭 手机端快捷操作（直接回复，无需点开下方 .md 文件）`**（前置）：先调 `research_manage_dirs` 确认当前默认目录，完整分组列出 `已审入库` / `入库` / `入库 <目录名>` / `看完入库` / `已读` / `已审`、`改 §N：…` / `批注：…`、`工作台` / `提示词` / `检索源`；
   - **`### 📄 桌面端文档入口（点击进中间「研读审阅」编辑区，手机端无需点开）`**（后置）：单篇独占一行（`- 📄 **<优先直接使用工具返回的 `markdownLink`，或 `[独立拟题](<工具返回的 fileUrl>)`>**` + 次行缩进状态摘要 `` `草稿 · 未读 · 待审 · template@version` ``）。**必须优先直接使用工具返回的 `markdownLink` 或 `fileUrl`**；任何时候若手工拼接 `file://` 链接，必须将路径/文件名中的空格编码为 `%20`、括号编码为 `%28`/`%29`，严禁输出未编码的原始空格或括号。
