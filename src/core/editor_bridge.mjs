import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertWithinRoot, getBundledKitDir } from './config.mjs';
import { atomicWriteFile } from './ingest.mjs';

export const BRIDGE_DIR_NAME = '.research-bridge';
const BRIDGE_MAP_NAME = '.bridge-map.json';

function sha256(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function sanitizeStem(raw) {
  const base = path.basename(String(raw || 'document')).replace(/\.md$/i, '');
  let stem = base
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (stem.length > 48) {
    stem = stem.slice(0, 48);
    const lastCode = stem.charCodeAt(stem.length - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      stem = stem.slice(0, -1);
    }
  }
  stem = stem.replace(/^[.\s]+|[.\s]+$/g, '');
  return stem || 'document';
}

function resolveReal(p) {
  const abs = path.resolve(String(p || ''));
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

export function getBridgeDir(bridgeRoot) {
  return path.join(path.resolve(bridgeRoot), BRIDGE_DIR_NAME);
}

export function getBridgeMapPath(bridgeRoot) {
  return path.join(getBridgeDir(bridgeRoot), BRIDGE_MAP_NAME);
}

export function loadBridgeMap(bridgeRoot) {
  const mapPath = getBridgeMapPath(bridgeRoot);
  if (!fs.existsSync(mapPath)) {
    return { version: 1, entries: {} };
  }
  try {
    const raw = fs.readFileSync(mapPath, 'utf8');
    const parsed = raw.trim() ? JSON.parse(raw) : null;
    if (parsed && typeof parsed.entries === 'object' && parsed.entries !== null) {
      return { version: 1, entries: parsed.entries };
    }
  } catch {
    // ignore corrupt map and reset
  }
  return { version: 1, entries: {} };
}

export function saveBridgeMap(bridgeRoot, mapObj) {
  const bridgeDir = getBridgeDir(bridgeRoot);
  fs.mkdirSync(bridgeDir, { recursive: true });
  const mapPath = getBridgeMapPath(bridgeRoot);
  atomicWriteFile(mapPath, JSON.stringify({ version: 1, entries: mapObj.entries || {} }, null, 2) + '\n');
}

export function isBridgeFile(bridgeRoot, filePath) {
  if (!bridgeRoot || !filePath) return false;
  const bridgeDir = resolveReal(getBridgeDir(bridgeRoot));
  const target = resolveReal(filePath);
  const rel = path.relative(bridgeDir, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) && target.toLowerCase().endsWith('.md');
}

function ensureGitExcludeSafe(bridgeRoot, pattern = `${BRIDGE_DIR_NAME}/`) {
  if (!bridgeRoot) return { ok: false, reason: 'empty_root' };
  const absRoot = path.resolve(bridgeRoot);
  const dotGit = path.join(absRoot, '.git');
  if (!fs.existsSync(dotGit)) return { ok: false, reason: 'no_git' };

  let gitDir = '';
  try {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) {
      gitDir = dotGit;
    } else {
      const content = fs.readFileSync(dotGit, 'utf8');
      const m = /^gitdir:\s*(.+)$/m.exec(content);
      if (!m) return { ok: false, reason: 'invalid_gitfile' };
      gitDir = path.resolve(absRoot, m[1].trim());
    }
  } catch {
    return { ok: false, reason: 'git_stat_failed' };
  }

  let excludeBase = gitDir;
  const commonDirFile = path.join(gitDir, 'commondir');
  if (fs.existsSync(commonDirFile)) {
    try {
      const commonRel = fs.readFileSync(commonDirFile, 'utf8').trim();
      if (commonRel) excludeBase = path.resolve(gitDir, commonRel);
    } catch {
      // fall back to gitDir
    }
  }

  try {
    const excludePath = path.join(excludeBase, 'info', 'exclude');
    const normPattern = String(pattern).trim();
    const barePattern = normPattern.replace(/\/$/, '');
    let existing = '';
    if (fs.existsSync(excludePath)) {
      existing = fs.readFileSync(excludePath, 'utf8');
      const lines = existing.split(/\r?\n/).map((l) => l.trim());
      if (lines.includes(normPattern) || lines.includes(barePattern)) {
        return { ok: true, added: false, excludePath };
      }
    }
    const sep = existing && !existing.endsWith('\n') ? '\n' : '';
    atomicWriteFile(excludePath, `${existing}${sep}${normPattern}\n`);
    return { ok: true, added: true, excludePath };
  } catch {
    return { ok: false, reason: 'write_failed' };
  }
}

export function ensureBridgeFile({ bridgeRoot, sourcePath, kind, meta = {} }) {
  const absRoot = path.resolve(bridgeRoot);
  const absSource = path.resolve(sourcePath);
  if (!fs.existsSync(absSource)) {
    throw Object.assign(new Error(`Source file not found: ${absSource}`), { code: 'ENOENT' });
  }
  ensureGitExcludeSafe(absRoot, `${BRIDGE_DIR_NAME}/`);
  const bridgeDir = getBridgeDir(absRoot);
  fs.mkdirSync(bridgeDir, { recursive: true });

  const shortHash = sha256(resolveReal(absSource)).slice(0, 6);
  const stem = sanitizeStem(meta.title || path.basename(absSource));
  const bridgeFileName = `${stem}__${shortHash}.md`;
  const bridgePath = path.join(bridgeDir, bridgeFileName);

  const sourceRaw = fs.readFileSync(absSource, 'utf8');
  const sourceHash = sha256(sourceRaw);

  let needWrite = true;
  if (fs.existsSync(bridgePath)) {
    try {
      const existingRaw = fs.readFileSync(bridgePath, 'utf8');
      if (sha256(existingRaw) === sourceHash) needWrite = false;
    } catch {
      needWrite = true;
    }
  }
  if (needWrite) {
    atomicWriteFile(bridgePath, sourceRaw);
  }

  const mapObj = loadBridgeMap(absRoot);
  const realBridgePath = resolveReal(bridgePath);
  // Remove stale entries pointing to the same bridgePath under another path spelling
  for (const existingKey of Object.keys(mapObj.entries)) {
    if (existingKey !== realBridgePath && resolveReal(existingKey) === realBridgePath) {
      delete mapObj.entries[existingKey];
    }
  }

  const entry = {
    bridgePath: realBridgePath,
    sourcePath: resolveReal(absSource),
    kind: kind || 'vault-note',
    articleId: meta.articleId || '',
    relPath: meta.relPath || '',
    templateId: meta.templateId || '',
    templateVersion: meta.templateVersion || '',
    templateSource: meta.templateSource || '',
    title: meta.title || stem,
    lastSyncedHash: sourceHash,
    updatedAt: new Date().toISOString(),
  };
  mapObj.entries[realBridgePath] = entry;
  saveBridgeMap(absRoot, mapObj);

  return { bridgePath: realBridgePath, entry, sourceHash };
}

export function syncBridgeToSource({ bridgeRoot, bridgePath, config }) {
  const absRoot = path.resolve(bridgeRoot);
  const realBridge = resolveReal(bridgePath);
  const mapObj = loadBridgeMap(absRoot);
  const entry =
    mapObj.entries[realBridge] ||
    Object.values(mapObj.entries).find((e) => e && resolveReal(e.bridgePath) === realBridge);
  if (!entry) {
    return { ok: false, skipped: true, reason: 'unmapped_bridge_file' };
  }
  if (!fs.existsSync(realBridge)) {
    return { ok: false, skipped: true, reason: 'bridge_file_missing' };
  }

  const nextRaw = fs.readFileSync(realBridge, 'utf8');
  const nextHash = sha256(nextRaw);
  if (nextHash === entry.lastSyncedHash) {
    return { ok: true, changed: false, entry, sourcePath: entry.sourcePath };
  }

  let targetSource = path.resolve(entry.sourcePath);
  let copiedFromBundled = false;

  if (entry.kind === 'vault-note') {
    if (!config?.vaultRoot) {
      return { ok: false, code: 'MISSING_VAULT_ROOT', reason: 'vaultRoot is not configured' };
    }
    assertWithinRoot(targetSource, [config.vaultRoot]);
    atomicWriteFile(targetSource, nextRaw);
  } else if (entry.kind === 'article') {
    const allowedRoots = [config?.vaultRoot, config?.draftsDir].filter(Boolean);
    assertWithinRoot(targetSource, allowedRoots);
    atomicWriteFile(targetSource, nextRaw);
  } else if (entry.kind === 'template') {
    const bundledTemplatesDir = path.join(getBundledKitDir(), 'templates');
    const userTemplatesDir = config?.templatesDir ? path.resolve(config.templatesDir) : '';
    if (!userTemplatesDir) {
      return { ok: false, code: 'MISSING_TEMPLATES_DIR', reason: 'templatesDir is not configured' };
    }
    const isFromBundled =
      entry.templateSource === 'bundled' ||
      (!path.relative(resolveReal(bundledTemplatesDir), resolveReal(targetSource)).startsWith('..') &&
        !path.isAbsolute(path.relative(resolveReal(bundledTemplatesDir), resolveReal(targetSource))));

    if (isFromBundled) {
      fs.mkdirSync(userTemplatesDir, { recursive: true });
      targetSource = path.join(userTemplatesDir, path.basename(entry.sourcePath));
      copiedFromBundled = true;
      entry.templateSource = 'user';
      entry.sourcePath = resolveReal(targetSource);
    }
    assertWithinRoot(targetSource, [userTemplatesDir]);
    atomicWriteFile(targetSource, nextRaw);
  } else {
    return { ok: false, skipped: true, reason: `unsupported_kind:${entry.kind}` };
  }

  entry.lastSyncedHash = nextHash;
  entry.updatedAt = new Date().toISOString();
  mapObj.entries[entry.bridgePath] = entry;
  saveBridgeMap(absRoot, mapObj);

  return {
    ok: true,
    changed: true,
    entry,
    sourcePath: resolveReal(targetSource),
    copiedFromBundled,
  };
}

export function syncSourceToBridge({ bridgeRoot, sourcePath }) {
  const absRoot = path.resolve(bridgeRoot);
  const realSource = resolveReal(sourcePath);
  const mapObj = loadBridgeMap(absRoot);
  let updatedCount = 0;

  if (!fs.existsSync(realSource)) {
    return { ok: true, updatedCount: 0 };
  }
  const sourceRaw = fs.readFileSync(realSource, 'utf8');
  const sourceHash = sha256(sourceRaw);

  for (const [key, entry] of Object.entries(mapObj.entries)) {
    if (!entry || resolveReal(entry.sourcePath) !== realSource) continue;
    if (entry.lastSyncedHash === sourceHash && fs.existsSync(entry.bridgePath)) continue;
    atomicWriteFile(entry.bridgePath, sourceRaw);
    entry.lastSyncedHash = sourceHash;
    entry.updatedAt = new Date().toISOString();
    mapObj.entries[key] = entry;
    updatedCount += 1;
  }

  if (updatedCount > 0) {
    saveBridgeMap(absRoot, mapObj);
  }
  return { ok: true, updatedCount };
}

export function updateBridgeMappingSource({ bridgeRoot, oldSourcePath, newSourcePath, templateSource, rawText }) {
  const absRoot = path.resolve(bridgeRoot);
  const realOld = resolveReal(oldSourcePath);
  const realNew = resolveReal(newSourcePath);
  const mapObj = loadBridgeMap(absRoot);
  let changed = false;
  const nextHash = rawText !== undefined ? sha256(rawText) : '';

  for (const [key, entry] of Object.entries(mapObj.entries)) {
    if (!entry || resolveReal(entry.sourcePath) !== realOld) continue;
    entry.sourcePath = realNew;
    if (templateSource) entry.templateSource = templateSource;
    if (rawText !== undefined && fs.existsSync(entry.bridgePath)) {
      atomicWriteFile(entry.bridgePath, rawText);
      entry.lastSyncedHash = nextHash;
    }
    entry.updatedAt = new Date().toISOString();
    mapObj.entries[key] = entry;
    changed = true;
  }
  if (changed) saveBridgeMap(absRoot, mapObj);
  return { ok: true, changed };
}

export function lookupBridgeEntry({ bridgeRoot, bridgePath, rawText }) {
  const absRoot = path.resolve(bridgeRoot);
  const mapObj = loadBridgeMap(absRoot);
  const entries = Object.values(mapObj.entries || {}).filter(Boolean);
  if (bridgePath) {
    const real = resolveReal(bridgePath);
    const direct = entries.find((e) => resolveReal(e.bridgePath) === real);
    if (direct) return direct;
  }
  if (rawText !== undefined) {
    const targetHash = sha256(rawText);
    const byHash = entries
      .filter((e) => e.lastSyncedHash === targetHash)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0];
    if (byHash) return byHash;

    for (const entry of entries) {
      try {
        if (fs.existsSync(entry.bridgePath) && sha256(fs.readFileSync(entry.bridgePath, 'utf8')) === targetHash) {
          return entry;
        }
      } catch {
        // continue
      }
    }
  }
  return null;
}

export function cleanupBridgeFiles({ bridgeRoot, maxAgeMs = 7 * 24 * 3600 * 1000 } = {}) {
  const absRoot = path.resolve(bridgeRoot);
  const mapObj = loadBridgeMap(absRoot);
  const now = Date.now();
  let removed = 0;
  for (const [key, entry] of Object.entries(mapObj.entries)) {
    const ts = Date.parse(entry?.updatedAt || '') || 0;
    if (ts > 0 && now - ts > maxAgeMs) {
      try {
        if (entry?.bridgePath && fs.existsSync(entry.bridgePath)) {
          fs.unlinkSync(entry.bridgePath);
        }
      } catch {
        // ignore unlink errors
      }
      delete mapObj.entries[key];
      removed += 1;
    }
  }
  if (removed > 0) saveBridgeMap(absRoot, mapObj);
  return { ok: true, removed };
}
