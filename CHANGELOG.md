# Changelog

## v1.2.0 — 2026-12-23

全面升级为 **「工作目录与文件同步」** 架构，实现文档库与 Obsidian 强绑定解耦、云端增量文件同步（非备份）、检索源本地只读路径细化，以及电脑端与手机端双端体验精修。

### Highlights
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
