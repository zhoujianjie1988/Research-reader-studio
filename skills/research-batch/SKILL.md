---
name: research-batch
description: "批量消费 inbox.json 中 queued 条目的自动入库工作流。逐条去重（DUPLICATE_SOURCE 跳过）、推荐领域模板并走 research-ingest 只新建落盘，输出汇总统计。"
---

# Skill：收件箱批量自动入库（research-batch）

## 触发场景

1. **对话区批量入口（主力场景）**：用户在对话区一次上传/粘贴多份资料（多 PDF、多 URL、多截图或混合内容）。
2. **后台收件箱入口（可选）**：定时任务或 CLI 将待研读条目写入 `inbox.json` 后批量消费。

## 依赖工具与 CLI 后备

- MCP（`research_reader`）：`research_get_config`、`research_render_chat_visual`、`research_browse_vault`、`research_search_vault`、`research_read_vault_file`、`research_manage_dirs`、`research_list_inbox`、`research_enqueue_inbox`、`research_list_articles`、`research_list_templates`、`research_get_template`、`research_lint_markdown`、`research_ingest_article`
- CLI 后备（MCP 不可用时使用）：
  `research-reader`（或 `node <repoRoot>/bin/research-cli.mjs`）

## 硬约束

1. **只新建不覆写**：每条输入只能新建独立文章；命中 `DUPLICATE_SOURCE` 立即跳过并标记 `skipped_duplicate`，绝不覆盖历史文章。
2. **默认未读待复审**：批量新入库文章统一保持 `ingested: true`、`read_status: "unread"`、`review_status: "pending"`、`archived: false`。
3. **单条隔离容错**：单条检索/解析/校验失败时记录为 `failed` 与原因，不得中断队列中其余条目。
4. **隐私与图像隔离**：检索前逐条脱敏；含大图/多图的条目委托子 Agent 提取纯文本结论；严禁调用 `artifacts share`。

## 执行步骤

### 1. 盘点与对话区确认（优先）
- 若用户是在**对话区直接发来多份资料**，先做快速盘点（编号、信源摘要、去重预检 `source_fingerprint`、每篇推荐的模板与版本）并**主动询问用户**：
  「共识别 N 份资料，是否开始批量解析？需要 ① 全部生成独立草稿 `.md` 供逐篇点击审核，还是 ② 解析后直接入库？」
  用户确认后再逐篇执行（如用户已明确要求直接批量入库/批量生成草稿，则跳过二次询问）。
- 若走 `inbox.json` 队列模式，先逐条调用 `research_enqueue_inbox`（如有新条目），再调用 `research_list_inbox` 筛选 `queued` 条目。
- 调用 `research_manage_dirs` 确认目标库目录及资产模式（`relative` / `vault-wiki`），调用 `research_list_articles` 载入现有指纹与双链主题词缓存，调用 `research_list_templates` 获取当前 active 模板列表。

### 2. 逐条消费（衔接 research-ingest）
对每条 `queued` 条目按顺序执行（彼此独立的脱敏检索可适度并行子 Agent）：
1. **去重校验**：比对 `source_fingerprint`（及入库时的服务端去重）；命中 `DUPLICATE_SOURCE` → 跳过生成，记录状态 `skipped_duplicate` 与既有文章 `id`。
2. **模板匹配**：若条目未显式指定 `template_id`，按 `match_keywords` 与 `source_type` 自动推荐并 `research_get_template` 加载。
3. **深度研读**：严格执行 `research-ingest` 的六步法与 `kit/core/base-pipeline.md` 底座铁律，补全 18 字段 Frontmatter 与 `USER_NOTES` 保护区。
4. **校验落盘**：先调用 `research_lint_markdown`；通过后调用 `research_ingest_article` 写入正式库（确保 `ingested: true, read_status: "unread", review_status: "pending"`）。
5. **回写队列状态**：
   - 成功 → `ingested`（记录新文章 `id` 与所用 `template_id@template_version`）；
   - 去重 → `skipped_duplicate`（记录既有 `id`）；
   - 失败 → `failed`（记录具体阶段与简明错误原因，如抓取超时/PDF 损坏/lint 未通过）。

### 3. 对话区总览报告（支持单篇审核与口头入库）
全部处理完成后在对话区输出**简洁统计 + 多篇总览表**（严禁刷屏粘贴多篇万字正文，严禁泄露 `:codex-file-citation(...)` 等原始标记）：

| 状态 | 数量 | 说明 / 后续动作 |
| --- | ---: | --- |
| `draft / ingested` | N | 独立 `.md` 已落盘，可逐篇审核或直接入库 |
| `skipped_duplicate` | N | 命中 `DUPLICATE_SOURCE`，未覆写 |
| `failed` | N | 列出失败条目与重试建议 |

并附简洁清单表：`编号 | 独立拟题 | 参考模板@版本 | 核心一句话判断 | 格式校验`，随后用 `---` 隔开输出两段独立结构：
- **`### 🧭 手机端快捷操作（直接回复，无需点开下方 .md 文件）`**（前置）：主动列出当前默认目录，提示可回 `看 1`（先 shell 跑 `printenv ORCA_CHAT_SCRATCH_DIR` 再显式传 `scratchDir` 调 `research_render_chat_visual` 输出 `::orca-visual` 卡片）/ `已审入库 1` / `入库 1` / `全部入库` / `工作台`（`view: "workbench"` 卡片）。
- **`### 📄 桌面端文档入口（点击进中间「研读审阅」编辑区，手机端无需点开）`**（后置）：按序号**每篇独占一行**（`1. 📄 **<优先直接使用工具返回的 `markdownLink`，或 `[独立拟题](<工具返回的 fileUrl>)`>**` + 次行缩进 `` `草稿 · 未读 · 待审 · template@version` ``），绝不混入正文段落。**必须优先直接使用工具返回的 `markdownLink` 或 `fileUrl`**；任何时候若手工拼接 `file://` 链接，必须将路径/文件名中的空格编码为 `%20`、括号编码为 `%28`/`%29`，严禁输出未编码的原始空格或括号。
