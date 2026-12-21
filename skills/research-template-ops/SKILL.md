---
name: research-template-ops
description: "领域模板版本管理、差异对比（template diff）、标杆文章草稿 A/B 对比，以及按旧模板版本筛选历史文章并定向局部升版的工作流。"
---

# Skill：领域模板版本管理与定向升版（research-template-ops）

## 触发场景

用户希望查看/推荐现有领域模板、迭代出新版本（如 `cross-insight v1.0` → `v1.1` / `v2.0`）、对比两个版本的提示词与骨架差异、用标杆文章做 A/B 草稿验证，或筛选仍停留在旧版本的历史文章做定向升版。

## 依赖工具与 CLI 后备

- MCP（`research_reader`）：`research_list_templates`、`research_get_template`、`research_render_chat_visual`、`research_create_template`、`research_update_template`、`research_propose_template_patch`、`research_apply_template_patch`、`research_reject_template_patch`、`research_set_default_template`、`research_archive_template`、`research_diff_templates`、`research_create_template_version`、`research_list_articles`、`research_get_article`、`research_lint_markdown`、`research_create_draft`
- 定向升版衔接：`research-refine`（`research_propose_patch` / `research_apply_patch`）
- CLI 后备与差异对比：
  - `research-reader`（或 `node <repoRoot>/bin/research-cli.mjs`）
  - 版本差异对比子命令：`research-reader template diff --id <template_id> --from <from_version> --to <to_version>`（具体参数以 `--help` 为准）

## 双入口协作原则（对话框 ↔ 工作台实时同步）

1. 用户在对话框询问“有哪些提示词 / 提示词 / 当前提示词是什么 / 帮我改提示词 / 帮我新建一个提示词 / 归档”时（如未点名且正在编辑提示词，先调用 `research_get_active_context`），按 **编号全量列表 → 展示内容（手机端先 shell 跑 `printenv ORCA_CHAT_SCRATCH_DIR` 并显式传 `scratchDir` 调 `research_render_chat_visual` 输出 `::orca-visual` 卡片；回复 `工作台` 时传 `view: "workbench"`，支持回 `默认 N` / `看提示词 N`）→ `research_propose_template_patch` 推送红绿 Diff 到中间编辑区（桌面）或对话确认（手机）→ `research_apply_template_patch` 落盘 / 交互归档** 流程调用对应 MCP 工具。
2. 所有写入均落在用户目录 `~/.research-reader/templates/`（内置模板自动 Copy-on-Write，**绝不进入 Obsidian Vault**，插件升级不丢失），新建时重名或同 ID 默认自动追加序号后缀（`-2` / `(2)`），右侧工作台通过文件监听实时刷新。
3. 若用户在某次重分析时临时改了提示词或补充了检索方向，回复末尾**必须主动询问保存方式**：「① 仅本次临时试跑，② 覆盖当前版本，③ 另存为新版本（如 v1.1），还是 ④ 新建独立模板保存到工作台？」

## 硬约束

1. **三段式蓝图结构**：新建或修改模板应包含 `precision`、`summary_focus`、`search_directions`、`preferred_sources` 扁平 Frontmatter 字段，让对话回执和工作台卡片直观展示“初读抓什么 + 往哪扩展检索 + 什么精度”。
2. **版本管理明确**：若用户未明确要求覆盖当前版本，默认优先 `mode: "new_version"` 或 `research_create_template_version`；覆盖内置模板时底层自动 Copy-on-Write 到用户目录，绝不修改只读插件内置文件。
3. **底座不退化**：所有新版模板必须继续继承 `kit/core/base-pipeline.md` 与 `kit/core/personal-style.md`，保留文末 `USER_NOTES` 保护区，不得削弱证据溯源、Obsidian 五类格式规范与隐私红线。
4. **A/B 验证不覆写原稿**：标杆对比一律输出独立草稿或对照结论，严禁覆盖参考稿或历史已入库文章。
5. **升版不搞批量静默覆写**：筛选出旧版历史文章后，必须由用户确认范围，并逐篇通过 `research-refine` 走 `propose_patch` → diff 确认 → `apply_patch`。

## 执行步骤

### 1. 盘点与读取基线模板
- 调用 `research_list_templates` 查看全部 `template_id`、版本号、`status`、`match_keywords` 与适用域。
- 调用 `research_get_template` 完整读取待迭代的基准版本（以及需要对齐的 `kit/core/base-pipeline.md`）。

### 2. 创建不可变新版本
- 明确本次改动的单一目标（如增强某类消融核查、精简冗余章节、新增成本对照表）与预期收益。
- 调用 `research_create_template_version` 创建新版本（小幅增量修补升 minor，如 `v1.0` → `v1.1`；骨架结构大改升 major，如 `v1.0` → `v2.0`）。
- 确认 Frontmatter 保持扁平 YAML 格式以便零依赖解析器读取。

### 3. 版本差异对比（template diff）
- 运行 CLI 执行对比：
  `research-reader template diff --id <template_id> --from <old_ver> --to <new_ver>`
- 逐项核查 diff：
  - 是否意外删除了底座铁律引用、`USER_NOTES` 保护区或 `> [!warning]` 边界警示规则？
  - 是否引入了不被 Obsidian 支持的 Mermaid 图表类型或未加引号的特殊字符节点标签？
  - 新增必填章节是否明确定义证据来源要求，而非空洞装饰？

### 4. 标杆文章草稿 A/B 对比
- 选取 1 篇代表性标杆文章（如已入库高质量样本，只读读取）。
- 使用基准版本与新版本分别产出**对比草稿**（通过 `research_create_draft` 落盘独立测试草稿，绝不触碰原文件），并跑 `research_lint_markdown`。
- 按 4 维输出 A/B 对比结论：核心判断锐度、证据溯源/边界警示完整度、信息密度与冗余度、Obsidian 格式兼容度。

### 5. 筛选旧版历史文章并定向升版
- 调用 `research_list_articles` 按旧 `template_id` 与旧 `template_version` 筛选候选文章列表，向用户展示数量、标题、`read_status`、`review_status`。
- 用户选定目标 `id` 后，逐篇调用 `research-refine`：
  - `research_get_article` 读取全文；
  - 仅补齐新版新增或升级的小节并同步 `template_version`；
  - 强制走 `research_propose_patch`（检查 `conflict` 与 `protectedBlocked` 并展示 unified diff）→ 用户确认 → `research_apply_patch`。

## 交付输出

汇报：新旧模板版本与文件位置、`template diff` 关键增删摘要、标杆 A/B 对比评估与推荐切换结论、受影响的旧版历史文章清单及待定向升版队列。
