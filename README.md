# Research Reader Studio

面向 **Obsidian / 本地 Markdown Vault** 的本地优先白盒深度研究工作台，支持 **Orca、Claude Code、Codex、DeepSeek Harness (`dsh`) 与 Antigravity**。

- **零外部运行时依赖**（仅 Node.js `>= 20` 内置模块），自带离线 KaTeX MathML、Markdown 与 Mermaid SVG 渲染包。
- **桌面三栏解耦 + 移动端双入口**：左聊（自动锚定当前编辑区）· 中编（单行工具栏纯净可编辑「研读」与源码双态）· 右管（文档库 / 提示词 / 检索源，含响应式手机侧边抽屉与触控优化）。
- **Obsidian 目录级权限与人工确认（v1.1 新增）**：在工作台配置 Vault 地址的同时可视化勾选可写目录白名单（默认仅 `orca_文章解读` 可写，其余目录严格只读）与「写入前强制人工确认」开关，变更即时落盘并实时同步至本地 `obsidian-guard` 安全 Hook。
- **手机原生对话闭环**：内置 `::orca-visual` 聊天区渲染卡片（带 `§1` / `§2.1` 编号、离线公式、双主题流程图、目录权限切换卡片与可点选口令按钮），支持 `工作台`、`权限`、`看 1`、`改 §N：…`、`批注：…`、`已审入库` 一键闭环。
- **速度优先分层检索**：
  - **一、智能体自带能力（3 项默认启用）**：全网实时搜索（Google / 全网）、本地 PDF / 图表多模态识读、网页正文读取与本地净化兜底；
  - **二、专用数据源（4 项免 Key 插件直连）**：本地 Obsidian Vault（默认必跑）+ OpenAlex / arXiv / GitHub（默认仅深度模式按需启用）。
- **2 套大白话提示词蓝图**（支持新建 / 复制 / 版本对比 / 归档）：
  1. `cross-insight`（默认）—— **多视角与行业拓展 · 跨领域视角拆解、行业延伸与落地迁移**
  2. `video-script` —— **视频脚本 · 3-5分钟知识拆解与视频分镜**
- **确定性防覆盖与隐私保护**：三态正交（`ingested` / `read_status` / `review_status`）、SHA-256 外部编辑冲突拦截、Unified Diff 提案确认、`USER_NOTES` 个人批注保护区只读锁定、密钥隔离存储在 `~/.config/research-reader/secrets.json`（`0600`），严禁 `orca artifacts share` 公开外发。

---

## 3 步开箱上手

### 1. 一键安装到 Orca

```bash
orca plugin install zhoujianjie1988/Research-reader-studio
```

> **关于权限审批**：本插件包含本地 Node.js Worker（`trusted-worker`）和 8 项工作区/设置/自动化权限，安装时 Orca 会展示审批指纹，按终端提示追加 `--approve <fingerprint>` 确认一次即可完成安装。

### 2. 打开「研读工作台」

在 Orca 右侧栏打开 **研读工作台**（或运行 `orca plugin open local.research-reader-studio --panel workbench`）：
- 首次启动会自动探测本机 `obsidian.json` 中的 Vault；
- 默认写入子目录为 `orca_文章解读`（可在面板「存储路径、目录权限与环境配置」中随时修改 Vault 地址、切换各目录 `✎ 可写 / 🔒 只读` 权限与写入确认开关）。

---

## Obsidian 目录权限与人工确认（v1.1 新增）

在配置 Obsidian Vault 根目录的同时，工作台内置了**目录级白名单权限管理**，避免智能体误改或覆盖个人主力笔记目录：

- **默认最小权限原则**：仅显式勾选的 `writableDirs` 目录（默认仅 `orca_文章解读`）允许写入操作，其余目录（如 `work/`、`行业调研/`、个人知识目录等）保持**严格只读**，系统目录（`.obsidian` / `.trash` / `.git`）永久禁止开放写入。
- **强制人工确认开关**：开启「智能体写入 Obsidian 前强制人工确认」（默认开启）后，即使在可写白名单目录内写入，也会先触发人工确认门控。
- **电脑端 & 手机端统一管理**：
  - **电脑端**：打开工作台「存储路径、目录权限与环境配置」折叠区 → 在 **「🛡️ Obsidian 目录操作权限」** 面板一键切换任意目录 `✎ 可写 ↔ 🔒 只读`；主目录树顶层目录同步展示 `✎` / `🔒` 状态标。
  - **手机端**：支持触控版侧边抽屉（`44px` 大触控行与防缩放表单），也可在聊天区回复 `工作台` 打开离线卡片，直接点按 **`设为可写 <目录>`** / **`设为只读 <目录>`** 按钮复制发送。
- **单源同步底层 Hook**：任何权限或 Vault 路径变更都会原子写入 `~/.config/research-reader/config.json` 并同步到 `~/.gemini/config/plugins/obsidian-guard/policy.json`（支持 `OBSIDIAN_GUARD_POLICY` 环境变量覆盖），与 `PreToolUse` 安全拦截策略保持一致。
- **CLI / MCP 管理**：
  ```bash
  research-reader dirs list
  research-reader dirs set-writable --dir "orca_文章解读" --writable true
  research-reader dirs set-confirm --enabled true
  ```

### 3. 可选：绑定专属 Bot 或跨端 MCP / Skills

- **Orca 专属「研读助手」Bot**：先在 Orca 新建 Bot，然后运行：
  ```bash
  bash bin/setup-bot.sh
  ```
  详细手动步骤见 [bot/BOT_SETUP.md](./bot/BOT_SETUP.md)。
- **跨端安装 Skills + 配置初始化**（Claude Code / Codex / `dsh` / Antigravity / Orca）：
  ```bash
  node bin/install.mjs --target all --vault "/path/to/your/obsidian-vault"
  ```
- **DeepSeek Harness (`dsh`)**：
  ```bash
  dsh plugin --profile web add "$(pwd)"
  ```

---

## 手机端常用口令（无需打开 `.md` 源码）

| 目标 | 在 Bot 对话框回复 |
| :--- | :--- |
| 打开手机工作台卡片 | `工作台` / `草稿` / `提示词` / `检索源` |
| 管理 Obsidian 目录权限与确认开关 | `权限` / `设为可写 <目录>` / `设为只读 <目录>` / `开启写入确认` / `关闭写入确认` |
| 阅读渲染版全文（带 `§N` 编号） | `看 1` / `看全文` / `渲染预览` |
| 按节定向修改 | `改 §2.1：补充反例与边界`（确认 diff 后落盘） |
| 无损记录个人想法 | `批注：这个做法可以迁移到…` |
| 审核并入库 Obsidian | `已审入库` / `入库` / `入库 <目录名>` / `看完入库` |
| 仅更新状态不入库 | `已读` / `已审` |

---

## 目录结构

```text
Research-reader-studio/
├── orca-plugin.json               # Orca 插件清单（根目录直装）
├── src/                           # 面板、自定义编辑器、Core 引擎与离线 vendor
│   ├── core/                      # 零依赖核心引擎（读写/防冲突/Lint/模板/检索/渲染）
│   ├── workbench/                 # 右侧「研读工作台」面板
│   ├── editor/                    # 中间「研读审阅」自定义编辑器
│   ├── shared/                    # 共享 Obsidian 风格渲染器
│   ├── vendor/                    # 离线 KaTeX / markdown-it / highlight.js / DOMPurify
│   └── worker.ts                  # Orca trusted-worker 入口
├── mcp/                           # 零依赖 stdio JSON-RPC 2.0 MCP Server（39 工具）
├── kit/
│   ├── core/                      # 固定底座 base-pipeline.md 与 personal-style.md
│   └── templates/                 # 2 套大白话内置模板（cross-insight / video-script）
├── skills/                        # 4 个专注 Skills（ingest / refine / batch / template-ops）
├── bot/                           # SOUL.md 与 BOT_SETUP.md
├── bin/                           # CLI（research-cli.mjs）、install.mjs 与 setup-bot.sh
├── dsh/ + cordis.patch.yml        # DeepSeek Harness 插件入口
├── .claude-plugin/                # Claude Code 插件清单
├── .codex-plugin/ + .mcp.json     # Codex 插件清单
├── config/                        # 示例配置文件
├── docs/ARCHITECTURE.md           # 架构与安全不变量说明
├── scripts/build-vendor.mjs       # 离线前端静态包构建脚本（开发时使用）
└── tests/                         # 全量单元测试与合成测试样本
```

---

## 开发与验证

```bash
# 运行核心引擎、CLI、MCP（39 工具）、DSH 与安装器测试
npm test

# Orca 插件清单校验、静态检查与隔离 Worker 测试
orca plugin validate . --json
orca plugin check . --json
orca plugin test . --json
```

---

## License

[MIT](./LICENSE) © 2026 zhoujianjie1988
