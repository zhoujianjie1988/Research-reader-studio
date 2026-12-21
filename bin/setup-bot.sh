#!/usr/bin/env bash
set -euo pipefail

BOT_QUERY="${1:-}"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SOUL_SRC="${REPO_ROOT}/bot/SOUL.md"
BOTS_ROOT="${HOME}/.orca/bots"
MCP_NAME="research_reader"
MCP_CMD="node ${REPO_ROOT}/mcp/server.mjs"
USER_CFG_PATH="${RESEARCH_READER_CONFIG:-${HOME}/.config/research-reader/config.json}"
INBOX_PATH="$(node -e '
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const cfgPath = process.argv[1];
  try {
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      if (cfg && typeof cfg.inboxPath === "string" && cfg.inboxPath.trim()) {
        process.stdout.write(cfg.inboxPath.trim());
        process.exit(0);
      }
    }
  } catch {}
  process.stdout.write(path.join(os.homedir(), ".research-reader", "inbox.json"));
' "${USER_CFG_PATH}")"
AUTOMATION_NAME="研读收件箱批量入库"
BOT_AGENT="${BOT_AGENT:-codex}"
BOT_EFFORT="${BOT_EFFORT:-high}"
BOT_MODEL="${BOT_MODEL:-}"
RESULTS_TO="${RESULTS_TO:-chat}"
SKILLS=("research-ingest" "research-refine" "research-batch" "research-template-ops")

if ! command -v orca >/dev/null 2>&1; then
  echo "错误：未找到 orca CLI，请确认 Orca 已安装并在 PATH 中。" >&2
  exit 1
fi

echo "==> [1/6] 解析目标 Bot..."
BOT_LIST_JSON="$(orca bot list --json)"
RESOLVED_JSON="$(node -e '
  const data = JSON.parse(process.argv[1]);
  const query = process.argv[2];
  const bots = data?.result?.bots ?? [];
  let hit = null;
  if (query) {
    hit = bots.find((b) => b?.name === query || b?.id === query) ?? null;
  } else {
    hit =
      bots.find((b) => b?.name === "研读助手") ??
      bots.find((b) => b?.name === "research-reader") ??
      (bots.length === 1 ? bots[0] : null);
  }
  if (!hit) {
    process.stdout.write("");
  } else {
    process.stdout.write(JSON.stringify({ id: hit.id, name: hit.name, agent: hit.agent }));
  }
' "${BOT_LIST_JSON}" "${BOT_QUERY}")"

if [[ -z "${RESOLVED_JSON}" ]]; then
  echo "请在 Orca 左侧栏 Bots → 新建名为 '研读助手' 或 'research-reader' 的 Bot（Agent 选 ${BOT_AGENT}）后重新执行本脚本。" >&2
  exit 2
fi

RESOLVED_BOT_ID="$(node -e 'console.log(JSON.parse(process.argv[1]).id)' "${RESOLVED_JSON}")"
RESOLVED_BOT_NAME="$(node -e 'console.log(JSON.parse(process.argv[1]).name)' "${RESOLVED_JSON}")"
echo "已匹配 Bot：${RESOLVED_BOT_NAME} (id=${RESOLVED_BOT_ID})"

echo "==> [2/6] 定位 Bot 主目录并同步 SOUL.md..."
BOT_HOME_DIR="$(node -e '
  const fs = require("fs");
  const path = require("path");
  const root = process.argv[1];
  const targetId = process.argv[2];
  const targetName = process.argv[3];
  if (!fs.existsSync(root)) process.exit(0);
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const metaPath = path.join(dir, "bot.json");
    if (!fs.existsSync(metaPath)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      if (meta.id === targetId || meta.name === targetName) {
        process.stdout.write(dir);
        process.exit(0);
      }
    } catch {}
  }
' "${BOTS_ROOT}" "${RESOLVED_BOT_ID}" "${RESOLVED_BOT_NAME}")"

if [[ -z "${BOT_HOME_DIR}" ]]; then
  echo "错误：未在 ${BOTS_ROOT} 下找到 id=${RESOLVED_BOT_ID} / name=${RESOLVED_BOT_NAME} 的 bot.json 目录。" >&2
  exit 3
fi

SOUL_DST="${BOT_HOME_DIR}/SOUL.md"
if [[ -f "${SOUL_DST}" ]] && ! cmp -s "${SOUL_SRC}" "${SOUL_DST}"; then
  cp "${SOUL_DST}" "${SOUL_DST}.bak"
  echo "已备份旧 SOUL.md -> ${SOUL_DST}.bak"
fi
cp "${SOUL_SRC}" "${SOUL_DST}"
echo "已同步 SOUL.md -> ${SOUL_DST}"

echo "==> [3/6] 软链 4 个研读 Skills 到 ${BOT_HOME_DIR}/skills/..."
mkdir -p "${BOT_HOME_DIR}/skills"
for s in "${SKILLS[@]}"; do
  ln -sfn "${REPO_ROOT}/skills/${s}" "${BOT_HOME_DIR}/skills/${s}"
done

echo "==> [4/6] 检查并挂载专属 MCP Server '${MCP_NAME}'..."
TOOLS_JSON="$(orca bot tools --bot "${RESOLVED_BOT_NAME}" --json)"
MCP_EXISTS="$(node -e '
  const data = JSON.parse(process.argv[1]);
  const name = process.argv[2];
  const own = data?.result?.own ?? [];
  const hit = Array.isArray(own) && own.some((t) => t?.name === name || t?.id === name);
  process.stdout.write(hit ? "yes" : "no");
' "${TOOLS_JSON}" "${MCP_NAME}")"

if [[ "${MCP_EXISTS}" != "yes" ]]; then
  orca bot tools add "${MCP_CMD}" --name "${MCP_NAME}" --bot "${RESOLVED_BOT_NAME}" --json
else
  echo "MCP Server '${MCP_NAME}' 已在 own 列表中挂载，跳过。"
fi

echo "==> [5/6] 设置默认 Agent (${BOT_AGENT}) / Effort (${BOT_EFFORT})..."
SET_ARGS=(--bot "${RESOLVED_BOT_NAME}" --agent "${BOT_AGENT}" --effort "${BOT_EFFORT}")
if [[ -n "${BOT_MODEL}" ]]; then
  SET_ARGS+=(--model "${BOT_MODEL}")
fi
orca bot set "${SET_ARGS[@]}" --json

echo "==> [6/6] 检查并创建定时批量自动入库任务 '${AUTOMATION_NAME}'..."
AUTO_JSON="$(orca automations list --json)"
AUTO_EXISTS="$(node -e '
  const data = JSON.parse(process.argv[1]);
  const target = process.argv[2];
  const list = data?.result?.automations ?? data?.result?.items ?? [];
  const hit = Array.isArray(list) && list.some((a) => a?.name === target);
  process.stdout.write(hit ? "yes" : "no");
' "${AUTO_JSON}" "${AUTOMATION_NAME}")"

if [[ "${AUTO_EXISTS}" != "yes" ]]; then
  PRECHECK="node -e \"const fs=require('fs'),p='${INBOX_PATH}'; if(!fs.existsSync(p)) process.exit(1); const d=JSON.parse(fs.readFileSync(p,'utf8')); const items=Array.isArray(d)?d:(d.items||[]); process.exit(items.some(x=>!x.status||x.status==='queued')?0:1);\""
  PROMPT="先调用 research_get_config 读取当前 Vault 与默认模板；再读取 ${INBOX_PATH} 中 queued 条目；按 research-batch Skill 逐篇处理，所有落盘/三态更新必须调用 research_reader MCP 工具；遇 CONFLICT_EXTERNAL_EDIT 或敏感版权争议立即跳过并汇总待确认项；严禁调用 orca artifacts share；完成后输出简洁入库清单与失败原因。"
  orca automations create \
    --name "${AUTOMATION_NAME}" \
    --bot "${RESOLVED_BOT_NAME}" \
    --trigger daily --time 09:00 \
    --timezone Asia/Shanghai \
    --runs-in new \
    --results-to "${RESULTS_TO}" \
    --precheck "${PRECHECK}" \
    --prompt "${PROMPT}" \
    --json
else
  echo "自动化任务 '${AUTOMATION_NAME}' 已存在，跳过。"
fi

echo "==> 完成：Bot '${RESOLVED_BOT_NAME}' (${BOT_HOME_DIR}) 配置已全部就绪。"
