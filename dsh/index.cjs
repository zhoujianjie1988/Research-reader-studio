'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SECTION_NAME = 'research-reader-studio';
const SECTION_ORDER = 650;

const PROTOCOL_TEXT = [
  '## Research Reader Studio (Glass-Box Deep Research & Local Obsidian Vault)',
  '- Call `research_get_config` and `research_list_sources` first to discover active `vaultRoot`, `defaultDir`, `defaultTemplate`, `researchDepth`, `confirmBeforeSearch`, and ready retrieval sources across the 4 stages.',
  '- Follow the two-phase workflow: (0) Read & extract PDF/URL (`research_fetch_url` with SSRF protection + Jina/HTTP fallback) -> (1) Draft initial summary & dynamic query plan guided by the selected prompt blueprint -> (2) Expand retrieval via `research_search_openalex`, `research_search_arxiv`, enabled web/deep sources, and `research_search_vault` -> (3) Synthesize with an evidence trail table.',
  '- Include a concise 4-line Analysis Briefing Card at the top of analysis replies (prompt name/id@ver, summary focus, query directions, active/fallback sources).',
  '- Before writing a new reading note, use `research_search_vault` / `research_browse_vault` / `research_read_vault_file` to cross-reference existing Obsidian notes and create real `[[existing note]]` wikilinks.',
  '- Use `research_create_template`, `research_update_template`, `research_set_default_template`, `research_archive_template`, and `research_diff_templates` to manage prompt blueprints from chat (synced live with the Workbench).',
  '- Never mutate frontmatter on native (unmanaged) Obsidian notes unless the user explicitly asks to manage/adopt them.',
  '- For edits to managed articles, always run `research_propose_patch` (preview unified diff, check conflicts and protected user-notes section) before `research_apply_patch`.',
  '- Never hard-delete articles or drafts; only soft-archive via `research_archive_article`.',
  '- Never publish private drafts or notes externally (e.g. `orca artifacts share`).',
].join('\n');

function toTextResult(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

function loadToolsModule() {
  const toolsPath = path.join(__dirname, '..', 'mcp', 'tools.mjs');
  return import(pathToFileURL(toolsPath).href);
}

function buildConfigOptions(rawConfig) {
  const cfg = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const configPath =
    typeof cfg.configPath === 'string' && cfg.configPath.trim() ? cfg.configPath.trim() : undefined;
  const configOverrides = {};
  for (const key of [
    'vaultRoot',
    'defaultDir',
    'scanDirs',
    'draftsDir',
    'templatesDir',
    'coreDir',
    'inboxPath',
    'attachmentMode',
    'defaultTemplateId',
    'defaultTemplateVersion',
    'defaultAgent',
  ]) {
    if (cfg[key] !== undefined && cfg[key] !== '') {
      configOverrides[key] = cfg[key];
    }
  }
  return { configPath, configOverrides };
}

async function registerPluginAsync(ctx, rawConfig, state) {
  const logger = ctx && ctx.logger ? ctx.logger : console;
  const { TOOLS, handleToolCall } = await loadToolsModule();
  if (state && state.disposed) return [];

  const options = buildConfigOptions(rawConfig);
  const disposers = [];

  if (ctx && ctx.tools && typeof ctx.tools.register === 'function') {
    for (const tool of TOOLS) {
      const reg = {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
        output: {
          schema: {},
          render(_args, value) {
            return toTextResult(value);
          },
        },
        async execute(args) {
          return handleToolCall(tool.name, args || {}, options);
        },
      };
      const d = ctx.tools.register(reg);
      if (typeof d === 'function') disposers.push(d);
      else if (d && typeof d.dispose === 'function') disposers.push(() => d.dispose());
    }
  }

  if (ctx && ctx.systemPrompt && typeof ctx.systemPrompt.section === 'function') {
    const sd = ctx.systemPrompt.section({
      name: SECTION_NAME,
      order: SECTION_ORDER,
      text: PROTOCOL_TEXT,
    });
    if (typeof sd === 'function') disposers.push(sd);
    else if (sd && typeof sd.dispose === 'function') disposers.push(() => sd.dispose());
  }

  if (state) {
    state.disposers = disposers;
    if (state.disposed) {
      for (const dispose of disposers.splice(0)) {
        try {
          dispose();
        } catch (err) {
          if (logger && typeof logger.warn === 'function') {
            logger.warn(`research-reader-studio dispose error: ${err && err.message}`);
          }
        }
      }
    }
  }
  return disposers;
}

module.exports = {
  name: 'research-reader-studio',
  inject: ['tools', 'systemPrompt'],
  __test: {
    SECTION_NAME,
    PROTOCOL_TEXT,
    buildConfigOptions,
    registerPluginAsync,
  },

  apply(ctx, rawConfig) {
    const logger = ctx && ctx.logger ? ctx.logger : console;
    const state = { disposed: false, disposers: [] };

    const cleanup = () => {
      state.disposed = true;
      for (const dispose of state.disposers.splice(0)) {
        try {
          dispose();
        } catch (err) {
          if (logger && typeof logger.warn === 'function') {
            logger.warn(`research-reader-studio dispose error: ${err && err.message}`);
          }
        }
      }
    };

    if (ctx && typeof ctx.effect === 'function') {
      ctx.effect(() => cleanup, 'research-reader-studio: tools + systemPrompt');
    }

    void registerPluginAsync(ctx, rawConfig, state).catch((err) => {
      if (logger && typeof logger.warn === 'function') {
        logger.warn(`research-reader-studio init failed: ${err && err.message}`);
      }
    });

    return cleanup;
  },
};
