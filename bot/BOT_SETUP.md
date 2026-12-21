# Orca 研读助手 Bot 配置指南（BOT_SETUP）

本指南基于本机已核实环境编写：

- Orca 版本：`>= 1.4.291`
- Node 版本：`>= 20`
- 已安装 Agent：`codex`（默认）、`antigravity`
- 工作区根目录：`<repoRoot>`（本仓库所在目录）
- 配置文件：`~/.config/research-reader/config.json`（可通过 `RESEARCH_READER_CONFIG` 覆盖）
- Obsidian Vault：自动从 `obsidian.json` 探测，或在面板/CLI 中手动指定（默认写入子目录 `orca_文章解读`）

> **隐私红线**：任何情况下**严禁**使用 `orca artifacts share` 发布私密研读文章、个人批注、原始截图或版权 PDF。所有内容只流转于本机工作区与本地 Obsidian Vault。

---

## 步骤 1：用 `orca bot create --offer` 提议创建专属 Bot

在 Orca 中，`orca bot create --offer` 不会直接静默建 Bot，而是会在当前对话中推送一张确认卡片，**必须由用户在界面点击 Create bot（或 Edit 后确认）才会真正创建**。

> 注意：按 Orca CLI 规范，该命令应从现有 Bot 的 Chat 中发起（新 Bot 目录默认生成在 `~/.orca/bots/<name>`）。

```bash
orca bot create --offer \
  --name research-reader \
  --purpose "你是研读助手，以 Obsidian orca_文章解读 为唯一真相源，通过确定性工具完成精读、核实、入库、复审与局部优化。" \
  --agent codex \
  --watches "inbox.json 待入库投递、研读模板版本变更、用户复审追问与冲突告警" \
  --does "按 6 步研读法生成精读草稿，经 research_reader MCP 工具防覆盖落盘、维护三态正交字段、按篇隔离复审会话" \
  --reports "单篇入库摘要、批量入库清单、CONFLICT_EXTERNAL_EDIT 冲突 diff 与模板升版建议" \
  --worktree path:<repoRoot> \
  --json
```

用户接受创建后：

1. 将本仓库的 [`bot/SOUL.md`](../bot/SOUL.md) 同步写入 `~/.orca/bots/research-reader/SOUL.md`（覆盖或合并 `--purpose` 生成的首行，确保完整行为红线生效）。
2. 运行 `orca bot list --json` 确认 `research-reader` 已就绪。

---

## 步骤 2：用 `orca bot set` 锁定默认 Agent / 模型 / 思考深度

先查看目标 Agent 可用的模型 ID，避免手填非法值（Host 会校验模型与思考深度）：

```bash
orca agent models --agent codex
```

然后锁定默认配置（`<model-id>` 与 `<effort>` 请替换为上一步实际输出的有效值，例如 `high` / `medium`）：

```bash
orca bot set \
  --bot research-reader \
  --agent codex \
  --model <model-id> \
  --effort high \
  --json
```

如需切回默认模型或清除思考深度，可传 `--model default` 或 `--effort default`。

---

## 步骤 3：用 `orca bot tools add` 挂载本地 stdio MCP Server

将确定性工具服务 `research_reader` 注册为该 Bot 的专属 MCP 工具（命令必须加引号；不要使用公网 URL）：

```bash
orca bot tools add \
  "node <repoRoot>/mcp/server.mjs" \
  --name research_reader \
  --bot research-reader \
  --json
```

验证挂载结果：

```bash
orca bot tools --bot research-reader --json
```

> 挂载后 Bot 会保留自身配置的工具，并**专属**获得 `research_reader`（不会污染其他 Bot）。

---

## 步骤 4：绑定 4 个研读 Skills

本仓库在 `<repoRoot>/skills/` 下维护 4 个专注 Skill：

1. **`research-ingest`**（`skills/research-ingest/SKILL.md`）：单篇/混合输入 6 步深度研读、并行子 Agent 中英文检索与反方核实、模板推荐/指定、`research_lint_markdown` 校验、草稿落盘与一键入库。
2. **`research-refine`**（`skills/research-refine/SKILL.md`）：按不可变 `id` 定位文章，针对指定小节局部修订，强制先调 `research_propose_patch` 核查冲突并保护 `## 个人批注与追问`，确认后再调 `research_apply_patch`。
3. **`research-batch`**（`skills/research-batch/SKILL.md`）：消费 `inbox.json` 中 `queued` 条目，逐条去重跳过（`skipped_duplicate`）、自动推荐模板、只新建不覆写并汇总统计。
4. **`research-template-ops`**（`skills/research-template-ops/SKILL.md`）：领域模板版本管理（不可变新建版本、`template diff`、标杆 A/B 对比、按旧版筛选历史文章定向局部升版）。

绑定建议：

- 使用 `orca skills installed --json` 检查本机已发现的 Skill 选择器。
- 运行 `node bin/install.mjs --target all` 或将 `skills/` 下 4 个 Skill 目录软链至 Bot / Agent 约定的 Skill 发现目录（或在 `~/.orca/bots/research-reader/SOUL.md` 中显式引用 `<repoRoot>/skills/<skill-name>/SKILL.md`）。
- 实机首次运行时，在 Home Chat 让 Bot 逐一确认可读取 4 个 `SKILL.md`（若 Orca Bot 目录自带独立 skills 扫描路径，请在实机核实后记录到团队文档）。

---

## 步骤 5：按篇复审与会话管理（`bot_chat_id` 映射）

原则：**Home Chat 只做调度与盘点，每篇文章的复审 / 追问 / 局部优化各自独占一个 Chat。**

1. **列出 Bot 的全部会话**（含已关闭的历史会话）：

   ```bash
   orca bot chats --bot research-reader --all --json
   ```

2. **与 Frontmatter `bot_chat_id` 对应**：
   - 将该篇复审 Chat 的 ID（形如 `chat:orca_session_id:2f9e...` 或不带 `chat:` 前缀的原始 ID）写入文章 Frontmatter 的 `bot_chat_id` 字段（**必须**通过 `research_reader` MCP 或 `bin/research-cli.mjs` 更新，禁止手工覆写正文）。
   - `orca bot chats open` 支持直接传入带或不带 `chat:` 前缀的 ID。

3. **隔周精准回跳**：

   ```bash
   orca bot chats open chat:orca_session_id:<id> --bot research-reader --focus --json
   ```

   - 若原会话仍在运行但标签页丢失，`chats open` 会恢复标签页与历史。
   - 若原会话已因任务结束或静默被 Orca 自动关闭，绝大多数情况下仍可重开；若确实不可恢复，应新建文章复审 Chat 并通过工具更新 `bot_chat_id`，同时把历史关键结论留在文章正文/变更日志中（**SSOT 始终在 Obsidian，不在聊天记录**）。

4. **向特定文章 Chat 投递任务**（示例）：

   ```bash
   orca orchestration send --to bot:research-reader --chat <chat-id> --type handoff
   ```

---

## 步骤 6：配置定时批量自动入库（消费 `inbox.json`）

配合 `--precheck` 可实现「队列为空时跳过执行、不白烧 Token」：precheck 退出码为 `0` 才启动 Bot；非 `0` 则在运行历史中记为 `skipped_precheck`。

```bash
orca automations create \
  --name "研读收件箱批量入库" \
  --bot research-reader \
  --trigger daily --time 09:00 \
  --timezone Asia/Shanghai \
  --runs-in new \
  --results-to owner \
  --precheck "node -e \"const fs=require('fs'),os=require('os'),p=require('path').join(os.homedir(),'.research-reader/inbox.json'); if(!fs.existsSync(p)) process.exit(1); const d=JSON.parse(fs.readFileSync(p,'utf8')); const items=Array.isArray(d)?d:(d.items||[]); process.exit(items.some(x=>!x.status||x.status==='queued')?0:1);\"" \
  --prompt "读取 config/research-reader.config.json 与 .research-drafts/inbox.json 中 queued 条目；按 research-batch Skill 逐篇处理，所有落盘/三态更新必须调用 research_reader MCP 工具；遇 CONFLICT_EXTERNAL_EDIT 或敏感版权争议立即跳过并汇总待确认项；严禁调用 orca artifacts share；完成后输出简洁入库清单与失败原因。" \
  --json
```

常用运维命令：

```bash
orca automations list --json
orca automations runs --id <automation-id> --json
orca automations run --id <automation-id> --json   # 手动立即执行（会绕过 precheck）
```

> 说明：如需在批量任务中使用与 Bot 默认不同的模型/思考深度，可在 `automations create` 中附加 `--agent codex --model <id> --effort <level>`（需配合 `--runs-in new`）。

### 一键完成步骤 2 / 3 / 6 及 `SOUL.md` 同步

当你在 Orca 界面完成 `research-reader` Bot 创建后，可直接运行以下幂等脚本一次性完成 `SOUL.md` 同步、MCP 挂载、默认 Agent/思考深度设置与定时批量入库自动化注册：

```bash
bash ./bin/setup-bot.sh
```

如需指定其他 Bot 名称或锁定特定模型 ID：

```bash
BOT_MODEL="<model-id>" bash ./bin/setup-bot.sh research-reader
```

---

## 步骤 7：推送通知与 `Needs you` 审批项

### 7.1 向配对的飞书 / Telegram / iMessage 私聊推送

单行简短通知：

```bash
orca bot post --to owner --bot research-reader --text "今日批量入库完成：新增 2 篇，待核实 1 篇，冲突 0 篇。" --json
```

多行报告（**请用 `--text-file` 替代 heredoc**，避免 macOS 低管道内存下卡住）：

```bash
orca bot post --to owner --bot research-reader --text-file ~/.research-reader/daily-report.txt --json
```

### 7.2 哪些动作必须走 `Needs you` 审批

在 Bot 对话中，遇到以下高风险或主观决策项时，不应自行拍板，而应发起 `Needs you` 审批项交由用户裁决：

1. **外部编辑冲突（`CONFLICT_EXTERNAL_EDIT`）**：展示 unified diff，让用户选择「放弃覆盖 / 基于新版局部重放 / 人工合并后重算 hash」。
2. **模板升版补强**：当 `template_version` 落后时，列出受影响文章与拟补强章节，由用户勾选升版范围。
3. **存储路径变更**：修改 `defaultDir` / `scanDirs` 或迁移历史文章目录前，确认是否只变更默认写入路径并保留旧目录扫描。
4. **敏感/版权边界**：材料含未公开数据或受限全文时，确认脱敏后的外网检索词清单。
5. **异常批量任务**：单次入库篇数超过阈值、存在多篇失败或需要跳过某条 `inbox.json` 记录。

---

## 步骤 8：安全检查清单（上线前必核）

- [ ] 全流程未出现任何 `orca artifacts share` 调用（包括自动化 prompt、Skills、插件代码）。
- [ ] `research-reader.config.json` 中 `vaultRoot`、`defaultDir`、`draftsDir` 均已验证且不含凭据。
- [ ] `bot/SOUL.md` 已同步至 `~/.orca/bots/research-reader/SOUL.md`。
- [ ] `orca bot tools --bot research-reader` 可见 `research_reader` stdio MCP。
- [ ] 对空 `inbox.json` 触发 precheck 返回非 0（不误启 LLM）。
- [ ] 首次端到端试跑使用测试草稿或副本验证 `CONFLICT_EXTERNAL_EDIT`、`## 个人批注与追问` 保护区与软归档，确认不误碰真实历史笔记。
