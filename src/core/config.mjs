import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
export const DEFAULT_DIR = 'orca_文章解读';

export function expandHomePath(inputPath) {
  if (typeof inputPath !== 'string') return '';
  const trimmed = inputPath.trim();
  if (!trimmed) return '';
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function getUserConfigDir() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'research-reader');
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdg, 'research-reader');
}

export function getUserConfigPath() {
  return path.join(getUserConfigDir(), 'config.json');
}

export function getUserDataDir() {
  return path.join(os.homedir(), '.research-reader');
}

export function getBundledKitDir() {
  const pluginKit = path.join(PLUGIN_ROOT, 'kit');
  if (fs.existsSync(pluginKit)) return pluginKit;
  return path.join(REPO_ROOT, 'kit');
}

function getObsidianRegistryPath() {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'obsidian', 'obsidian.json');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'obsidian', 'obsidian.json');
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdg, 'obsidian', 'obsidian.json');
}

export function discoverObsidianVaults() {
  const regPath = getObsidianRegistryPath();
  if (!fs.existsSync(regPath)) return [];
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  } catch {
    return [];
  }
  const vaultsObj = parsed && typeof parsed.vaults === 'object' ? parsed.vaults : null;
  if (!vaultsObj) return [];

  const results = [];
  for (const [id, entry] of Object.entries(vaultsObj)) {
    if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string') continue;
    const absPath = path.resolve(expandHomePath(entry.path));
    try {
      if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) continue;
    } catch {
      continue;
    }
    results.push({
      id,
      name: path.basename(absPath) || absPath,
      path: absPath,
      open: Boolean(entry.open),
      ts: Number(entry.ts || 0),
    });
  }

  results.sort((a, b) => {
    if (a.open !== b.open) return a.open ? -1 : 1;
    if (b.ts !== a.ts) return b.ts - a.ts;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
  return results;
}

export function resolveDefaultConfigPath() {
  if (process.env.RESEARCH_READER_CONFIG && process.env.RESEARCH_READER_CONFIG.trim()) {
    return path.resolve(expandHomePath(process.env.RESEARCH_READER_CONFIG));
  }
  const userCfg = getUserConfigPath();
  if (fs.existsSync(userCfg)) {
    return userCfg;
  }
  const legacyCfg = path.join(REPO_ROOT, 'config', 'research-reader.config.json');
  if (fs.existsSync(legacyCfg)) {
    try {
      const raw = fs.readFileSync(legacyCfg, 'utf8');
      const parsed = raw.trim() ? JSON.parse(raw) : null;
      if (parsed && typeof parsed.vaultRoot === 'string' && parsed.vaultRoot.trim()) {
        return legacyCfg;
      }
    } catch {
      // ignore invalid legacy config
    }
  }
  return userCfg;
}

export const USER_CONFIG_PATH = getUserConfigPath();
export const DEFAULT_CONFIG_PATH = resolveDefaultConfigPath();
export const DEFAULT_VAULT_ROOT =
  discoverObsidianVaults()[0]?.path || path.join(os.homedir(), 'Documents', 'ResearchVault');

const IGNORED_DIR_NAMES = new Set(['.obsidian', '.trash', '.git', 'node_modules', 'assets']);
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const ILLEGAL_SEGMENT_CHARS_RE = /[<>:"|?*\x00-\x1f]/;

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function resolveRealNearest(absPath, depth = 0) {
  if (depth > 32) {
    throw makeError('PATH_OUTSIDE_SANDBOX', `Too many symlink indirections: ${absPath}`);
  }
  const normalized = path.resolve(absPath);
  const parts = [];
  let cursor = normalized;

  while (true) {
    let stat;
    try {
      stat = fs.lstatSync(cursor);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        const parent = path.dirname(cursor);
        if (parent === cursor) {
          return normalized;
        }
        parts.unshift(path.basename(cursor));
        cursor = parent;
        continue;
      }
      throw err;
    }

    if (stat.isSymbolicLink()) {
      try {
        const real = fs.realpathSync(cursor);
        return parts.length ? path.join(real, ...parts) : real;
      } catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ELOOP')) {
          const linkTarget = fs.readlinkSync(cursor);
          const resolvedTarget = path.resolve(path.dirname(cursor), linkTarget);
          const realTarget = resolveRealNearest(resolvedTarget, depth + 1);
          return parts.length ? path.join(realTarget, ...parts) : realTarget;
        }
        throw err;
      }
    }

    const real = fs.realpathSync(cursor);
    return parts.length ? path.join(real, ...parts) : real;
  }
}

function isSubpathOrEqual(targetPath, rootPath) {
  if (targetPath === rootPath) return true;
  const prefix = rootPath.endsWith(path.sep) ? rootPath : rootPath + path.sep;
  return targetPath.startsWith(prefix);
}

export function assertWithinRoot(targetPath, allowedRoots) {
  if (typeof targetPath !== 'string' || !targetPath.length || targetPath.includes('\0')) {
    throw makeError('PATH_OUTSIDE_SANDBOX', `Invalid path: ${String(targetPath)}`);
  }
  const roots = (Array.isArray(allowedRoots) ? allowedRoots : [allowedRoots]).filter(
    (r) => typeof r === 'string' && r.length > 0
  );
  if (roots.length === 0) {
    throw makeError('PATH_OUTSIDE_SANDBOX', 'No allowed roots configured');
  }

  const resolvedTarget = path.resolve(targetPath);
  const realTarget = resolveRealNearest(resolvedTarget);

  for (const root of roots) {
    const resolvedRoot = path.resolve(root);
    const realRoot = resolveRealNearest(resolvedRoot);
    if (isSubpathOrEqual(realTarget, realRoot)) {
      return realTarget;
    }
  }

  throw makeError(
    'PATH_OUTSIDE_SANDBOX',
    `Path "${targetPath}" escapes allowed roots: ${roots.join(', ')}`
  );
}

export function normalizeRelDir(relDir) {
  if (typeof relDir !== 'string') {
    throw makeError('PATH_OUTSIDE_SANDBOX', 'Relative directory must be a string');
  }
  const trimmed = relDir.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw makeError('PATH_OUTSIDE_SANDBOX', `Invalid relative directory: "${relDir}"`);
  }
  if (
    path.isAbsolute(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^[a-zA-Z]:/.test(trimmed)
  ) {
    throw makeError('PATH_OUTSIDE_SANDBOX', `Absolute paths are not allowed: "${relDir}"`);
  }

  const rawSegments = trimmed.split(/[\\/]+/).filter(Boolean);
  if (rawSegments.length === 0) {
    throw makeError('PATH_OUTSIDE_SANDBOX', `Empty relative directory: "${relDir}"`);
  }

  const cleanSegments = [];
  for (const seg of rawSegments) {
    if (seg === '.' || seg === '..') {
      throw makeError('PATH_OUTSIDE_SANDBOX', `Path traversal segment "${seg}" is not allowed: "${relDir}"`);
    }
    if (ILLEGAL_SEGMENT_CHARS_RE.test(seg)) {
      throw makeError('PATH_OUTSIDE_SANDBOX', `Illegal characters in directory segment "${seg}"`);
    }
    if (seg.endsWith('.') || seg.endsWith(' ')) {
      throw makeError('PATH_OUTSIDE_SANDBOX', `Directory segment cannot end with dot or space: "${seg}"`);
    }
    if (WINDOWS_RESERVED_RE.test(seg)) {
      throw makeError('PATH_OUTSIDE_SANDBOX', `Reserved directory name "${seg}" is not allowed`);
    }
    cleanSegments.push(seg);
  }

  return cleanSegments.join('/');
}

function getConfigBaseDir(configPath) {
  if (!configPath) return REPO_ROOT;
  const resolved = path.resolve(configPath);
  const dir = path.dirname(resolved);
  return path.basename(dir) === 'config' ? path.dirname(dir) : dir;
}

function resolveMaybeRelative(value, baseDir, fallback) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const expanded = expandHomePath(value.trim());
  return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(baseDir, expanded);
}

function dedupeScanDirs(scanDirs, defaultDir) {
  const seen = new Set();
  const result = [];
  for (const entry of [defaultDir, ...(Array.isArray(scanDirs) ? scanDirs : [])]) {
    if (typeof entry !== 'string' || !entry.trim()) continue;
    const normalized = normalizeRelDir(entry);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

const FORBIDDEN_TOP_DIRS = new Set(['.obsidian', '.trash', '.git']);

function isForbiddenRelDir(relDir) {
  const norm = String(relDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const top = norm.split('/')[0] || '';
  return FORBIDDEN_TOP_DIRS.has(top);
}

function dedupeWritableDirs(writableDirs, fallbackDefaultDir) {
  const source = Array.isArray(writableDirs)
    ? writableDirs
    : fallbackDefaultDir
      ? [fallbackDefaultDir]
      : [];
  const seen = new Set();
  const result = [];
  for (const entry of source) {
    if (typeof entry !== 'string' || !entry.trim()) continue;
    let normalized;
    try {
      normalized = normalizeRelDir(entry);
    } catch {
      continue;
    }
    if (isForbiddenRelDir(normalized)) continue;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

export function getObsidianGuardPolicyPath() {
  if (process.env.OBSIDIAN_GUARD_POLICY) {
    return path.resolve(expandHomePath(process.env.OBSIDIAN_GUARD_POLICY));
  }
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'obsidian-guard', 'policy.json');
}

export function normalizeWorkspaceHost(raw = {}, fallback = {}) {
  const base = fallback && typeof fallback === 'object' ? fallback : {};
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = src.mode === 'remote' ? 'remote' : src.mode === 'local' ? 'local' : base.mode === 'remote' ? 'remote' : 'local';
  const rawPort = src.port !== undefined ? Number(src.port) : Number(base.port);
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 22;
  const host = String(src.host !== undefined ? src.host : base.host || '127.0.0.1').trim() || '127.0.0.1';
  const user = String(src.user !== undefined ? src.user : base.user || '').trim();
  const remotePath = String(src.remotePath !== undefined ? src.remotePath : base.remotePath || '').trim();
  return { mode, host, port, user, remotePath };
}

export function normalizeSyncConfigShape(raw = {}, fallback = {}) {
  const base = fallback && typeof fallback === 'object' ? fallback : {};
  const src = raw && typeof raw === 'object' ? raw : {};
  const validDirs = new Set(['push', 'pull', 'bidirectional']);
  const direction = validDirs.has(src.direction)
    ? src.direction
    : validDirs.has(base.direction)
      ? base.direction
      : 'push';
  const rawPort = src.remotePort !== undefined ? Number(src.remotePort) : Number(base.remotePort);
  const remotePort = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 22;
  const rawInterval = src.intervalMinutes !== undefined ? Number(src.intervalMinutes) : Number(base.intervalMinutes);
  const intervalMinutes = Number.isFinite(rawInterval) && rawInterval >= 0 ? Math.floor(rawInterval) : 0;
  const authType = src.authType === 'key' ? 'key' : src.authType === 'password' ? 'password' : base.authType || 'password';
  const secretKey =
    typeof src.secretKey === 'string' && /^[A-Z][A-Z0-9_]*$/.test(src.secretKey.trim())
      ? src.secretKey.trim()
      : base.secretKey || 'SYNC_SSH_PASSWORD';
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : Boolean(base.enabled),
    direction,
    intervalMinutes,
    remoteHost: String(src.remoteHost !== undefined ? src.remoteHost : base.remoteHost || '').trim(),
    remotePort,
    remoteUser: String(src.remoteUser !== undefined ? src.remoteUser : base.remoteUser || 'root').trim() || 'root',
    remotePath: String(src.remotePath !== undefined ? src.remotePath : base.remotePath || '').trim(),
    authType,
    secretKey,
    deleteExtra: typeof src.deleteExtra === 'boolean' ? src.deleteExtra : Boolean(base.deleteExtra),
    lastSyncAt: String(src.lastSyncAt !== undefined ? src.lastSyncAt : base.lastSyncAt || ''),
    lastSyncStatus: String(src.lastSyncStatus !== undefined ? src.lastSyncStatus : base.lastSyncStatus || ''),
    lastSyncMessage: String(src.lastSyncMessage !== undefined ? src.lastSyncMessage : base.lastSyncMessage || ''),
  };
}

export function detectOuterObsidianRoot(workspaceRoot, explicitOuter = '') {
  if (typeof explicitOuter === 'string' && explicitOuter.trim()) {
    return path.resolve(expandHomePath(explicitOuter.trim()));
  }
  const absWs = workspaceRoot ? path.resolve(expandHomePath(workspaceRoot)) : '';
  if (!absWs) return '';
  // Walk up to find an ancestor directory containing `.obsidian`
  let cur = path.dirname(absWs);
  for (let i = 0; i < 6; i += 1) {
    if (!cur || cur === path.dirname(cur)) break;
    try {
      if (fs.existsSync(path.join(cur, '.obsidian'))) {
        return cur;
      }
    } catch {
      // ignore
    }
    cur = path.dirname(cur);
  }
  // Fallback: check discovered vaults that contain workspaceRoot
  const discovered = discoverObsidianVaults();
  for (const v of discovered) {
    const vp = path.resolve(v.path);
    if (absWs === vp || absWs.startsWith(vp + path.sep)) return vp;
  }
  return '';
}

export function isDirWritable(config, relDir) {
  if (typeof relDir !== 'string' || !relDir.trim()) return false;
  let normalized;
  try {
    normalized = normalizeRelDir(relDir);
  } catch {
    return false;
  }
  if (isForbiddenRelDir(normalized)) return false;
  const writableList = dedupeWritableDirs(config?.writableDirs, config?.defaultDir || DEFAULT_DIR);
  return writableList.some((w) => normalized === w || normalized.startsWith(`${w}/`));
}

export function syncObsidianGuardPolicy(config, { policyPath } = {}) {
  // Never mutate user's real guard policy during automated test runs unless explicitly requested
  if (process.env.NODE_TEST_CONTEXT && !policyPath && !process.env.OBSIDIAN_GUARD_POLICY) {
    return { synced: false, skipped: true, policyPath: getObsidianGuardPolicyPath() };
  }
  const target = policyPath ? path.resolve(expandHomePath(policyPath)) : getObsidianGuardPolicyPath();
  const workspaceRoot = path.resolve(expandHomePath(config?.vaultRoot || DEFAULT_VAULT_ROOT));
  const outerVaultRoot = detectOuterObsidianRoot(workspaceRoot, config?.outerVaultRoot || '') || workspaceRoot;
  const wsHost = normalizeWorkspaceHost(config?.workspaceHost);
  const writableDirs = dedupeWritableDirs(config?.writableDirs, config?.defaultDir || DEFAULT_DIR);
  const payload = {
    workspaceRoot,
    workspaceMode: wsHost.mode,
    vaultRoot: outerVaultRoot,
    requireWorkspaceConfirm: config?.requireConfirmOnWrite !== false,
    requireOuterDoubleConfirm: true,
    // Legacy compatibility fields
    writableDirs,
    requireHumanConfirm: config?.requireConfirmOnWrite !== false,
    updatedAt: new Date().toISOString(),
    syncedFrom: 'research-reader-studio',
  };
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmpPath = path.join(
      path.dirname(target),
      `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`
    );
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, target);
    return { synced: true, policyPath: target, policy: payload };
  } catch (err) {
    return { synced: false, policyPath: target, error: err instanceof Error ? err.message : String(err) };
  }
}

export function buildDefaultConfig() {
  const discovered = discoverObsidianVaults();
  const dataDir = getUserDataDir();
  const kitDir = getBundledKitDir();
  return {
    vaultRoot: discovered[0]?.path || path.join(os.homedir(), 'Documents', 'ResearchVault'),
    workspaceHost: normalizeWorkspaceHost(),
    syncConfig: normalizeSyncConfigShape(),
    defaultDir: DEFAULT_DIR,
    scanDirs: [DEFAULT_DIR],
    writableDirs: [DEFAULT_DIR],
    requireConfirmOnWrite: true,
    draftsDir: path.join(dataDir, 'drafts'),
    templatesDir: path.join(dataDir, 'templates'),
    coreDir: path.join(kitDir, 'core'),
    inboxPath: path.join(dataDir, 'inbox.json'),
    attachmentMode: 'relative',
    archiveDirName: '_archive',
    defaultTemplateId: 'cross-insight',
    defaultTemplateVersion: '',
    confirmTemplateBeforeRun: true,
    defaultAgent: 'auto',
  };
}

function parseTemplateSpec(rawId, rawVersion) {
  const idText = typeof rawId === 'string' ? rawId.trim() : '';
  const verText = typeof rawVersion === 'string' ? rawVersion.trim() : '';
  if (!idText) {
    return { templateId: '', templateVersion: verText };
  }
  const atIdx = idText.indexOf('@');
  if (atIdx > 0) {
    return {
      templateId: idText.slice(0, atIdx).trim(),
      templateVersion: verText || idText.slice(atIdx + 1).trim(),
    };
  }
  return { templateId: idText, templateVersion: verText };
}

function stripEmptyStringFields(obj) {
  if (!obj || typeof obj !== 'object') return {};
  const cleaned = {};
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === 'string' && !val.trim()) continue;
    if (val === undefined) continue;
    cleaned[key] = val;
  }
  return cleaned;
}

export function loadConfig(configPath, overrides = {}) {
  const resolvedConfigPath = configPath ? path.resolve(expandHomePath(configPath)) : resolveDefaultConfigPath();
  const baseDir = getConfigBaseDir(resolvedConfigPath);
  let fileConfig = {};

  if (resolvedConfigPath && fs.existsSync(resolvedConfigPath)) {
    const raw = fs.readFileSync(resolvedConfigPath, 'utf8');
    fileConfig = raw.trim() ? JSON.parse(raw) : {};
  }

  const defaults = buildDefaultConfig();
  const cleanFile = stripEmptyStringFields(fileConfig);
  const cleanOverrides = stripEmptyStringFields(overrides);
  const merged = {
    ...defaults,
    ...cleanFile,
    ...cleanOverrides,
  };

  const defaultDir = normalizeRelDir(
    typeof merged.defaultDir === 'string' && merged.defaultDir.trim() ? merged.defaultDir : DEFAULT_DIR
  );
  const rawScanDirs = Array.isArray(overrides?.scanDirs) && overrides.scanDirs.length > 0
    ? overrides.scanDirs
    : Array.isArray(fileConfig.scanDirs) && fileConfig.scanDirs.length > 0
      ? fileConfig.scanDirs
      : defaults.scanDirs;
  const scanDirs = dedupeScanDirs(rawScanDirs, defaultDir);
  const rawWritableDirs = Array.isArray(overrides?.writableDirs)
    ? overrides.writableDirs
    : Array.isArray(fileConfig.writableDirs)
      ? fileConfig.writableDirs
      : undefined;
  const writableDirs = dedupeWritableDirs(rawWritableDirs, defaultDir);
  const requireConfirmOnWrite =
    typeof merged.requireConfirmOnWrite === 'boolean' ? merged.requireConfirmOnWrite : true;
  const attachmentMode = merged.attachmentMode === 'vault-wiki' ? 'vault-wiki' : 'relative';
  const archiveDirName = normalizeRelDir(
    typeof merged.archiveDirName === 'string' && merged.archiveDirName.trim()
      ? merged.archiveDirName
      : '_archive'
  );

  const rawTemplateSpec = parseTemplateSpec(
    typeof merged.defaultTemplateId === 'string' && merged.defaultTemplateId.trim()
      ? merged.defaultTemplateId
      : typeof merged.defaultTemplate === 'string' && merged.defaultTemplate.trim()
        ? merged.defaultTemplate
        : defaults.defaultTemplateId,
    typeof overrides?.defaultTemplateVersion === 'string'
      ? overrides.defaultTemplateVersion
      : typeof fileConfig.defaultTemplateVersion === 'string'
        ? fileConfig.defaultTemplateVersion
        : ''
  );
  const resolvedDefaultTemplate = rawTemplateSpec.templateId || defaults.defaultTemplateId;
  const resolvedDefaultTemplateVersion = rawTemplateSpec.templateVersion || '';
  const allowedAgents = new Set(['auto', 'codex', 'claude', 'dsh', 'antigravity']);
  const rawAgent = typeof merged.defaultAgent === 'string' ? merged.defaultAgent.trim() : 'auto';
  const defaultAgent = allowedAgents.has(rawAgent) ? rawAgent : 'auto';

  const workspaceHost = normalizeWorkspaceHost(overrides?.workspaceHost, fileConfig.workspaceHost);
  const syncConfig = normalizeSyncConfigShape(overrides?.syncConfig, fileConfig.syncConfig);

  return {
    ...fileConfig,
    ...cleanOverrides,
    vaultRoot: resolveMaybeRelative(merged.vaultRoot, baseDir, defaults.vaultRoot),
    workspaceHost,
    syncConfig,
    defaultDir,
    scanDirs,
    writableDirs,
    requireConfirmOnWrite,
    draftsDir: resolveMaybeRelative(merged.draftsDir, baseDir, defaults.draftsDir),
    templatesDir: resolveMaybeRelative(merged.templatesDir, baseDir, defaults.templatesDir),
    coreDir: resolveMaybeRelative(merged.coreDir, baseDir, defaults.coreDir),
    inboxPath: resolveMaybeRelative(merged.inboxPath, baseDir, defaults.inboxPath),
    attachmentMode,
    archiveDirName,
    defaultTemplateId: resolvedDefaultTemplate,
    defaultTemplate: resolvedDefaultTemplate,
    defaultTemplateVersion: resolvedDefaultTemplateVersion,
    confirmTemplateBeforeRun:
      typeof merged.confirmTemplateBeforeRun === 'boolean' ? merged.confirmTemplateBeforeRun : true,
    defaultAgent,
  };
}

export function saveConfig(configPath, nextConfig) {
  const target = path.resolve(expandHomePath(configPath || getUserConfigPath()));
  const defaults = buildDefaultConfig();
  const defaultDir = normalizeRelDir(
    typeof nextConfig.defaultDir === 'string' && nextConfig.defaultDir.trim()
      ? nextConfig.defaultDir
      : DEFAULT_DIR
  );
  const parsedSpec = parseTemplateSpec(
    nextConfig.defaultTemplateId || nextConfig.defaultTemplate || 'cross-insight',
    nextConfig.defaultTemplateVersion || ''
  );
  const resolvedDefaultTemplate = parsedSpec.templateId || 'cross-insight';
  const resolvedDefaultTemplateVersion = parsedSpec.templateVersion || '';
  const allowedAgents = new Set(['auto', 'codex', 'claude', 'dsh', 'antigravity']);
  const rawAgent = typeof nextConfig.defaultAgent === 'string' ? nextConfig.defaultAgent.trim() : 'auto';
  const defaultAgent = allowedAgents.has(rawAgent) ? rawAgent : 'auto';

  const serializable = {
    ...nextConfig,
    vaultRoot: path.resolve(expandHomePath(nextConfig.vaultRoot || defaults.vaultRoot)),
    workspaceHost: normalizeWorkspaceHost(nextConfig.workspaceHost),
    syncConfig: normalizeSyncConfigShape(nextConfig.syncConfig),
    defaultDir,
    scanDirs: dedupeScanDirs(nextConfig.scanDirs, defaultDir),
    writableDirs: dedupeWritableDirs(nextConfig.writableDirs, defaultDir),
    requireConfirmOnWrite:
      typeof nextConfig.requireConfirmOnWrite === 'boolean'
        ? nextConfig.requireConfirmOnWrite
        : true,
    draftsDir: path.resolve(expandHomePath(nextConfig.draftsDir || defaults.draftsDir)),
    templatesDir: path.resolve(expandHomePath(nextConfig.templatesDir || defaults.templatesDir)),
    coreDir: path.resolve(expandHomePath(nextConfig.coreDir || defaults.coreDir)),
    inboxPath: path.resolve(expandHomePath(nextConfig.inboxPath || defaults.inboxPath)),
    attachmentMode: nextConfig.attachmentMode === 'vault-wiki' ? 'vault-wiki' : 'relative',
    archiveDirName: normalizeRelDir(
      typeof nextConfig.archiveDirName === 'string' && nextConfig.archiveDirName.trim()
        ? nextConfig.archiveDirName
        : '_archive'
    ),
    defaultTemplateId: resolvedDefaultTemplate,
    defaultTemplate: resolvedDefaultTemplate,
    defaultTemplateVersion: resolvedDefaultTemplateVersion,
    confirmTemplateBeforeRun:
      typeof nextConfig.confirmTemplateBeforeRun === 'boolean'
        ? nextConfig.confirmTemplateBeforeRun
        : true,
    defaultAgent,
  };

  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmpPath = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`
  );
  fs.writeFileSync(tmpPath, JSON.stringify(serializable, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, target);
  syncObsidianGuardPolicy(serializable);
  return serializable;
}

export function updateStorageConfig(
  config,
  patch = {},
  { configPath, createVaultIfMissing = false } = {}
) {
  const targetConfigPath = configPath ? path.resolve(expandHomePath(configPath)) : getUserConfigPath();
  const base = config ? { ...config } : buildDefaultConfig();

  const prevVault = path.resolve(expandHomePath(base.vaultRoot || buildDefaultConfig().vaultRoot));
  let nextVault = prevVault;
  if (typeof patch.vaultRoot === 'string') {
    const expanded = expandHomePath(patch.vaultRoot);
    if (!expanded) {
      throw makeError('INVALID_VAULT_ROOT', 'Vault 根目录不能为空');
    }
    nextVault = path.resolve(expanded);
    if (!fs.existsSync(nextVault)) {
      if (createVaultIfMissing) {
        fs.mkdirSync(nextVault, { recursive: true });
      }
    } else if (!fs.statSync(nextVault).isDirectory()) {
      throw makeError('INVALID_VAULT_ROOT', `指定路径不是目录：${nextVault}`);
    }
  }

  const nextDefaultDir =
    typeof patch.defaultDir === 'string' && patch.defaultDir.trim()
      ? normalizeRelDir(patch.defaultDir)
      : normalizeRelDir(base.defaultDir || DEFAULT_DIR);

  const vaultChanged = nextVault !== prevVault;
  const nextScanDirs = Array.isArray(patch.scanDirs)
    ? dedupeScanDirs(patch.scanDirs, nextDefaultDir)
    : vaultChanged
      ? [nextDefaultDir]
      : dedupeScanDirs(base.scanDirs, nextDefaultDir);
  const nextWritableDirs = Array.isArray(patch.writableDirs)
    ? dedupeWritableDirs(patch.writableDirs, nextDefaultDir)
    : vaultChanged
      ? [nextDefaultDir]
      : dedupeWritableDirs(
          Array.isArray(base.writableDirs)
            ? (patch.defaultDir && !base.writableDirs.includes(nextDefaultDir)
                ? [...base.writableDirs, nextDefaultDir]
                : base.writableDirs)
            : undefined,
          nextDefaultDir
        );
  const nextRequireConfirmOnWrite =
    typeof patch.requireConfirmOnWrite === 'boolean'
      ? patch.requireConfirmOnWrite
      : typeof base.requireConfirmOnWrite === 'boolean'
        ? base.requireConfirmOnWrite
        : true;

  const nextDraftsDir =
    typeof patch.draftsDir === 'string' && patch.draftsDir.trim()
      ? path.resolve(expandHomePath(patch.draftsDir))
      : base.draftsDir;
  const nextTemplatesDir =
    typeof patch.templatesDir === 'string' && patch.templatesDir.trim()
      ? path.resolve(expandHomePath(patch.templatesDir))
      : base.templatesDir;
  const nextInboxPath =
    typeof patch.inboxPath === 'string' && patch.inboxPath.trim()
      ? path.resolve(expandHomePath(patch.inboxPath))
      : base.inboxPath;
  const nextAttachmentMode =
    patch.attachmentMode === 'vault-wiki' || patch.attachmentMode === 'relative'
      ? patch.attachmentMode
      : base.attachmentMode || 'relative';

  const parsedTemplate = parseTemplateSpec(
    typeof patch.defaultTemplateId === 'string' && patch.defaultTemplateId.trim()
      ? patch.defaultTemplateId
      : typeof patch.defaultTemplate === 'string' && patch.defaultTemplate.trim()
        ? patch.defaultTemplate
        : base.defaultTemplateId || base.defaultTemplate || 'cross-insight',
    patch.defaultTemplateVersion !== undefined
      ? String(patch.defaultTemplateVersion || '')
      : base.defaultTemplateVersion || ''
  );

  const allowedAgents = new Set(['auto', 'codex', 'claude', 'dsh', 'antigravity']);
  const nextAgent =
    typeof patch.defaultAgent === 'string' && allowedAgents.has(patch.defaultAgent.trim())
      ? patch.defaultAgent.trim()
      : base.defaultAgent || 'auto';

  const nextWorkspaceHost = normalizeWorkspaceHost(patch.workspaceHost, base.workspaceHost);
  const nextSyncConfig = normalizeSyncConfigShape(patch.syncConfig, base.syncConfig);

  const nextConfig = {
    ...base,
    vaultRoot: nextVault,
    workspaceHost: nextWorkspaceHost,
    syncConfig: nextSyncConfig,
    defaultDir: nextDefaultDir,
    scanDirs: nextScanDirs,
    writableDirs: nextWritableDirs,
    requireConfirmOnWrite: nextRequireConfirmOnWrite,
    draftsDir: nextDraftsDir,
    templatesDir: nextTemplatesDir,
    inboxPath: nextInboxPath,
    attachmentMode: nextAttachmentMode,
    defaultTemplateId: parsedTemplate.templateId || 'cross-insight',
    defaultTemplate: parsedTemplate.templateId || 'cross-insight',
    defaultTemplateVersion: parsedTemplate.templateVersion || '',
    confirmTemplateBeforeRun:
      typeof patch.confirmTemplateBeforeRun === 'boolean'
        ? patch.confirmTemplateBeforeRun
        : typeof base.confirmTemplateBeforeRun === 'boolean'
          ? base.confirmTemplateBeforeRun
          : true,
    defaultAgent: nextAgent,
  };

  const saved = saveConfig(targetConfigPath, nextConfig);
  return {
    ok: true,
    config: saved,
    vaultExists: fs.existsSync(saved.vaultRoot) && fs.statSync(saved.vaultRoot).isDirectory(),
    configPath: targetConfigPath,
  };
}

export function listVaultDirs(config) {
  const vaultRoot = path.resolve(config.vaultRoot);
  const archiveName = config.archiveDirName || '_archive';
  const scanSet = new Set(dedupeScanDirs(config.scanDirs, config.defaultDir));
  const writableList = dedupeWritableDirs(config.writableDirs, config.defaultDir);
  const defaultDir = normalizeRelDir(config.defaultDir);
  const found = new Map();

  for (const rel of new Set([...scanSet, ...writableList])) {
    const absPath = path.join(vaultRoot, rel);
    let exists = false;
    try {
      assertWithinRoot(absPath, vaultRoot);
      exists = fs.existsSync(absPath) && fs.statSync(absPath).isDirectory();
    } catch {
      exists = false;
    }
    found.set(rel, {
      relDir: rel,
      absPath,
      exists,
      isDefault: rel === defaultDir,
      inScanDirs: scanSet.has(rel),
      writable: isDirWritable({ writableDirs: writableList, defaultDir }, rel),
    });
  }

  function walk(absDir, relPrefix) {
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const name = entry.name;
      if (IGNORED_DIR_NAMES.has(name) || name === archiveName || name.startsWith('.')) {
        continue;
      }
      if (!entry.isDirectory()) continue;

      const childAbs = path.join(absDir, name);
      try {
        assertWithinRoot(childAbs, vaultRoot);
      } catch {
        continue;
      }
      const childRel = relPrefix ? `${relPrefix}/${name}` : name;
      if (!found.has(childRel)) {
        found.set(childRel, {
          relDir: childRel,
          absPath: childAbs,
          exists: true,
          isDefault: childRel === defaultDir,
          inScanDirs: scanSet.has(childRel),
          writable: isDirWritable({ writableDirs: writableList, defaultDir }, childRel),
        });
      } else {
        found.get(childRel).exists = true;
      }
      walk(childAbs, childRel);
    }
  }

  if (fs.existsSync(vaultRoot)) {
    walk(vaultRoot, '');
  }

  const dirs = Array.from(found.values()).sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    if (a.inScanDirs !== b.inScanDirs) return a.inScanDirs ? -1 : 1;
    return a.relDir.localeCompare(b.relDir, 'zh-CN');
  });

  return {
    vaultRoot,
    defaultDir,
    scanDirs: Array.from(scanSet),
    writableDirs: writableList,
    requireConfirmOnWrite: config.requireConfirmOnWrite !== false,
    dirs,
  };
}

export function createVaultDir(config, relDir, { addToScanDirs = true, configPath } = {}) {
  const normalized = normalizeRelDir(relDir);
  const absPath = path.join(config.vaultRoot, normalized);
  assertWithinRoot(absPath, config.vaultRoot);
  fs.mkdirSync(absPath, { recursive: true });
  assertWithinRoot(absPath, config.vaultRoot);

  const nextScanDirs = addToScanDirs
    ? dedupeScanDirs([...(config.scanDirs || []), normalized], config.defaultDir)
    : dedupeScanDirs(config.scanDirs, config.defaultDir);

  let nextConfig = {
    ...config,
    scanDirs: nextScanDirs,
  };

  if (configPath && addToScanDirs) {
    nextConfig = saveConfig(configPath, nextConfig);
  }

  return {
    ok: true,
    relDir: normalized,
    absPath,
    scanDirs: nextConfig.scanDirs,
    config: nextConfig,
  };
}

export function setDefaultDir(config, relDir, { addToScanDirs = true, configPath } = {}) {
  const normalized = normalizeRelDir(relDir);
  const previousDefaultDir = normalizeRelDir(config.defaultDir);
  const absPath = path.join(config.vaultRoot, normalized);
  assertWithinRoot(absPath, config.vaultRoot);
  fs.mkdirSync(absPath, { recursive: true });
  assertWithinRoot(absPath, config.vaultRoot);

  const candidateScans = addToScanDirs
    ? [previousDefaultDir, ...(config.scanDirs || []), normalized]
    : [previousDefaultDir, ...(config.scanDirs || [])];

  let nextConfig = {
    ...config,
    defaultDir: normalized,
    scanDirs: dedupeScanDirs(candidateScans, normalized),
  };

  if (configPath) {
    nextConfig = saveConfig(configPath, nextConfig);
  }

  return {
    ok: true,
    previousDefaultDir,
    defaultDir: nextConfig.defaultDir,
    absPath,
    scanDirs: nextConfig.scanDirs,
    config: nextConfig,
  };
}

export function setDefaultTemplate(config, { templateId, version = '', configPath } = {}) {
  const parsed = parseTemplateSpec(templateId, version);
  if (!parsed.templateId) {
    throw makeError('INVALID_TEMPLATE', '默认模板 ID 不能为空');
  }
  let nextConfig = {
    ...config,
    defaultTemplateId: parsed.templateId,
    defaultTemplate: parsed.templateId,
    defaultTemplateVersion: parsed.templateVersion || '',
  };
  if (configPath) {
    nextConfig = saveConfig(configPath, nextConfig);
  }
  return {
    ok: true,
    defaultTemplate: nextConfig.defaultTemplateId,
    defaultTemplateId: nextConfig.defaultTemplateId,
    defaultTemplateVersion: nextConfig.defaultTemplateVersion || '',
    config: nextConfig,
  };
}

export function setConfirmTemplateBeforeRun(config, enabled, { configPath } = {}) {
  let nextConfig = {
    ...config,
    confirmTemplateBeforeRun: Boolean(enabled),
  };
  if (configPath) {
    nextConfig = saveConfig(configPath, nextConfig);
  }
  return {
    ok: true,
    confirmTemplateBeforeRun: Boolean(nextConfig.confirmTemplateBeforeRun),
    config: nextConfig,
  };
}

export function toggleScanDir(config, relDir, enabled, { configPath } = {}) {
  const normalized = normalizeRelDir(relDir);
  const absPath = path.join(config.vaultRoot, normalized);
  assertWithinRoot(absPath, config.vaultRoot);

  const currentDefault = normalizeRelDir(config.defaultDir);
  const currentScans = dedupeScanDirs(config.scanDirs, currentDefault);

  let nextScanDirs;
  if (enabled) {
    nextScanDirs = dedupeScanDirs([...currentScans, normalized], currentDefault);
  } else {
    if (normalized === currentDefault) {
      throw makeError(
        'CANNOT_REMOVE_DEFAULT_DIR',
        `不能移出当前默认入库目录：${normalized}（请先切换默认目录）`
      );
    }
    nextScanDirs = dedupeScanDirs(
      currentScans.filter((item) => item !== normalized),
      currentDefault
    );
  }

  let nextConfig = {
    ...config,
    scanDirs: nextScanDirs,
  };

  if (configPath) {
    nextConfig = saveConfig(configPath, nextConfig);
  }

  return {
    ok: true,
    relDir: normalized,
    enabled: Boolean(enabled),
    scanDirs: nextConfig.scanDirs,
    config: nextConfig,
  };
}

export function toggleWritableDir(config, relDir, enabled, { configPath, policyPath } = {}) {
  const normalized = normalizeRelDir(relDir);
  if (isForbiddenRelDir(normalized)) {
    throw makeError('FORBIDDEN_DIR', `禁止为系统/回收站目录开放写入权限：${normalized}`);
  }
  const absPath = path.join(config.vaultRoot, normalized);
  assertWithinRoot(absPath, config.vaultRoot);

  const currentWritable = dedupeWritableDirs(config.writableDirs, config.defaultDir);
  let nextWritable;
  if (enabled) {
    nextWritable = dedupeWritableDirs([...currentWritable, normalized], config.defaultDir);
  } else {
    nextWritable = currentWritable.filter((item) => item !== normalized);
  }

  let nextConfig = {
    ...config,
    writableDirs: nextWritable,
  };

  if (configPath) {
    nextConfig = saveConfig(configPath, nextConfig);
  }
  const policySync = syncObsidianGuardPolicy(nextConfig, { policyPath });

  return {
    ok: true,
    relDir: normalized,
    writable: Boolean(enabled),
    writableDirs: nextConfig.writableDirs,
    requireConfirmOnWrite: nextConfig.requireConfirmOnWrite !== false,
    policySynced: Boolean(policySync.synced),
    policyPath: policySync.policyPath,
    config: nextConfig,
  };
}

export function setRequireConfirmOnWrite(config, enabled, { configPath, policyPath } = {}) {
  let nextConfig = {
    ...config,
    requireConfirmOnWrite: Boolean(enabled),
  };

  if (configPath) {
    nextConfig = saveConfig(configPath, nextConfig);
  }
  const policySync = syncObsidianGuardPolicy(nextConfig, { policyPath });

  return {
    ok: true,
    requireConfirmOnWrite: Boolean(nextConfig.requireConfirmOnWrite),
    writableDirs: dedupeWritableDirs(nextConfig.writableDirs, nextConfig.defaultDir),
    policySynced: Boolean(policySync.synced),
    policyPath: policySync.policyPath,
    config: nextConfig,
  };
}
