#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DIR,
  buildDefaultConfig,
  discoverObsidianVaults,
  expandHomePath,
  loadConfig,
  updateStorageConfig,
} from '../src/core/index.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SKILLS_SRC = path.join(REPO_ROOT, 'skills');
const MCP_SERVER_PATH = path.join(REPO_ROOT, 'mcp', 'server.mjs');
const ORCA_PLUGIN_DIR = REPO_ROOT;

const ALL_TARGETS = ['claude', 'codex', 'dsh', 'agy', 'orca'];
const BOOLEAN_FLAGS = new Set(['dry-run', 'force', 'json', 'help', 'copy']);

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    if (eq !== -1) {
      flags[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }
    const key = token.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      flags[key] = argv[i + 1];
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

function printHelp() {
  process.stdout.write(`Research Reader Studio — Cross-Agent Installer

Usage:
  node bin/install.mjs [options]

Options:
  --target <list>      Comma-separated targets: all,claude,codex,dsh,agy,orca (default: all)
  --vault <path>       Set Obsidian / Markdown vault root directory
  --default-dir <dir>  Set default vault-relative subdirectory (default: ${DEFAULT_DIR})
  --dsh-profile <name> DeepSeek Harness profile name (default: web)
  --home <dir>         Override user home directory (for isolated installs/tests)
  --copy               Copy skill folders instead of symlinking
  --dry-run            Preview actions without writing any files
  --force              Overwrite existing config fields with provided/discovered values
  --json               Emit structured JSON summary
  --help               Show this help
`);
}

function resolveTargets(raw) {
  const text = typeof raw === 'string' && raw.trim() ? raw.trim().toLowerCase() : 'all';
  if (text === 'all') return [...ALL_TARGETS];
  const requested = text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const resolved = [];
  for (const t of requested) {
    if (t === 'all') return [...ALL_TARGETS];
    if (t === 'antigravity') {
      if (!resolved.includes('agy')) resolved.push('agy');
    } else if (ALL_TARGETS.includes(t)) {
      if (!resolved.includes(t)) resolved.push(t);
    } else {
      throw new Error(`Unknown target "${t}". Allowed: all, ${ALL_TARGETS.join(', ')}`);
    }
  }
  return resolved;
}

function getConfigPathForHome(homeDir) {
  if (process.platform === 'win32' && homeDir === os.homedir()) {
    const appData = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'research-reader', 'config.json');
  }
  if (homeDir === os.homedir() && process.env.XDG_CONFIG_HOME) {
    return path.join(process.env.XDG_CONFIG_HOME, 'research-reader', 'config.json');
  }
  return path.join(homeDir, '.config', 'research-reader', 'config.json');
}

function listSkillDirs() {
  if (!fs.existsSync(SKILLS_SRC)) return [];
  return fs
    .readdirSync(SKILLS_SRC, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(SKILLS_SRC, entry.name, 'SKILL.md')))
    .map((entry) => entry.name)
    .sort();
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function installSkillsInto(destSkillsRoot, skillNames, { dryRun, copy }) {
  const actions = [];
  if (!dryRun) {
    fs.mkdirSync(destSkillsRoot, { recursive: true });
  }
  for (const name of skillNames) {
    const src = path.join(SKILLS_SRC, name);
    const dest = path.join(destSkillsRoot, name);
    let alreadyLinked = false;
    try {
      const stat = fs.lstatSync(dest);
      if (stat.isSymbolicLink()) {
        const target = path.resolve(path.dirname(dest), fs.readlinkSync(dest));
        if (target === path.resolve(src)) {
          alreadyLinked = true;
        }
      }
    } catch {
      // does not exist
    }

    if (alreadyLinked && !copy) {
      actions.push({ skill: name, dest, status: 'unchanged' });
      continue;
    }

    if (dryRun) {
      actions.push({ skill: name, dest, status: copy ? 'would-copy' : 'would-link' });
      continue;
    }

    if (fs.existsSync(dest) || isDanglingSymlink(dest)) {
      fs.rmSync(dest, { recursive: true, force: true });
    }
    if (copy) {
      copyDirRecursive(src, dest);
      actions.push({ skill: name, dest, status: 'copied' });
    } else {
      fs.symlinkSync(src, dest, 'dir');
      actions.push({ skill: name, dest, status: 'linked' });
    }
  }
  return actions;
}

function isDanglingSymlink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    printHelp();
    return;
  }

  const dryRun = Boolean(flags['dry-run']);
  const force = Boolean(flags.force);
  const copy = Boolean(flags.copy);
  const json = Boolean(flags.json);
  const homeDir = flags.home && flags.home !== true ? path.resolve(expandHomePath(String(flags.home))) : os.homedir();
  const dshProfile =
    flags['dsh-profile'] && flags['dsh-profile'] !== true ? String(flags['dsh-profile']).trim() : 'web';
  const targets = resolveTargets(flags.target);
  const skillNames = listSkillDirs();
  const discoveredVaults = discoverObsidianVaults();

  const configPath = getConfigPathForHome(homeDir);
  const explicitVault = flags.vault && flags.vault !== true ? path.resolve(expandHomePath(String(flags.vault))) : '';
  const explicitDefaultDir =
    flags['default-dir'] && flags['default-dir'] !== true ? String(flags['default-dir']).trim() : '';

  const configExisted = fs.existsSync(configPath);
  const userDataDir = path.join(homeDir, '.research-reader');
  let configResult = { path: configPath, status: 'unchanged', vaultRoot: '' };

  if (!configExisted || explicitVault || explicitDefaultDir || force) {
    const baseCfg = configExisted
      ? loadConfig(configPath)
      : {
          ...buildDefaultConfig(),
          draftsDir: path.join(userDataDir, 'drafts'),
          templatesDir: path.join(userDataDir, 'templates'),
          inboxPath: path.join(userDataDir, 'inbox.json'),
        };
    const nextVault = explicitVault || (configExisted && !force ? baseCfg.vaultRoot : discoveredVaults[0]?.path || baseCfg.vaultRoot);
    const patch = {
      vaultRoot: nextVault,
      defaultDir: explicitDefaultDir || baseCfg.defaultDir || DEFAULT_DIR,
    };
    if (dryRun) {
      configResult = {
        path: configPath,
        status: configExisted ? 'would-update' : 'would-create',
        vaultRoot: patch.vaultRoot,
        defaultDir: patch.defaultDir,
      };
    } else {
      const saved = updateStorageConfig(baseCfg, patch, { configPath, createVaultIfMissing: false });
      configResult = {
        path: saved.configPath,
        status: configExisted ? 'updated' : 'created',
        vaultRoot: saved.config.vaultRoot,
        defaultDir: saved.config.defaultDir,
        vaultExists: saved.vaultExists,
      };
    }
  } else {
    const existing = loadConfig(configPath);
    configResult = {
      path: configPath,
      status: 'unchanged',
      vaultRoot: existing.vaultRoot,
      defaultDir: existing.defaultDir,
    };
  }

  const targetReports = {};

  for (const target of targets) {
    if (target === 'claude') {
      const skillsDir = path.join(homeDir, '.claude', 'skills');
      const skills = installSkillsInto(skillsDir, skillNames, { dryRun, copy });
      targetReports.claude = {
        skillsDir,
        skills,
        pluginManifest: path.join(REPO_ROOT, '.claude-plugin', 'plugin.json'),
        nextSteps: [
          `claude mcp add research_reader -- node "${MCP_SERVER_PATH}"`,
          `# Or load as a Claude Code plugin directory: ${REPO_ROOT}`,
        ],
      };
    } else if (target === 'codex') {
      const skillsDir = path.join(homeDir, '.codex', 'skills');
      const skills = installSkillsInto(skillsDir, skillNames, { dryRun, copy });
      targetReports.codex = {
        skillsDir,
        skills,
        pluginManifest: path.join(REPO_ROOT, '.codex-plugin', 'plugin.json'),
        mcpTomlSnippet: `[mcp_servers.research_reader]\ncommand = "node"\nargs = ["${MCP_SERVER_PATH}"]`,
      };
    } else if (target === 'dsh') {
      const skillsDir = path.join(homeDir, '.dsh', 'skills');
      const skills = installSkillsInto(skillsDir, skillNames, { dryRun, copy });
      const profileDir = path.join(homeDir, '.dsh', 'profiles', dshProfile);
      targetReports.dsh = {
        skillsDir,
        skills,
        profileDir,
        profileExists: fs.existsSync(profileDir),
        bundleEntry: path.join(REPO_ROOT, 'dsh', 'index.cjs'),
        cordisPatch: path.join(REPO_ROOT, 'cordis.patch.yml'),
        nextSteps: [
          `dsh plugin --profile ${dshProfile} add "${REPO_ROOT}"`,
          `# After adding, restart dsh web; all 39 research_* tools and protocol prompt register automatically.`,
        ],
      };
    } else if (target === 'agy') {
      const geminiSkillsDir = path.join(homeDir, '.gemini', 'config', 'skills');
      const agentsSkillsDir = path.join(homeDir, '.agents', 'skills');
      targetReports.agy = {
        skillsDirs: [
          { dir: geminiSkillsDir, skills: installSkillsInto(geminiSkillsDir, skillNames, { dryRun, copy }) },
          { dir: agentsSkillsDir, skills: installSkillsInto(agentsSkillsDir, skillNames, { dryRun, copy }) },
        ],
        mcpServer: MCP_SERVER_PATH,
      };
    } else if (target === 'orca') {
      targetReports.orca = {
        pluginDir: ORCA_PLUGIN_DIR,
        nextSteps: [
          `orca plugin dev load "${ORCA_PLUGIN_DIR}" --json`,
          `bash "${path.join(REPO_ROOT, 'bin', 'setup-bot.sh')}"`,
        ],
      };
    }
  }

  const summary = {
    ok: true,
    dryRun,
    repoRoot: REPO_ROOT,
    homeDir,
    targets,
    discoveredVaults,
    config: configResult,
    skillsCount: skillNames.length,
    reports: targetReports,
  };

  if (json) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
    return;
  }

  process.stdout.write(`\nResearch Reader Studio Installer (${dryRun ? 'DRY RUN' : 'APPLIED'})\n`);
  process.stdout.write(`Config: ${configResult.path} (${configResult.status}) -> vaultRoot=${configResult.vaultRoot}\n`);
  process.stdout.write(`Skills (${skillNames.length}): ${skillNames.join(', ')}\n`);
  for (const [name, info] of Object.entries(targetReports)) {
    process.stdout.write(`\n[${name}]\n`);
    if (info.skillsDir) process.stdout.write(`  Skills dir: ${info.skillsDir}\n`);
    if (Array.isArray(info.nextSteps)) {
      for (const step of info.nextSteps) process.stdout.write(`  Next: ${step}\n`);
    }
    if (info.mcpTomlSnippet) {
      process.stdout.write(`  Codex MCP snippet (~/.codex/config.toml):\n    ${info.mcpTomlSnippet.replace(/\n/g, '\n    ')}\n`);
    }
  }
  process.stdout.write('\n');
}

main();
