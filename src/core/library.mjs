import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertWithinRoot, normalizeRelDir } from './config.mjs';
import { buildMarkdownFileLink, toFileUrl } from './file_url.mjs';
import { computeBodyHash, parseYamlFlat, splitFrontmatter } from './frontmatter.mjs';

export const READ_STATUSES = ['unread', 'reading', 'read'];
export const REVIEW_STATUSES = ['pending', 'reviewed', 'needs_revision'];
export const SOURCE_TYPES = ['paper', 'blog', 'comment', 'screenshot', 'mixed'];

const IGNORED_SCAN_DIRS = new Set(['.obsidian', '.trash', '.git', 'node_modules', 'assets']);
const vaultFileMetaCache = new Map();

function isManagedFrontmatter(fm) {
  if (!fm || typeof fm !== 'object') return false;
  if (typeof fm.id === 'string' && fm.id.trim().length > 0) return true;
  if (fm.ingested !== undefined) return true;
  if (typeof fm.read_status === 'string' && fm.read_status.trim().length > 0) return true;
  if (typeof fm.review_status === 'string' && fm.review_status.trim().length > 0) return true;
  if (typeof fm.template_id === 'string' && fm.template_id.trim().length > 0) return true;
  return false;
}

function normalizeVaultFileRelPath(relPath) {
  if (typeof relPath !== 'string') {
    const err = new Error('Relative file path must be a string');
    err.code = 'PATH_OUTSIDE_SANDBOX';
    throw err;
  }
  const trimmed = relPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    const err = new Error(`Invalid relative file path: "${relPath}"`);
    err.code = 'PATH_OUTSIDE_SANDBOX';
    throw err;
  }
  if (
    path.isAbsolute(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^[a-zA-Z]:/.test(trimmed)
  ) {
    const err = new Error(`Absolute paths are not allowed: "${relPath}"`);
    err.code = 'PATH_OUTSIDE_SANDBOX';
    throw err;
  }
  const rawSegments = trimmed.split(/[\\/]+/).filter(Boolean);
  if (rawSegments.length === 0) {
    const err = new Error(`Empty relative file path: "${relPath}"`);
    err.code = 'PATH_OUTSIDE_SANDBOX';
    throw err;
  }
  for (const seg of rawSegments) {
    if (seg === '.' || seg === '..') {
      const err = new Error(`Path traversal segment "${seg}" is not allowed: "${relPath}"`);
      err.code = 'PATH_OUTSIDE_SANDBOX';
      throw err;
    }
  }
  return rawSegments.join('/');
}

function isDirInsideScanSet(relDir, scanSet) {
  if (!relDir) return false;
  if (scanSet.has(relDir)) return true;
  for (const scanDir of scanSet) {
    if (relDir.startsWith(`${scanDir}/`)) return true;
  }
  return false;
}

function getCachedVaultFileMeta(filePath, realPath, stat) {
  const cached = vaultFileMetaCache.get(realPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.sizeBytes === stat.size) {
    return cached;
  }
  let raw = '';
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return {
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
      title: path.basename(filePath).replace(/\.md$/i, ''),
      hasFrontmatter: false,
      isManagedByFm: false,
      fmId: '',
    };
  }
  const split = splitFrontmatter(raw);
  const fm = split.hasFrontmatter ? parseYamlFlat(split.yamlText) : {};
  const title =
    typeof fm.title === 'string' && fm.title.trim()
      ? fm.title.trim()
      : extractTitleFromBody(split.body, filePath);
  const meta = {
    mtimeMs: stat.mtimeMs,
    sizeBytes: stat.size,
    title,
    hasFrontmatter: split.hasFrontmatter,
    isManagedByFm: isManagedFrontmatter(fm),
    fmId: typeof fm.id === 'string' ? fm.id.trim() : '',
  };
  vaultFileMetaCache.set(realPath, meta);
  return meta;
}

export function normalizeSourceUrl(input) {
  if (typeof input !== 'string') return '';
  const trimmed = input.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      u.hash = '';
      u.hostname = u.hostname.toLowerCase();
      u.protocol = u.protocol.toLowerCase();
      if (u.pathname.length > 1) {
        u.pathname = u.pathname.replace(/\/+$/, '') || '/';
      }
      if ([...u.searchParams.keys()].length > 1) {
        const sorted = [...u.searchParams.entries()].sort(([a, av], [b, bv]) =>
          a === b ? av.localeCompare(bv) : a.localeCompare(b)
        );
        u.search = '';
        for (const [k, v] of sorted) {
          u.searchParams.append(k, v);
        }
      }
      return u.toString().replace(/\/$/, u.pathname === '/' ? '' : '');
    } catch {
      return trimmed.replace(/#.*$/, '').replace(/\/+$/, '');
    }
  }
  return trimmed.replace(/\/+$/, '');
}

export function extractTitleFromBody(body, filePath) {
  const text = typeof body === 'string' ? body : '';
  const lines = text.split(/\r?\n/);
  let inFence = false;
  let fenceMarker = '';

  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      continue;
    }
    if (inFence) continue;
    const h1Match = /^#\s+(.+?)\s*$/.exec(line);
    if (h1Match) {
      return h1Match[1].trim();
    }
  }
  return filePath ? path.basename(filePath).replace(/\.md$/i, '') : 'untitled';
}

function toStringArray(value) {
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return [value.trim()];
  }
  return [];
}

function deriveExternalId(key) {
  const hex = crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 10);
  return `ext_${hex}`;
}

function walkMarkdownFiles(rootDir, allowedRoot, archiveDirName, { skipDirs = new Set() } = {}) {
  const files = [];
  if (!fs.existsSync(rootDir)) return files;

  function recurse(currentDir) {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = entry.name;
      if (IGNORED_SCAN_DIRS.has(name) || skipDirs.has(name) || name.startsWith('.')) {
        continue;
      }
      if (name === archiveDirName) continue;
      const fullPath = path.join(currentDir, name);
      if (entry.isDirectory()) {
        try {
          assertWithinRoot(fullPath, allowedRoot);
        } catch {
          continue;
        }
        recurse(fullPath);
      } else if (entry.isFile() && name.toLowerCase().endsWith('.md')) {
        try {
          const realPath = assertWithinRoot(fullPath, allowedRoot);
          files.push({ filePath: fullPath, realPath });
        } catch {
          continue;
        }
      }
    }
  }

  recurse(rootDir);
  return files;
}

function buildRecord(filePath, { storageDir, relPath, isDraft, isArchivedDir }) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const stat = fs.statSync(filePath);
  const split = splitFrontmatter(raw);
  const fm = split.hasFrontmatter ? parseYamlFlat(split.yamlText) : {};

  const currentBodyHash = computeBodyHash(split.body);
  const lastAgentHash = typeof fm.last_agent_hash === 'string' ? fm.last_agent_hash : '';
  const hasId = typeof fm.id === 'string' && fm.id.trim().length > 0;
  const id = hasId ? fm.id.trim() : deriveExternalId(`${storageDir}:${relPath}`);

  const readStatus = READ_STATUSES.includes(fm.read_status) ? fm.read_status : 'unread';
  const reviewStatus = REVIEW_STATUSES.includes(fm.review_status) ? fm.review_status : 'pending';
  const sourceType =
    typeof fm.source_type === 'string' && fm.source_type.trim() ? fm.source_type.trim() : 'mixed';
  const title =
    typeof fm.title === 'string' && fm.title.trim()
      ? fm.title.trim()
      : extractTitleFromBody(split.body, filePath);

  const ingested = isDraft ? false : fm.ingested === undefined ? true : Boolean(fm.ingested);
  const archived = Boolean(fm.archived) || Boolean(isArchivedDir);
  const createdAt =
    typeof fm.created_at === 'string' && fm.created_at.trim()
      ? fm.created_at.trim()
      : stat.birthtime.toISOString();
  const updatedAt =
    typeof fm.updated_at === 'string' && fm.updated_at.trim()
      ? fm.updated_at.trim()
      : stat.mtime.toISOString();

  const fileUrl = toFileUrl(filePath);
  const markdownLink = buildMarkdownFileLink(title, filePath);

  return {
    record: {
      id,
      filePath,
      fileUrl,
      markdownLink,
      relPath,
      storageDir,
      isDraft: Boolean(isDraft),
      hasFrontmatter: split.hasFrontmatter,
      title,
      sourceTitle: typeof fm.source_title === 'string' ? fm.source_title : '',
      sourceType,
      sources: toStringArray(fm.sources),
      sourceFingerprint: typeof fm.source_fingerprint === 'string' ? fm.source_fingerprint : '',
      ingested,
      readStatus,
      reviewStatus,
      templateId: typeof fm.template_id === 'string' ? fm.template_id : '',
      templateVersion: typeof fm.template_version === 'string' ? fm.template_version : '',
      tags: toStringArray(fm.tags),
      related: toStringArray(fm.related),
      botChatId: typeof fm.bot_chat_id === 'string' ? fm.bot_chat_id : '',
      lastAgentHash,
      currentBodyHash,
      externalModified: Boolean(lastAgentHash && currentBodyHash !== lastAgentHash),
      archived,
      createdAt,
      updatedAt,
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
    },
    raw,
    body: split.body,
    frontmatter: fm,
  };
}

function scanAllEntries(config, { includeArchived = false } = {}) {
  const archiveDirName = config.archiveDirName || '_archive';
  const vaultRoot = path.resolve(config.vaultRoot);
  const draftsDir = path.resolve(config.draftsDir);
  const seenRealPaths = new Set();
  const entries = [];

  if (fs.existsSync(draftsDir)) {
    const draftFiles = walkMarkdownFiles(draftsDir, draftsDir, archiveDirName, {
      skipDirs: new Set(['_ingested', '_replaced']),
    });
    for (const { filePath, realPath } of draftFiles) {
      if (seenRealPaths.has(realPath)) continue;
      seenRealPaths.add(realPath);
      const relPath = path.relative(draftsDir, filePath).split(path.sep).join('/');
      entries.push(
        buildRecord(filePath, {
          storageDir: 'drafts',
          relPath,
          isDraft: true,
          isArchivedDir: false,
        })
      );
    }
  }

  const scanDirs = Array.isArray(config.scanDirs) && config.scanDirs.length
    ? config.scanDirs
    : [config.defaultDir];

  for (const dirEntry of scanDirs) {
    let relDir;
    try {
      relDir = normalizeRelDir(dirEntry);
    } catch {
      continue;
    }
    const absDir = path.join(vaultRoot, relDir);
    if (!fs.existsSync(absDir)) continue;
    try {
      assertWithinRoot(absDir, vaultRoot);
    } catch {
      continue;
    }

    const vaultFiles = walkMarkdownFiles(absDir, vaultRoot, archiveDirName);
    for (const { filePath, realPath } of vaultFiles) {
      if (seenRealPaths.has(realPath)) continue;
      seenRealPaths.add(realPath);
      const relPath = path.relative(vaultRoot, filePath).split(path.sep).join('/');
      const storageDir = path.posix.dirname(relPath);
      entries.push(
        buildRecord(filePath, {
          storageDir: storageDir === '.' ? '' : storageDir,
          relPath,
          isDraft: false,
          isArchivedDir: false,
        })
      );
    }
  }

  if (includeArchived) {
    if (fs.existsSync(draftsDir)) {
      const draftArchive = path.join(draftsDir, archiveDirName);
      if (fs.existsSync(draftArchive)) {
        const archivedDrafts = walkMarkdownFiles(draftArchive, draftsDir, '');
        for (const { filePath, realPath } of archivedDrafts) {
          if (seenRealPaths.has(realPath)) continue;
          seenRealPaths.add(realPath);
          const relPath = path.relative(draftsDir, filePath).split(path.sep).join('/');
          entries.push(
            buildRecord(filePath, {
              storageDir: `drafts/${archiveDirName}`,
              relPath,
              isDraft: true,
              isArchivedDir: true,
            })
          );
        }
      }
    }

    const vaultArchive = path.join(vaultRoot, archiveDirName);
    if (fs.existsSync(vaultArchive)) {
      try {
        assertWithinRoot(vaultArchive, vaultRoot);
        const archivedFiles = walkMarkdownFiles(vaultArchive, vaultRoot, '');
        for (const { filePath, realPath } of archivedFiles) {
          if (seenRealPaths.has(realPath)) continue;
          seenRealPaths.add(realPath);
          const relPath = path.relative(vaultRoot, filePath).split(path.sep).join('/');
          entries.push(
            buildRecord(filePath, {
              storageDir: archiveDirName,
              relPath,
              isDraft: false,
              isArchivedDir: true,
            })
          );
        }
      } catch {
        // Ignore escaping archive symlink
      }
    }
  }

  return entries;
}

export function scanLibrary(config, filters = {}) {
  const includeArchived = Boolean(filters.includeArchived);
  const all = scanAllEntries(config, { includeArchived });

  const ingestedFilter = filters.ingested;
  const query = typeof filters.query === 'string' ? filters.query.trim().toLowerCase() : '';
  const dirFilter =
    typeof filters.dir === 'string' && filters.dir.trim()
      ? filters.dir.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      : '';

  const filtered = all.filter(({ record, body }) => {
    if (!includeArchived && record.archived) return false;

    if (ingestedFilter !== undefined && ingestedFilter !== null && ingestedFilter !== 'all') {
      const want = ingestedFilter === true || ingestedFilter === 'true';
      if (record.ingested !== want) return false;
    }

    if (filters.readStatus && record.readStatus !== filters.readStatus) return false;
    if (filters.reviewStatus && record.reviewStatus !== filters.reviewStatus) return false;
    if (filters.templateId && record.templateId !== filters.templateId) return false;
    if (filters.templateVersion && record.templateVersion !== filters.templateVersion) return false;
    if (filters.externalModifiedOnly && !record.externalModified) return false;

    if (dirFilter) {
      if (
        record.storageDir !== dirFilter &&
        !record.storageDir.startsWith(`${dirFilter}/`)
      ) {
        return false;
      }
    }

    if (query) {
      const haystack = [
        record.title,
        record.sourceTitle,
        record.tags.join(' '),
        record.sources.join(' '),
        body,
      ]
        .join('\n')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  });

  filtered.sort((a, b) => {
    const tA = Date.parse(a.record.updatedAt) || a.record.mtimeMs || 0;
    const tB = Date.parse(b.record.updatedAt) || b.record.mtimeMs || 0;
    if (tB !== tA) return tB - tA;
    if (b.record.mtimeMs !== a.record.mtimeMs) return b.record.mtimeMs - a.record.mtimeMs;
    return a.record.title.localeCompare(b.record.title, 'zh-CN');
  });

  return filtered.map((e) => e.record);
}

export function getArticleById(config, id, { includeBody = true, includeArchived = true } = {}) {
  if (!id || typeof id !== 'string') return null;
  const entries = scanAllEntries(config, { includeArchived });
  const matches = entries.filter((e) => e.record.id === id);
  if (matches.length === 0) return null;
  const hit = matches.find((e) => !e.record.archived) || matches[0];
  if (!includeBody) return hit.record;
  return {
    ...hit.record,
    raw: hit.raw,
    body: hit.body,
    frontmatter: hit.frontmatter,
  };
}

export function getLibraryStats(config) {
  const all = scanLibrary(config, { includeArchived: true });
  const stats = {
    total: 0,
    drafts: 0,
    ingested: 0,
    unread: 0,
    reading: 0,
    read: 0,
    pendingReview: 0,
    reviewed: 0,
    needsRevision: 0,
    externalModified: 0,
    archived: 0,
    byTemplate: {},
    byDir: {},
  };

  for (const item of all) {
    if (item.archived) {
      stats.archived += 1;
      continue;
    }
    stats.total += 1;
    if (item.isDraft || !item.ingested) stats.drafts += 1;
    else stats.ingested += 1;

    if (item.readStatus === 'unread') stats.unread += 1;
    else if (item.readStatus === 'reading') stats.reading += 1;
    else if (item.readStatus === 'read') stats.read += 1;

    if (item.reviewStatus === 'pending') stats.pendingReview += 1;
    else if (item.reviewStatus === 'reviewed') stats.reviewed += 1;
    else if (item.reviewStatus === 'needs_revision') stats.needsRevision += 1;

    if (item.externalModified) stats.externalModified += 1;

    const tplKey = item.templateId || '(none)';
    stats.byTemplate[tplKey] = (stats.byTemplate[tplKey] || 0) + 1;

    const dirKey = item.storageDir || '(root)';
    stats.byDir[dirKey] = (stats.byDir[dirKey] || 0) + 1;
  }

  return stats;
}

export function findDuplicateBySource(
  config,
  sourceUrlOrFingerprint,
  { excludeId, includeArchived = false } = {}
) {
  if (!sourceUrlOrFingerprint || typeof sourceUrlOrFingerprint !== 'string') return null;
  const trimmed = sourceUrlOrFingerprint.trim();
  if (!trimmed) return null;

  const isFingerprint = trimmed.startsWith('fp_');
  const normTarget = isFingerprint ? trimmed : normalizeSourceUrl(trimmed);
  const all = scanLibrary(config, { includeArchived });

  for (const item of all) {
    if (excludeId && item.id === excludeId) continue;
    if (!includeArchived && item.archived) continue;
    if (item.isDraft && !item.ingested) continue;
    if (isFingerprint) {
      if (item.sourceFingerprint && item.sourceFingerprint === normTarget) {
        return item;
      }
    } else {
      for (const s of item.sources) {
        if (normalizeSourceUrl(s) === normTarget) {
          return item;
        }
      }
    }
  }
  return null;
}

export function listVaultFiles(config, { dir = '', recursive = true, query = '', limit = 1000 } = {}) {
  const vaultRoot = path.resolve(config.vaultRoot);
  if (!fs.existsSync(vaultRoot)) {
    return { vaultRoot, files: [], total: 0, truncated: false };
  }

  let startDir = vaultRoot;
  if (typeof dir === 'string' && dir.trim()) {
    const cleanDir = normalizeRelDir(dir);
    startDir = path.join(vaultRoot, cleanDir);
    assertWithinRoot(startDir, vaultRoot);
    if (!fs.existsSync(startDir) || !fs.statSync(startDir).isDirectory()) {
      return { vaultRoot, files: [], total: 0, truncated: false };
    }
  }

  const archiveDirName = config.archiveDirName || '_archive';
  const scanSet = new Set();
  if (typeof config.defaultDir === 'string' && config.defaultDir.trim()) {
    try {
      scanSet.add(normalizeRelDir(config.defaultDir));
    } catch {
      // ignore invalid defaultDir
    }
  }
  for (const d of Array.isArray(config.scanDirs) ? config.scanDirs : []) {
    try {
      scanSet.add(normalizeRelDir(d));
    } catch {
      // ignore invalid scanDir
    }
  }

  const collected = [];
  const walk = (absDir) => {
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = entry.name;
      if (IGNORED_SCAN_DIRS.has(name) || name === archiveDirName || name.startsWith('.')) {
        continue;
      }
      const fullPath = path.join(absDir, name);
      if (entry.isDirectory()) {
        if (!recursive) continue;
        try {
          assertWithinRoot(fullPath, vaultRoot);
        } catch {
          continue;
        }
        walk(fullPath);
      } else if (entry.isFile() && name.toLowerCase().endsWith('.md')) {
        let realPath;
        let stat;
        try {
          realPath = assertWithinRoot(fullPath, vaultRoot);
          stat = fs.statSync(fullPath);
        } catch {
          continue;
        }
        const relPath = path.relative(vaultRoot, fullPath).split(path.sep).join('/');
        const relDirRaw = path.posix.dirname(relPath);
        const relDir = relDirRaw === '.' ? '' : relDirRaw;
        const meta = getCachedVaultFileMeta(fullPath, realPath, stat);
        const isManaged = meta.isManagedByFm || isDirInsideScanSet(relDir, scanSet);
        const articleId = meta.fmId || (isManaged ? deriveExternalId(`${relDir}:${relPath}`) : '');
        collected.push({
          relPath,
          dir: relDir,
          fileName: name,
          title: meta.title,
          sizeBytes: meta.sizeBytes,
          mtimeMs: meta.mtimeMs,
          hasFrontmatter: meta.hasFrontmatter,
          isManaged,
          articleId,
        });
      }
    }
  };

  walk(startDir);

  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const matched = q
    ? collected.filter((f) => `${f.title}\n${f.fileName}\n${f.relPath}`.toLowerCase().includes(q))
    : collected;

  matched.sort((a, b) => {
    const dirCmp = a.dir.localeCompare(b.dir, 'zh-CN');
    if (dirCmp !== 0) return dirCmp;
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return a.title.localeCompare(b.title, 'zh-CN');
  });

  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 1000;
  const truncated = matched.length > cap;
  return {
    vaultRoot,
    files: truncated ? matched.slice(0, cap) : matched,
    total: matched.length,
    truncated,
  };
}

export function readVaultFile(config, relPath, { maxChars } = {}) {
  const vaultRoot = path.resolve(config.vaultRoot);
  const cleanRel = normalizeVaultFileRelPath(relPath);
  const absPath = path.join(vaultRoot, cleanRel);
  assertWithinRoot(absPath, vaultRoot);

  if (!fs.existsSync(absPath)) {
    const err = new Error(`Vault file not found: ${cleanRel}`);
    err.code = 'VAULT_FILE_NOT_FOUND';
    throw err;
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    const err = new Error(`Not a file: ${cleanRel}`);
    err.code = 'INVALID_FILE_TYPE';
    throw err;
  }
  if (!cleanRel.toLowerCase().endsWith('.md')) {
    const err = new Error(`Only Markdown (.md) files are supported: ${cleanRel}`);
    err.code = 'INVALID_FILE_TYPE';
    throw err;
  }

  const raw = fs.readFileSync(absPath, 'utf8');
  const split = splitFrontmatter(raw);
  const fm = split.hasFrontmatter ? parseYamlFlat(split.yamlText) : {};
  const relDirRaw = path.posix.dirname(cleanRel);
  const dir = relDirRaw === '.' ? '' : relDirRaw;
  const fileName = path.posix.basename(cleanRel);
  const title =
    typeof fm.title === 'string' && fm.title.trim()
      ? fm.title.trim()
      : extractTitleFromBody(split.body, absPath);

  const scanSet = new Set();
  if (typeof config.defaultDir === 'string' && config.defaultDir.trim()) {
    try {
      scanSet.add(normalizeRelDir(config.defaultDir));
    } catch {
      // ignore
    }
  }
  for (const d of Array.isArray(config.scanDirs) ? config.scanDirs : []) {
    try {
      scanSet.add(normalizeRelDir(d));
    } catch {
      // ignore
    }
  }

  const isManaged = isManagedFrontmatter(fm) || isDirInsideScanSet(dir, scanSet);
  const articleId =
    typeof fm.id === 'string' && fm.id.trim()
      ? fm.id.trim()
      : isManaged
        ? deriveExternalId(`${dir}:${cleanRel}`)
        : '';

  let body = split.body;
  let truncated = false;
  if (Number.isFinite(maxChars) && maxChars > 0 && body.length > maxChars) {
    body = body.slice(0, Math.floor(maxChars));
    truncated = true;
  }

  return {
    ok: true,
    relPath: cleanRel,
    filePath: absPath,
    dir,
    fileName,
    title,
    hasFrontmatter: split.hasFrontmatter,
    frontmatter: fm,
    body,
    raw: truncated ? undefined : raw,
    isManaged,
    articleId,
    mtimeMs: stat.mtimeMs,
    sizeBytes: stat.size,
    truncated,
  };
}

export function searchVaultFiles(
  config,
  { query, dir = '', limit = 20, maxSnippetChars = 240, searchRoot = '', allowedDirs = null } = {}
) {
  const rawQuery = typeof query === 'string' ? query.trim() : '';
  if (!rawQuery) {
    return { ok: true, query: '', matches: [] };
  }
  const terms = rawQuery
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (terms.length === 0) {
    return { ok: true, query: rawQuery, matches: [] };
  }

  const effectiveConfig = searchRoot ? { ...config, vaultRoot: path.resolve(searchRoot) } : config;
  const listed = listVaultFiles(effectiveConfig, { dir, recursive: true, limit: 2000 });
  const allowedList = Array.isArray(allowedDirs) && allowedDirs.length > 0
    ? allowedDirs.map((d) => String(d || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')).filter(Boolean)
    : null;
  const matches = [];
  const vaultRoot = path.resolve(effectiveConfig.vaultRoot);

  for (const file of listed.files) {
    if (allowedList) {
      const relNorm = String(file.relPath || '').replace(/\\/g, '/');
      const hit = allowedList.some((prefix) => relNorm === prefix || relNorm.startsWith(`${prefix}/`));
      if (!hit) continue;
    }
    const absPath = path.join(vaultRoot, file.relPath);
    let raw = '';
    try {
      raw = fs.readFileSync(absPath, 'utf8');
    } catch {
      continue;
    }
    const split = splitFrontmatter(raw);
    const titleLower = `${file.title}\n${file.fileName}\n${file.relPath}`.toLowerCase();
    const lines = split.body.split(/\r?\n/);

    let score = 0;
    const snippets = [];
    for (const term of terms) {
      if (titleLower.includes(term)) score += 5;
    }

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const lower = line.toLowerCase();
      let lineHit = false;
      for (const term of terms) {
        if (lower.includes(term)) {
          score += /^\s*#{1,6}\s+/.test(line) ? 3 : 1;
          lineHit = true;
        }
      }
      if (lineHit && snippets.length < 2) {
        const clean = line.trim().replace(/\s+/g, ' ');
        if (clean) {
          const clamped =
            clean.length > maxSnippetChars ? `${clean.slice(0, maxSnippetChars)}…` : clean;
          snippets.push({ line: i + 1, text: clamped });
        }
      }
    }

    if (score > 0) {
      matches.push({
        relPath: file.relPath,
        dir: file.dir,
        fileName: file.fileName,
        title: file.title,
        isManaged: file.isManaged,
        articleId: file.articleId,
        score,
        mtimeMs: file.mtimeMs,
        snippets,
      });
    }
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.mtimeMs - a.mtimeMs;
  });

  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 20;
  return {
    ok: true,
    query: rawQuery,
    matches: matches.slice(0, cap),
  };
}

const IMAGE_MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
};

function findFileByNameShallow(rootDir, targetLower, maxDepth = 4, depth = 0) {
  if (!rootDir || depth > maxDepth || !fs.existsSync(rootDir)) return null;
  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return null;
  }
  const subdirs = [];
  for (const ent of entries) {
    if (ent.name === '.obsidian' || ent.name === '.trash' || ent.name === 'node_modules') continue;
    const full = path.join(rootDir, ent.name);
    if (ent.isFile() && ent.name.toLowerCase() === targetLower) return full;
    if (ent.isDirectory()) subdirs.push(full);
  }
  for (const sub of subdirs) {
    const hit = findFileByNameShallow(sub, targetLower, maxDepth, depth + 1);
    if (hit) return hit;
  }
  return null;
}

export function readVaultBinaryAsset(
  config,
  { target, baseFilePath = '', maxBytes = 8 * 1024 * 1024 } = {}
) {
  const cleanTarget = String(target || '').split('|')[0].split('#')[0].trim();
  if (!cleanTarget) {
    return { ok: false, code: 'EMPTY_TARGET', message: '资源路径为空' };
  }
  if (/^(https?:|data:|javascript:|vbscript:)/i.test(cleanTarget)) {
    return { ok: false, code: 'DISALLOWED_SCHEME', message: '禁止读取外部或 data URL 资源' };
  }
  const vaultRoot = path.resolve(config.vaultRoot);
  const draftsDir = path.resolve(config.draftsDir);
  const allowedRoots = [vaultRoot, draftsDir];
  const baseDir = baseFilePath ? path.dirname(path.resolve(baseFilePath)) : vaultRoot;

  let decoded = cleanTarget;
  try {
    decoded = decodeURIComponent(cleanTarget);
  } catch {
    // keep raw string
  }

  const candidates = [];
  if (path.isAbsolute(decoded)) {
    candidates.push(decoded);
  } else {
    candidates.push(path.resolve(baseDir, decoded));
    candidates.push(path.resolve(vaultRoot, decoded));
    candidates.push(path.resolve(vaultRoot, 'assets', decoded));
    candidates.push(path.resolve(vaultRoot, 'assets', 'orca_articles', decoded));
    candidates.push(path.resolve(draftsDir, decoded));
    candidates.push(path.resolve(draftsDir, 'assets', decoded));
    if (config.defaultDir) {
      candidates.push(path.resolve(vaultRoot, config.defaultDir, decoded));
      candidates.push(path.resolve(vaultRoot, config.defaultDir, 'assets', decoded));
    }
  }

  let resolved = null;
  for (const cand of candidates) {
    if (!fs.existsSync(cand)) continue;
    try {
      const stat = fs.statSync(cand);
      if (!stat.isFile()) continue;
      assertWithinRoot(cand, allowedRoots);
      resolved = cand;
      break;
    } catch {
      // skip escaping or unreadable candidate
    }
  }

  if (!resolved && !decoded.includes('/') && !decoded.includes('\\')) {
    const baseLower = path.basename(decoded).toLowerCase();
    const found =
      findFileByNameShallow(baseDir, baseLower, 3) ||
      findFileByNameShallow(path.join(vaultRoot, 'assets'), baseLower, 4) ||
      findFileByNameShallow(vaultRoot, baseLower, 4) ||
      findFileByNameShallow(path.join(draftsDir, 'assets'), baseLower, 4) ||
      findFileByNameShallow(draftsDir, baseLower, 4);
    if (found) {
      try {
        assertWithinRoot(found, allowedRoots);
        resolved = found;
      } catch {
        resolved = null;
      }
    }
  }

  if (!resolved) {
    return { ok: false, code: 'ASSET_NOT_FOUND', message: `未找到本地图片资源：${cleanTarget}` };
  }
  const ext = path.extname(resolved).toLowerCase();
  const mimeType = IMAGE_MIME_MAP[ext];
  if (!mimeType) {
    return { ok: false, code: 'UNSUPPORTED_ASSET_TYPE', message: `不支持的资源格式：${ext || 'unknown'}` };
  }
  const stat = fs.statSync(resolved);
  if (stat.size > maxBytes) {
    return { ok: false, code: 'ASSET_TOO_LARGE', message: `资源超过大小上限（${Math.round(maxBytes / 1024 / 1024)} MiB）` };
  }
  const buf = fs.readFileSync(resolved);
  const relBase = resolved.startsWith(vaultRoot) ? vaultRoot : draftsDir;
  const relPath = path.relative(relBase, resolved).split(path.sep).join('/');
  return {
    ok: true,
    mimeType,
    dataUrl: `data:${mimeType};base64,${buf.toString('base64')}`,
    relPath,
    sizeBytes: stat.size,
  };
}
