# Architecture Overview

**Research Reader Studio** is a local-first research workbench anchored on an Obsidian / Markdown Vault as the single source of truth (SSOT).

## Core Layers

1. **Zero-dependency Core Engine (`src/core/`)**
   - Lossless flat YAML Frontmatter parser/updater preserving body bytes.
   - Orthogonal tri-state model: `ingested` (`false` | `true`), `read_status` (`unread` | `reading` | `read`), and `review_status` (`pending` | `reviewed` | `needs_revision`).
   - Deterministic SHA-256 conflict detection (`CONFLICT_EXTERNAL_EDIT`) and protected `<!-- USER_NOTES_START -->...<!-- USER_NOTES_END -->` zone enforcement.
   - Sandbox path validation blocking traversal, absolute escape, and escaping symlinks.
   - Directory-level write/read-only ACL (`writableDirs` + `requireConfirmOnWrite`, defaulting to `defaultDir` only, blocking `.obsidian`/`.trash`/`.git`) with atomic sync to `obsidian-guard/policy.json` (`syncObsidianGuardPolicy`).
   - Offline Markdown / MathML / dual-theme Mermaid SVG chat visual renderer (`src/core/chat_visual.mjs`), including mobile workbench directory permission controls.
   - Versioned template management with Copy-on-Write protection for bundled blueprints (`kit/templates/`).
   - Isolated local secrets store (`~/.config/research-reader/secrets.json`, mode `0600`).

2. **Tooling Surface (`mcp/`, `bin/`, `dsh/`)**
   - `mcp/server.mjs` + `mcp/tools.mjs`: stdio JSON-RPC 2.0 MCP server (supports `Content-Length` and NDJSON framing) exposing **39** deterministic tools.
   - `bin/research-cli.mjs`: CLI mirror of core operations.
   - `bin/install.mjs`: Cross-agent installer for Claude Code, Codex, DeepSeek Harness (`dsh`), Antigravity, and Orca.
   - `dsh/index.cjs` + `cordis.patch.yml`: DeepSeek Harness plugin entrypoint registering the same 39 tools and protocol prompt.

3. **Orca UI Layer (`src/worker.ts`, `src/workbench/`, `src/editor/`)**
   - `workbench` panel: manages library/drafts, Obsidian Vault path & directory permissions (`dirs.toggleWritable`, `config.setRequireConfirm`) across desktop and touch-optimized mobile layouts, templates, and speed-first retrieval sources.
   - `review-editor` custom editor: unified Markdown review & source view with inline editing, unified diff approval, and `editor.notifyFocused` active-context sync.
   - Transparent `.research-bridge/` sync (gitignored) keeps Vault notes and bundled templates editable without mutating workspace layout.

4. **Speed-First Layered Retrieval (`src/core/sources.mjs`)**
   - **Native agent capabilities** (always enabled, zero plugin polling overhead): host web search (Google / web), local PDF & multimodal chart reading, and URL extraction with local HTML→Markdown fallback (SSRF-guarded).
   - **Specialized keyless sources**: `local_vault` (always on, local millisecond reads), plus `openalex`, `arxiv`, and `github_public` (defaulting to `deep_only` so standard runs stay fast).

5. **Security & Privacy Invariants**
   - No `orca artifacts share` or public external links anywhere in workflows.
   - External web search queries strip private identifiers and local paths before lookup.
   - Native Obsidian notes outside allowlisted `writableDirs` remain strictly read-only; writes within `writableDirs` honor the `requireConfirmOnWrite` human confirmation gate and stay synced with external `PreToolUse` guard hooks (`policy.json`).
   - Articles and drafts are soft-archived (`archived: true`), never hard-deleted.
