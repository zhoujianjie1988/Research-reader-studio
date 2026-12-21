# Changelog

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
