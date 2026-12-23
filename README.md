# Research Reader Studio

面向 **Obsidian / 本地 Markdown Vault** 的本地优先白盒深度研究工作台，支持 **Orca、Claude Code、Codex、DeepSeek Harness (`dsh`) 与 Antigravity**。

- **零外部运行时依赖**（仅 Node.js `>= 20` 内置模块），自带离线 KaTeX MathML、Markdown 与 Mermaid SVG 渲染包。
- **桌面三栏解耦 + 移动端双入口**：左聊（自动锚定当前编辑区，优先保留聚焦工作区无感桥接）· 中编（单行工具栏纯净可编辑「研读」与源码双态、`入库至：` 选目录 + `入库中…` → 绿色 `✓ 已入库 · <dir>` 与 `在 Obsidian 中打开` 流畅切换 + 可关闭成功横幅 + 128×128 自定义图标）· 右管（文档库 / 提示词 / 检索源，含窄屏折行、响应式手机侧边抽屉与触控优化）。
- **工作目录与云端文件同步（v1.2 新增）**：文档库彻底解耦 Obsidian 强绑定，以当前工作目录为根节点树状展示（支持本机 `127.0.0.1` 与云端主机）；内置零依赖 SSH + `rsync` 增量同步（推送 / 拉取 / 双向、可配同步周期、密码 `0600` 隔离存储、一键直达同步），只保留一份最新镜像不堆积历史备份。
- **检索源本地只读细化 & 双级人工确认（v1.2 升级）**：本地 Obsidian 笔记作为「检索源」中的只读数据源按目录细化检索；工作目录内统一权限（1 次人工确认），新建目录或跨出工作目录操作自动触发 2 次人工确认；云端工作目录权限完全由云平台账号决定。
- **手机原生对话与触控双闭环**：支持 `44px` 触控侧边抽屉、窄屏自适配编辑栏（`360px–430px` 无溢出折行）与聊天区 `::orca-visual` 离线文章/工作台卡片（带 `入库至：<dir>` / `✓ 已入库 · <dir>` 状态、胶囊触控按钮、`§1` / `§2.1` 编号、离线公式、双主题流程图与同步状态），支持 `工作台`、`立即同步`、`同步状态`、`看 1`、`改 §N：…`、`批注：…`、`已审入库` 一键闭环。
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

## 工作目录、文件同步与只读检索源（v1.2 升级）

将「写作工作区」「云端增量同步」「本地只读参考源」清晰解耦，避免文档库臃肿与越权误改：

- **工作目录（文档库 Tab）**：
  - 仅以当前工作目录为根节点树状展示其内部子目录与文档（如 `orca/ → 文章研读 / temp`）；支持本机（`127.0.0.1`）与云平台主机地址配置。
  - 本机工作目录下全部子目录与文件共享**统一权限**（操作前 1 次人工确认）；云端工作目录权限完全由云平台账号自身决定；工作台不提供直接新建目录入口，新建目录或跨出工作目录的外部操作需走 **2 次人工确认**。
- **增量文件同步（非历史备份）**：
  - 支持 SSH 密码（仅存 `0600` `~/.config/research-reader/secrets.json`）或 SSH 密钥连接云端（如 AutoDL `/root/autodl-tmp/orca`），下拉自由切换 **单向推送（默认） / 单向拉取 / 双向增量同步**，并可配置手动 / 15 分钟 / 1 小时 / 每天自动周期。
  - 配置完成后，文档库工作目录树根节点旁出现「🔄 同步」一键快捷按钮；手机端聊天卡片同步提供 `立即同步` / `同步状态` 口令。
- **本地只读检索源（检索源 Tab）**：
  - 点击「本地 Obsidian Vault」卡片的 **`读取路径`**，即可配置只读根目录（默认自动指向本机 Obsidian 根目录），并通过子目录芯片按需细化只读检索范围（不选则默认读取全库）。
- **CLI 常用命令**：
  ```bash
  research-reader sync status
  research-reader sync test
  research-reader sync run --dry-run
  research-reader sync run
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
| 触发或查看云端文件同步 | `立即同步` / `同步状态` |
| 查看权限与确认开关 | `权限` / `开启写入确认` / `关闭写入确认` |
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
