# Changelog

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
