# Changelog

## v1.2.2 — 2026-12-26

修复研读工作台重复来源入库判定过严、`drafts/_archive/` 同 ID 归档草稿屏蔽活跃文章、`keepBoth` 附件路径重写，以及桌面与手机端重复来源入库冲突交互闭环。

### Fixes
- **区分精确/主来源重复与次要引用 URL 重叠（`src/core/ingest.mjs`、`src/core/library.mjs`）**：
  - `findDuplicateBySource` 默认排除 `archived: true` 条目，避免软归档旧文引发误报 `DUPLICATE_SOURCE`。
  - `ingestArticle` 在 `allowDuplicate: false` 时仅对非归档已入库文章满足「`sourceFingerprint` 完全一致」或「主来源 `sources[0]` 一致」强拦截并返回结构化冲突字段（`duplicateArticleId`、`duplicateTitle`、`duplicateRelPath`、`overlappedUrls`、`error`）；仅次要引用 URL 重叠时允许正常入库，并在返回结果中附带非阻塞 `partialSourceOverlap` 与 `warnings`。
- **扫描顺序、ID 查找优先级与 `keepBoth` 附件重写（`src/core/library.mjs`、`src/core/ingest.mjs`）**：
  - 调整 `scanAllEntries` 扫描顺序，确保所有非归档活跃条目（活跃草稿与 Vault 正式文章）在所有 `_archive` 目录之前被扫描；`getArticleById` 同 ID 冲突时始终优先返回非归档记录。
  - 修复 `copyAttachmentsAndRewrite` 在 `keepBoth: true` 分配全新 ID 时同步将正文中原草稿 `assets/<oldDraftId>/...` 引用重写为新 ID 路径，防止附件断链。
- **协议、Worker 与桌面/手机三端入库冲突横幅（`src/protocol.ts`、`src/worker.ts`、`src/editor/*`、`src/workbench/*`）**：
  - `IngestInput` / `IngestOutput` 补充 `keepBoth`、`versionSuffix` 及冲突/重叠元信息字段；`article.ingest` 完整透传参数并严格保证返回纯 JSON、零 `undefined` 属性。
  - 中间「研读审阅」编辑器、工作台移动端与工作台桌面端三处入库入口在遇到 `DUPLICATE_SOURCE` 时，展示持久显示的中文冲突提示横幅（含已入库旧文标题）、内联胶囊按钮 **「仍保留两份入库」**（携带 `allowDuplicate: true, keepBoth: true` 重试）与关闭按钮（`×`）；非重复失败统一带 `入库失败：` 前缀并延长可读时间；入库成功且携带 `partialSourceOverlap` 时在绿色成功提示中简洁附注。
  - 优化 `src/editor.html` 与 `src/workbench.html` 在手机窄屏（`360px–430px`）及粗指针触控下的冲突横幅折行与深浅色对比度，无横向溢出。

## v1.2.1 — 2026-12-24

彻底修复桌面端与手机端因文件名/路径含空格、内嵌 `.md`（如 `AGENTS.md`）、括号 `()`、`#`、引号等特殊字符导致的 `file://` 文档链接失效与桥接/预览边界问题。

### Fixes
- **确定性 `toFileUrl()` 与 `buildMarkdownFileLink()` 辅助函数（`src/core/file_url.mjs`）**：
  - 基于 Node `pathToFileURL(path.resolve(absPath)).href` 并额外转义 `(` → `%28`、`)` → `%29`，零原始空格/括号/未转义 `#`、`?`、`%`，可经 `fileURLToPath` 无损往返还原；`buildMarkdownFileLink` 安全转义链接文本中的 `\`、`[`、`]`。
  - 所有核心文章记录（`ArticleRecord`）、`activeContext` / `latestDraft` 以及 MCP / CLI 顶层返回（`research_create_draft`、`research_ingest_article`、`research_get_article`、`research_list_articles`、`research_get_active_context`、`research_apply_patch`、`research_set_status`、`research_append_user_note`）统一附带 `fileUrl` 与 `markdownLink`，且保持面板严格 JSON（零 `undefined`）。
- **特殊文件名桌面/手机端边界加固**：
  - 修复 `src/core/editor_bridge.mjs`（`sanitizeStem`）、`src/core/library.mjs`、`src/core/ingest.mjs` 与 `src/worker.ts` 中对含内嵌 `.md` 标题/文件名的扩展名剥离逻辑，统一仅剥离末尾 `/\.md$/i`，彻底消除 `AGENTS.md` 等内嵌后缀导致的标题截断。
  - 加固 `src/core/chat_visual.mjs` 手机端内联渲染卡与 `src/workbench/main.ts`：支持转义方括号链接、含括号 URL、指令标题反斜杠与 UTF-16 代理对安全截断，以及 iOS WebView 剪贴板复制选区增强。
- **提示词与 Skills 规范同步**：
  - 更新 `bot/SOUL.md`、`skills/research-ingest/SKILL.md` 与 `skills/research-batch/SKILL.md`，明确要求输出「桌面端文档入口」时优先直接使用工具返回的 `markdownLink` 或 `fileUrl`，手工拼接时必须将空格编码为 `%20`、括号编码为 `%28`/`%29`。

## v1.2.0 — 2026-12-23

全面升级为 **「工作目录与文件同步」** 架构，实现文档库与 Obsidian 强绑定解耦、云端增量文件同步（非备份）、检索源本地只读路径细化，以及桌面端与手机端入库交互、工作区桥接与排版体验全面对齐。

### Highlights
- **桌面端入库闭环、聚焦工作区桥接与视觉打磨**：
  - 修复 `src/worker.ts` 中 `article.ingest` 等 `orca.panels.handle` 处理器返回严格 JSON（彻底消除 `undefined` 属性导致的序列化报错）。
  - 强化 `pickBridgeWorkspaceRoot()` 优先读取 `workspace.readContext`、支持 `trackedBridgeRoots` 多根监听与双向同步，并在 `src/core/editor_bridge.mjs` 中提供非抛错 `ensureGitExcludeSafe`，确保在非 Git 目录（如 Bot 目录）中打开文档不跳离当前对话工作区。
  - 优化中间「研读审阅」编辑器入库流转：新增可见 `入库至：` 标签，支持 `📥 入库` → `入库中…` → 绿色 `✓ 已入库 · <dir>` 与 `在 Obsidian 中打开` 状态切换、可关闭绿色成功横幅、`try/catch` 异常处理与 `editor.openTarget` 自动切至正式文档。
  - 统一通俗中文文案（全面替换为直白中文表述，如「带格式复制」与「研读」视图），并在 `orca-plugin.json` 顶层与自定义编辑器注册 128×128 静态 PNG 图标（`assets/icon.png`）。
- **手机端卡片与窄屏响应式对齐**：
  - 升级 `src/core/chat_visual.mjs` 手机端内联文章卡与工作台卡：对齐 `入库至：<dir>` / `✓ 已入库 · <dir>` 清晰状态展示、胶囊触控按钮与 `360px–430px` 手机视口自适应折行及深浅色对比度。
  - 完善 `src/editor.html`、`src/workbench.html` 与 `src/workbench/main.ts` 窄屏与粗指针触控规则（`@media (max-width: 720px/480px)`、`@media (hover: none), (pointer: coarse)`），确保工具栏、`入库至：` 选框、`在 Obsidian 中打开`、模式切换与成功横幅自然换行无溢出，工作台侧入库同步补齐 `入库中…` 加载态与异常兜底。
- **「工作目录与文件同步」重构（去 Obsidian 强绑定）**：
  - 文档库仅展示当前**工作目录**的真树状结构（以工作目录为可折叠根节点，子文件夹与文档逐级缩进），不再把外层目录摊在文档库中。
  - 支持配置工作目录主机地址（本机 `127.0.0.1` 或云平台主机）；本机工作目录下全部子目录与文件共享统一权限（1 次人工确认），云端工作目录权限由云平台账号自身决定。
  - 移除工作台内直接新建子目录的入口（建议在外部目录管理工具中创建，或通过智能体对话走 2 次人工确认）。
- **云端增量文件同步（同步 ≠ 历史备份）**：
  - 新增零依赖 SSH + `rsync` 同步引擎（`src/core/file_sync.mjs`），支持单向推送（默认）、单向拉取与双向增量同步（取新不删），支持手动 / 15 分钟 / 1 小时 / 每天定时周期。
  - SSH 密码隔离存于 `0600` 权限 `~/.config/research-reader/secrets.json`（支持一键清除），运行期经 `SSH_ASKPASS_REQUIRE=force` 注入，绝不落入明文配置或命令行；同步路径内置防系统根目录与数据盘根目录误删护栏。
  - 工作目录树根节点旁新增「🔄 同步」一键直达按钮，并接入 MCP（`research_manage_dirs` `sync_status`/`sync_test`/`sync_run`）与 CLI（`research-reader sync status|test|run`）。
- **检索源「本地 Obsidian 只读路径」归位**：
  - 将本地 Obsidian 只读参考范围收归「检索源」Tab 的 `本地 Obsidian Vault` 卡片（`读取路径` 按钮），默认只读整个 Obsidian 根目录，支持按顶层子目录芯片自由细化只读检索范围；`research_search_vault` 自动遵循该只读配置。
- **电脑端 & 手机端双端交互优化**：
  - 电脑端窄侧栏与手机端侧边抽屉全面适配：工作目录与文件同步卡片自适应折行防挤压，未保存状态实时提醒，草稿箱/Agent/界面模式收进二级「高级环境配置」折叠区。
  - 手机端触控专项升级：按钮等宽 `38px+`、输入框 `40px / 14px`（防 iOS 自动缩放）、检索源子目录芯片加大至 `34px`；手机聊天区 `::orca-visual` 离线工作台卡片同步升级为「🗂️ 工作目录与文件同步」并支持 `立即同步` / `同步状态` 闭环口令与本地只读检索路径摘要。

## v1.1.0 — 2026-12-22

新增 **Obsidian 目录级读写权限管理**、**写入前强制人工确认门控**与**桌面 / 手机双端权限交互优化**，将 Vault 存储配置与安全边界收拢为单一真相源并实时联动底层拦截 Hook。

### Highlights
- **Obsidian 目录级读写权限白名单（默认全库只读）**：
  - 核心配置新增 `writableDirs`（默认仅开放 `defaultDir`，如 `orca_文章解读`）与 `requireConfirmOnWrite`（默认 `true`）；白名单以外的所有 Vault 目录均受只读保护，严禁将 `.obsidian` / `.trash` / `.git` 设为可写。
  - 切换 Vault 根目录时自动重置可写白名单为新默认目录，防止跨 Vault 权限串联。
- **单源配置实时同步底层安全 Hook**：
  - 在工作台、MCP 或 CLI 变更 Vault 路径、可写目录或人工确认开关时，自动原子同步写入 `~/.gemini/config/plugins/obsidian-guard/policy.json`（支持 `OBSIDIAN_GUARD_POLICY` 覆盖），让跨会话 `PreToolUse` 安全拦截秒级生效。
- **桌面端与手机端侧边工作台 UI 升级**：
  - 目录树顶层目录新增 `✎`（可写 · 需确认）与 `🔒`（严格只读）极简状态标识，3 秒看清权限边界。
  - 「存储路径、目录权限与环境配置」折叠区紧贴 Vault 地址配置新增 **「🛡️ Obsidian 目录操作权限」** 面板：展示 `可写 N · 其余只读` 实时计数、一键切换任意目录 `✎ 可写 ↔ 🔒 只读` 与 `智能体写入 Obsidian 前强制人工确认` 开关。
  - 手机端（`html.is-mobile`）专项触控优化：权限列表自动切换为 `44px` 大触控行、目录名完整换行不截断、按钮加大至 `34px`、表单输入统一 `40px` / `14px`（防 iOS 自动缩放）且并排选择框自动折行。
- **手机端聊天区离线卡片 & MCP / CLI 全链路打通**：
  - `::orca-visual` 手机工作台卡片新增 **「🛡️ Obsidian 目录权限」** 折叠区与一键复制口令按钮（`设为可写 <目录>`、`设为只读 <目录>`、`开启写入确认`、`关闭写入确认`、`权限`）。
  - `research_manage_dirs` MCP 工具与 `research-reader dirs` CLI 新增 `set_writable` / `set_confirm` 操作，`research_get_config` 同步返回 `writableDirs` 与 `requireConfirmOnWrite`。

## v1.0.0 — 2026-12-21

Initial standalone public release of **Research Reader Studio**, flattened at the repository root for single-command installation across Orca, Claude Code, Codex, and DeepSeek Harness (`dsh`).

### Highlights
- **Root-flattened Orca plugin layout**: `orca plugin install zhoujianjie1988/Research-reader-studio` works directly from the repository root with zero external runtime dependencies.
- **Desktop 3-column experience**: Workbench panel (`文档库` / `提示词` / `检索源`), single-row Review Editor (`研读` / `源码` dual mode with inline edit & diff proposals), and active-context sync (`research_get_active_context`).
- **Mobile native chat workflow**: `::orca-visual` inline cards with offline KaTeX MathML, dual-theme Mermaid SVG, `§N` numbered sections, copy-ready command buttons, and atomic `已审入库` / `看完入库` commands.
- **Speed-first layered retrieval**: 3 native agent capabilities (`全网实时搜索` / `本地 PDF & 图表识读` / `网页正文读取与净化兜底`) + 4 keyless specialized sources (`本地 Obsidian Vault` always-on; `OpenAlex` / `arXiv` / `GitHub` deep-only by default).
- **2 streamlined plain-Chinese prompt blueprints**:
  - `cross-insight@v1.0`: `多视角与行业拓展 · 跨领域视角拆解、行业延伸与落地迁移`
  - `video-script@v1.0`: `视频脚本 · 3-5分钟知识拆解与视频分镜`
- **39 deterministic MCP tools & strict local privacy**: Orthogonal `ingested` / `read_status` / `review_status` states, SHA-256 external edit conflict checks, read-only `USER_NOTES` protection zone, `0600` isolated secrets store, and zero public-share actions.
