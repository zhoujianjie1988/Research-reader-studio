---
name: research-refine
description: "按不可变 ID 对既有研读文章执行逐篇复审、追问补充与受控局部 patch 修订。强制先 propose_patch 检查冲突与保护区并展示 diff，确认后再 apply_patch。"
---

# Skill：逐篇复审与受控局部优化（research-refine）

## 触发场景

用户对某篇草稿或已入库文章追问细节、发起**划词选中微调**（携带 `selectedText` + `instruction` + `surroundingContext`）、发起**按章节微调**（携带 `sectionHeading` + `instruction`）、要求补充反例核实、修正口径/公式/Mermaid、按新版模板补全缺漏小节、更新阅读/复审状态，或显式要求软归档。

## 依赖工具与 CLI 后备

- MCP（`research_reader`）：`research_get_active_context`、`research_render_chat_visual`、`research_append_user_note`、`research_get_config`、`research_read_vault_file`、`research_search_vault`、`research_list_articles`、`research_get_article`、`research_propose_patch`、`research_apply_patch`、`research_ingest_article`、`research_lint_markdown`、`research_set_status`、`research_archive_article`
- CLI 后备（MCP 不可用时使用）：
  `research-reader`（或 `node <repoRoot>/bin/research-cli.mjs`）

## 绝对红线

1. **只按不可变 `id` 定位**：先通过 `research_list_articles`（如需定位）再调用 `research_get_article` 读取全文与最新 `last_agent_hash`，严禁凭模糊标题直接修改文件。
2. **禁止整篇静默覆写**：只针对目标小节做最小化局部改动，保留未涉及段落、双链与元数据。
3. **保护区禁写**：`<!-- USER_NOTES_START -->` 与 `<!-- USER_NOTES_END -->` 包裹的 `## 个人批注与追问` 默认严格只读，绝不改动、清空或移动。
4. **先提案、后应用**：**强制先调用 `research_propose_patch`**，检查 `conflict` 与 `protectedBlocked` 并向用户展示 unified diff；未经确认绝不直接调用 `research_apply_patch`。
5. **不物理删历史**：仅在用户明确要求时调用 `research_archive_article` 做软归档（`archived: true`）。

## 执行步骤

### 1. 读取目标文章与基线状态
- **自动锚定当前目标（桌面 + 手机免 ID）**：若用户未显式点名或 `@` 特定文档/标题，先调用 `research_get_active_context`，优先使用 `activeContext`（桌面中间编辑区），若无则按 `draftCount` / `latestDraft` 锁定当前刚讨论或唯一的草稿。
- 若用户回复 **`批注：…` / `记批注：…`**，直接调用 `research_append_user_note`（可选传 `quote`）无损追加至 `USER_NOTES` 保护区，无需修改正文。
- 若用户回复 **`改 §2.1：…`**，直接向 `research_propose_patch` 传 `sectionHeading: "§2.1"`，确认后应用。
- 若用户只给了标题/关键词，先 `research_list_articles` 找到唯一 `id`（若匹配多篇则请用户确认）。
- 调用 `research_get_article` 获取当前正文、Frontmatter（含 `template_id`、`template_version`、`last_agent_hash`、`read_status`、`review_status`）及 `个人批注与追问`（仅作为理解用户疑问的**只读输入**）。

### 2. 针对性补证与局部起草
- 只修订用户指定的小节、被追问的问题或目标模板升版缺口。
- 如需外部补证（如找新反例或一手口径），检索前仍须脱敏；无法验证之处继续标注 `待核实`，严禁编造。
- 若涉及大图/新截图，委托子 Agent 返回纯文本结论后再写入。

### 3. 提案并检查风险标记（强制门控）
- 调用 `research_propose_patch`（携带目标 `id`、基准哈希与局部改动），该提案会自动同步至右侧 **Canvas 工作台**原地展示红绿 Diff 与「✓ 接受修改 / ✕ 拒绝」按钮，重点检查返回字段：
  - `conflict`：若为 `true`，说明文章在读取后已被外部或用户编辑——**立即中止写入**，重新 `research_get_article` 并向用户汇报冲突细节。
  - `protectedBlocked`：若为 `true`，说明补丁触碰了 `个人批注与追问` 保护区——**立即剔除相关 hunk** 后重新生成提案。
- 向用户清晰展示：改动摘要、**unified diff**、`conflict` 与 `protectedBlocked` 状态、以及仍待核实的事项，等待确认。

### 4. 应用补丁、复检与状态流转
- 获得用户确认后，调用 `research_apply_patch` 落盘局部修订（同步更新 `updated_at` 与 `last_agent_hash`）。
- 调用 `research_lint_markdown` 校验修订后文档无格式/保护区/Frontmatter 回归。
- 如用户同时确认阅读或复审结论，调用 `research_set_status` 更新 `read_status`（`unread`/`reading`/`read`）或 `review_status`（`pending`/`reviewed`/`needs_revision`）；如用户说 **`已审入库`** / **`看完入库`**，直接调用 `research_ingest_article` 并传入对应 `reviewStatus: "reviewed"`（及可选 `readStatus: "read"`）原子完成归档。
- 刷新预览卡前**先在 shell 运行 `printenv ORCA_CHAT_SCRATCH_DIR`**（MCP 子进程不继承该变量）；若返回值非空且正文已应用修订，显式传入 `scratchDir` 调用 `research_render_chat_visual({ id, scratchDir })` 输出更新后的 `::orca-visual` 预览卡（若为空则跳过）。
- 收到划词/按章节微调请求时，仅修改目标段落或小节，保留其余章节与 `个人批注与追问` 保护区不动；如修订完成且原文章尚未入库，末尾优先列出**手机端快捷操作**（`已审入库` / `入库` / `入库 <目录名>` / `改 §N：…` / `批注：…` / `工作台`，无需点开 `.md` 文件）。
- 若用户明确要求移出活跃视图，调用 `research_archive_article`。

## 交付输出

简明汇报：文章 `id`、已修改小节、`conflict` / `protectedBlocked` 检查结果、`lint` 结果、当前 `read_status` / `review_status` / `template_version`。
