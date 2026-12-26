import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertWithinRoot, createVaultDir, normalizeRelDir, toggleScanDir } from './config.mjs';
import { buildMarkdownFileLink, toFileUrl } from './file_url.mjs';
import { computeBodyHash, splitFrontmatter, updateFrontmatterLossless, parseYamlFlat } from './frontmatter.mjs';
import {
  READ_STATUSES,
  REVIEW_STATUSES,
  SOURCE_TYPES,
  extractTitleFromBody,
  findDuplicateBySource,
  getArticleById,
  normalizeSourceUrl,
  scanLibrary,
} from './library.mjs';

const USER_NOTES_HEADING = '## 个人批注与追问';
const ILLEGAL_FILENAME_CHARS_RE = /[\\/:*?"<>|\x00-\x1f]/g;

export function generateArticleId(date = new Date()) {
  const y = String(date.getUTCFullYear());
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const rand = crypto.randomBytes(3).toString('hex');
  return `art_${y}${m}${d}_${rand}`;
}

export function computeSourceFingerprint(sources, title = '') {
  const list = (Array.isArray(sources) ? sources : sources ? [sources] : [])
    .map((s) => normalizeSourceUrl(String(s || '')))
    .filter(Boolean);
  const uniqueSorted = Array.from(new Set(list)).sort();
  const seed = uniqueSorted.length > 0 ? uniqueSorted.join('\n') : String(title || '').trim().toLowerCase();
  const hex = crypto.createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 16);
  return `fp_${hex}`;
}

export function sanitizeFileName(title) {
  const raw = typeof title === 'string' ? title : '';
  const cleaned = raw
    .replace(ILLEGAL_FILENAME_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!cleaned) return 'untitled';
  let truncated = cleaned;
  if (truncated.length > 80) {
    truncated = truncated.slice(0, 80);
    // Avoid splitting a UTF-16 surrogate pair
    const lastCode = truncated.charCodeAt(truncated.length - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      truncated = truncated.slice(0, -1);
    }
    truncated = truncated.replace(/[.\s]+$/, '');
  }
  return truncated || 'untitled';
}

export function atomicWriteFile(filePath, content) {
  const target = path.resolve(filePath);
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(target)}.${process.pid}.${Date.now()}.${crypto.randomBytes(2).toString('hex')}.tmp`);
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, target);
  return target;
}

export function ensureUserNotesSection(body) {
  const text = typeof body === 'string' ? body : '';
  if (text.includes(USER_NOTES_HEADING) || text.includes('<!-- USER_NOTES_START -->')) {
    return text;
  }
  const sep = text.endsWith('\n') ? '\n' : '\n\n';
  return `${text}${sep}${USER_NOTES_HEADING}\n\n<!-- USER_NOTES_START -->\n- \n<!-- USER_NOTES_END -->\n`;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function uniqueDestFile(dir, desiredName) {
  const ext = path.extname(desiredName);
  const stem = path.basename(desiredName, ext);
  let candidate = path.join(dir, desiredName);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem}_${counter}${ext}`);
    counter += 1;
  }
  return candidate;
}

function resolveUniqueMdPath(dir, title, id) {
  const baseName = sanitizeFileName(title);
  let candidate = path.join(dir, `${baseName}.md`);
  if (!fs.existsSync(candidate)) return candidate;
  candidate = path.join(dir, `${baseName}_${id.slice(-6)}.md`);
  if (!fs.existsSync(candidate)) return candidate;
  return path.join(dir, `${baseName}_${id.slice(-6)}_${Date.now()}.md`);
}

function toStringArray(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

function copyAttachmentsAndRewrite({
  attachments,
  destDir,
  allowedRoot,
  mode,
  articleId,
  body,
  sourceDraftAssetDir,
  sourceDraftId,
}) {
  let nextBody = body;
  let copiedCount = 0;

  const rewriteRef = (oldRef, fileName) => {
    const escapedOld = escapeRegExp(oldRef);
    if (mode === 'vault-wiki') {
      const mdImgRe = new RegExp(`!\\[[^\\]]*\\]\\((?:\\./)?${escapedOld}\\)`, 'g');
      nextBody = nextBody.replace(mdImgRe, `![[${fileName}]]`);
      const wikiImgRe = new RegExp(`!\\[\\[(?:\\./)?${escapedOld}(?:\\|[^\\]]*)?\\]\\]`, 'g');
      nextBody = nextBody.replace(wikiImgRe, `![[${fileName}]]`);
      if (nextBody.includes(oldRef)) {
        nextBody = nextBody.split(oldRef).join(`![[${fileName}]]`);
      }
    } else {
      const relRef = `assets/${articleId}/${fileName}`;
      nextBody = nextBody.split(oldRef).join(relRef);
    }
  };

  if (sourceDraftAssetDir && fs.existsSync(sourceDraftAssetDir)) {
    const oldDraftId =
      (typeof sourceDraftId === 'string' && sourceDraftId.trim()) ||
      path.basename(sourceDraftAssetDir);
    const refIds = Array.from(new Set([articleId, oldDraftId].filter(Boolean)));
    const entries = fs.readdirSync(sourceDraftAssetDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const srcPath = path.join(sourceDraftAssetDir, entry.name);
      fs.mkdirSync(destDir, { recursive: true });
      assertWithinRoot(destDir, allowedRoot);
      const destPath = uniqueDestFile(destDir, entry.name);
      fs.copyFileSync(srcPath, destPath);
      const finalName = path.basename(destPath);
      copiedCount += 1;

      const encodedName = encodeURI(entry.name);
      const nameVariants = encodedName !== entry.name ? [entry.name, encodedName] : [entry.name];
      for (const refId of refIds) {
        const needsRelativeRewrite = refId !== articleId || finalName !== entry.name;
        for (const nameVariant of nameVariants) {
          const draftRelRef = `assets/${refId}/${nameVariant}`;
          if (mode === 'vault-wiki') {
            rewriteRef(draftRelRef, finalName);
          } else if (needsRelativeRewrite) {
            rewriteRef(draftRelRef, finalName);
          }
        }
      }
    }
  }

  for (const att of Array.isArray(attachments) ? attachments : []) {
    if (!att || !att.srcPath) continue;
    if (!fs.existsSync(att.srcPath)) {
      throw Object.assign(new Error(`Attachment not found: ${att.srcPath}`), {
        code: 'ATTACHMENT_NOT_FOUND',
      });
    }
    const desiredName = sanitizeFileName(path.basename(att.name || att.srcPath, path.extname(att.name || att.srcPath))) +
      path.extname(att.name || att.srcPath);
    fs.mkdirSync(destDir, { recursive: true });
    assertWithinRoot(destDir, allowedRoot);
    const destPath = uniqueDestFile(destDir, desiredName);
    fs.copyFileSync(att.srcPath, destPath);
    const finalName = path.basename(destPath);
    copiedCount += 1;

    const relRef = mode === 'vault-wiki' ? `![[${finalName}]]` : `assets/${articleId}/${finalName}`;
    if (att.placeholder) {
      nextBody = nextBody.split(att.placeholder).join(relRef);
    }
    if (mode === 'vault-wiki') {
      const mdImgBySrc = new RegExp(`!\\[[^\\]]*\\]\\(${escapeRegExp(att.srcPath)}\\)`, 'g');
      nextBody = nextBody.replace(mdImgBySrc, `![[${finalName}]]`);
      const origName = path.basename(att.name || att.srcPath);
      const mdImgByName = new RegExp(`!\\[[^\\]]*\\]\\((?:[^)]*/)?${escapeRegExp(origName)}\\)`, 'g');
      nextBody = nextBody.replace(mdImgByName, `![[${finalName}]]`);
    } else {
      nextBody = nextBody.split(att.srcPath).join(relRef);
      const origName = path.basename(att.name || att.srcPath);
      const mdImgByName = new RegExp(`(!\\[[^\\]]*\\]\\()(?:\\./)?${escapeRegExp(origName)}(\\))`, 'g');
      nextBody = nextBody.replace(mdImgByName, `$1${relRef}$2`);
    }
  }

  return { body: nextBody, copiedCount };
}

function appendVersionSuffix(title, versionSuffix) {
  const suffix = typeof versionSuffix === 'string' ? versionSuffix.trim() : '';
  if (!suffix) return title;
  const clean = suffix.replace(/^[\s_-]+/, '');
  if (!clean) return title;
  if (title.toLowerCase().includes(clean.toLowerCase())) return title;
  return `${title}_${clean}`;
}

function findMatchingDraftsBySource(config, sourceFingerprint, sources = [], excludeId = undefined) {
  const drafts = scanLibrary(config, { ingested: 'false', includeArchived: false });
  const normSources = (Array.isArray(sources) ? sources : [])
    .map((s) => normalizeSourceUrl(String(s || '')))
    .filter(Boolean);
  const primarySource = normSources[0] || '';
  return drafts.filter((item) => {
    if (!item.isDraft) return false;
    if (excludeId && item.id === excludeId) return false;
    if (sourceFingerprint && item.sourceFingerprint && item.sourceFingerprint === sourceFingerprint) {
      return true;
    }
    if (primarySource) {
      const itemNorms = (item.sources || []).map((s) => normalizeSourceUrl(s)).filter(Boolean);
      if (itemNorms[0] && itemNorms[0] === primarySource) return true;
    }
    return false;
  });
}

function softMoveDraftToSubdir(draftsDir, filePath, subdirName) {
  const destDir = path.join(path.resolve(draftsDir), subdirName);
  assertWithinRoot(destDir, draftsDir);
  fs.mkdirSync(destDir, { recursive: true });
  const destPath = uniqueDestFile(destDir, path.basename(filePath));
  assertWithinRoot(destPath, draftsDir);
  fs.renameSync(filePath, destPath);
  return destPath;
}

export function createDraft(config, payload = {}) {
  const draftsDir = path.resolve(config.draftsDir);
  fs.mkdirSync(draftsDir, { recursive: true });

  const now = new Date().toISOString();
  const rawBody = typeof payload.body === 'string' ? payload.body : '';
  const bodySplit = splitFrontmatter(rawBody);
  const existingFm = bodySplit.hasFrontmatter ? parseYamlFlat(bodySplit.yamlText) : {};
  let finalBody = bodySplit.hasFrontmatter ? bodySplit.body : rawBody;

  if (payload.addUserNotesSection) {
    finalBody = ensureUserNotesSection(finalBody);
  }

  const versionSuffix = typeof payload.versionSuffix === 'string' ? payload.versionSuffix.trim() : '';
  const keepBoth = Boolean(payload.keepBoth) || Boolean(versionSuffix);

  const rawTitle =
    (typeof payload.title === 'string' && payload.title.trim()) ||
    (typeof existingFm.title === 'string' && existingFm.title.trim()) ||
    'Untitled Draft';
  const title = versionSuffix ? appendVersionSuffix(rawTitle, versionSuffix) : rawTitle;
  const sources = toStringArray(payload.sources ?? existingFm.sources);
  const sourceTypeCandidate = payload.sourceType || existingFm.source_type || 'paper';
  const sourceType = SOURCE_TYPES.includes(sourceTypeCandidate) ? sourceTypeCandidate : 'mixed';
  const sourceFingerprint = computeSourceFingerprint(sources, rawTitle);

  let matchedDraft = null;
  let updatedExistingDraft = false;
  let replacedOldPath = null;

  if (!keepBoth) {
    const matchingDrafts = findMatchingDraftsBySource(config, sourceFingerprint, sources);
    if (matchingDrafts.length > 0 && !(payload.id && payload.id !== matchingDrafts[0].id)) {
      matchedDraft = matchingDrafts[0];
      updatedExistingDraft = true;
      // Clean up any extra duplicate drafts beyond the primary matched draft
      for (let i = 1; i < matchingDrafts.length; i += 1) {
        try {
          softMoveDraftToSubdir(draftsDir, matchingDrafts[i].filePath, '_replaced');
        } catch {
          // ignore cleanup failure
        }
      }
    } else if (sources.length > 0) {
      const normalizedSources = sources.map((s) => normalizeSourceUrl(s)).filter(Boolean);
      const primarySource = normalizedSources[0] || '';
      const existingIngested = scanLibrary(config, { ingested: 'true', includeArchived: false }).find(
        (item) => {
          if (item.sourceFingerprint && item.sourceFingerprint === sourceFingerprint) return true;
          const itemPrimary = (item.sources || []).map((s) => normalizeSourceUrl(s)).filter(Boolean)[0] || '';
          return Boolean(primarySource && itemPrimary && primarySource === itemPrimary);
        }
      );
      if (existingIngested) {
        return {
          ok: false,
          code: 'ALREADY_INGESTED',
          message: `该信源已入库为《${existingIngested.title}》（${existingIngested.id}），默认只保留一份；请改用局部 patch 修订，或显式指定 keepBoth / versionSuffix 保留多版`,
          existing: existingIngested,
        };
      }
    }
  }

  const id =
    (matchedDraft && matchedDraft.id) ||
    (typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : generateArticleId());

  const assetDestDir = path.join(draftsDir, 'assets', id);
  const attResult = copyAttachmentsAndRewrite({
    attachments: payload.attachments,
    destDir: assetDestDir,
    allowedRoot: draftsDir,
    mode: 'relative',
    articleId: id,
    body: finalBody,
  });
  finalBody = attResult.body;

  const lastAgentHash = computeBodyHash(finalBody);
  const fmUpdates = {
    ...existingFm,
    id,
    title,
    source_title:
      payload.sourceTitle ?? (matchedDraft ? matchedDraft.sourceTitle : existingFm.source_title) ?? rawTitle,
    source_type: sourceType,
    sources,
    source_fingerprint: sourceFingerprint,
    ingested: false,
    read_status: READ_STATUSES.includes(payload.readStatus)
      ? payload.readStatus
      : matchedDraft
        ? matchedDraft.readStatus
        : 'unread',
    review_status: REVIEW_STATUSES.includes(payload.reviewStatus)
      ? payload.reviewStatus
      : matchedDraft
        ? matchedDraft.reviewStatus
        : 'pending',
    template_id:
      payload.templateId ??
      existingFm.template_id ??
      (matchedDraft ? matchedDraft.templateId : config.defaultTemplateId ?? ''),
    template_version:
      payload.templateVersion ??
      existingFm.template_version ??
      (matchedDraft ? matchedDraft.templateVersion : 'v1.0'),
    tags: toStringArray(payload.tags ?? existingFm.tags ?? (matchedDraft ? matchedDraft.tags : [])),
    related: toStringArray(payload.related ?? existingFm.related ?? (matchedDraft ? matchedDraft.related : [])),
    bot_chat_id: payload.botChatId ?? existingFm.bot_chat_id ?? (matchedDraft ? matchedDraft.botChatId : ''),
    last_agent_hash: lastAgentHash,
    archived: false,
    created_at: existingFm.created_at || (matchedDraft ? matchedDraft.createdAt : now),
    updated_at: now,
  };

  const content = updateFrontmatterLossless(finalBody, fmUpdates);
  let filePath;
  if (matchedDraft && sanitizeFileName(title) === path.basename(matchedDraft.filePath).replace(/\.md$/i, '')) {
    filePath = matchedDraft.filePath;
  } else {
    filePath = resolveUniqueMdPath(draftsDir, title, id);
  }
  assertWithinRoot(filePath, draftsDir);
  atomicWriteFile(filePath, content);

  if (matchedDraft && path.resolve(matchedDraft.filePath) !== path.resolve(filePath) && fs.existsSync(matchedDraft.filePath)) {
    replacedOldPath = softMoveDraftToSubdir(draftsDir, matchedDraft.filePath, '_replaced');
  }

  const article = getArticleById(config, id, { includeBody: false, includeArchived: false });
  const fileUrl = article?.fileUrl || toFileUrl(filePath);
  const markdownLink = article?.markdownLink || buildMarkdownFileLink(title, filePath);
  return {
    ok: true,
    id,
    filePath,
    fileUrl,
    markdownLink,
    attachmentCount: attResult.copiedCount,
    updatedExistingDraft,
    replacedOldPath,
    article,
  };
}

export function ingestArticle(config, payload = {}) {
  const now = new Date().toISOString();
  const targetDir = normalizeRelDir(payload.targetDir || payload.dir || config.defaultDir);
  const vaultRoot = path.resolve(config.vaultRoot);
  const targetAbsDir = path.join(vaultRoot, targetDir);
  assertWithinRoot(targetAbsDir, vaultRoot);

  let effectiveConfig = config;
  if (payload.createSubdir) {
    const created = createVaultDir(config, targetDir, {
      addToScanDirs: true,
      configPath: payload.configPath,
    });
    effectiveConfig = created.config;
  } else {
    fs.mkdirSync(targetAbsDir, { recursive: true });
    assertWithinRoot(targetAbsDir, vaultRoot);
    if (!effectiveConfig.scanDirs.includes(targetDir)) {
      effectiveConfig = {
        ...effectiveConfig,
        scanDirs: [...effectiveConfig.scanDirs, targetDir],
      };
    }
  }

  let draftRecord = null;
  let sourceRaw = '';
  let sourceFm = {};
  let sourceBody = '';
  let sourceDraftAssetDir = null;

  if (payload.draftId) {
    draftRecord = getArticleById(effectiveConfig, payload.draftId, {
      includeBody: true,
      includeArchived: false,
    });
    if (!draftRecord) {
      return {
        ok: false,
        code: 'DRAFT_NOT_FOUND',
        message: `Draft not found: ${payload.draftId}`,
      };
    }
    sourceRaw = draftRecord.raw;
    sourceFm = draftRecord.frontmatter || {};
    sourceBody = draftRecord.body;
    const candidateAssetDir = path.join(path.resolve(config.draftsDir), 'assets', draftRecord.id);
    if (fs.existsSync(candidateAssetDir)) {
      sourceDraftAssetDir = candidateAssetDir;
    }
  } else if (payload.articlePath) {
    const fileContent = fs.readFileSync(payload.articlePath, 'utf8');
    const split = splitFrontmatter(fileContent);
    sourceRaw = fileContent;
    sourceFm = split.hasFrontmatter ? parseYamlFlat(split.yamlText) : {};
    sourceBody = split.hasFrontmatter ? split.body : fileContent;
  } else {
    const rawBody = typeof payload.body === 'string' ? payload.body : '';
    const split = splitFrontmatter(rawBody);
    sourceRaw = rawBody;
    sourceFm = split.hasFrontmatter ? parseYamlFlat(split.yamlText) : {};
    sourceBody = split.hasFrontmatter ? split.body : rawBody;
  }

  const versionSuffix = typeof payload.versionSuffix === 'string' ? payload.versionSuffix.trim() : '';
  const keepBoth = Boolean(payload.keepBoth) || Boolean(versionSuffix);
  const allowDuplicate = Boolean(payload.allowDuplicate) || keepBoth;

  const id =
    (keepBoth && draftRecord ? generateArticleId() : (draftRecord && draftRecord.id)) ||
    (typeof payload.id === 'string' && payload.id.trim()) ||
    (typeof sourceFm.id === 'string' && sourceFm.id.trim()) ||
    generateArticleId();

  const rawTitle =
    (typeof payload.title === 'string' && payload.title.trim()) ||
    (draftRecord && draftRecord.title) ||
    (typeof sourceFm.title === 'string' && sourceFm.title.trim()) ||
    'Untitled Article';
  const title = versionSuffix ? appendVersionSuffix(rawTitle, versionSuffix) : rawTitle;

  const sources = toStringArray(payload.sources ?? (draftRecord ? draftRecord.sources : sourceFm.sources));
  const sourceTypeCandidate =
    payload.sourceType || (draftRecord ? draftRecord.sourceType : sourceFm.source_type) || 'mixed';
  const sourceType = SOURCE_TYPES.includes(sourceTypeCandidate) ? sourceTypeCandidate : 'mixed';
  const sourceFingerprint =
    (draftRecord && draftRecord.sourceFingerprint && !payload.sources
      ? draftRecord.sourceFingerprint
      : computeSourceFingerprint(sources, rawTitle));

  const partialSourceOverlap = [];
  if (!allowDuplicate) {
    const excludeId = draftRecord ? draftRecord.id : undefined;
    const normalizedSources = sources.map((s) => normalizeSourceUrl(s)).filter(Boolean);
    const primarySource = normalizedSources[0] || '';
    const ingestedArticles = scanLibrary(effectiveConfig, {
      ingested: 'true',
      includeArchived: false,
    });

    let blockingFingerprintMatch = null;
    let blockingPrimaryMatch = null;

    for (const item of ingestedArticles) {
      if (excludeId && item.id === excludeId) continue;
      if (item.archived) continue;
      if (item.isDraft && !item.ingested) continue;

      const itemNormalizedSources = (item.sources || [])
        .map((s) => normalizeSourceUrl(s))
        .filter(Boolean);
      const itemPrimarySource = itemNormalizedSources[0] || '';
      const itemSourceSet = new Set(itemNormalizedSources);
      const overlappedUrls = Array.from(
        new Set(normalizedSources.filter((u) => itemSourceSet.has(u)))
      );

      const sameFingerprint = Boolean(
        sourceFingerprint && item.sourceFingerprint && item.sourceFingerprint === sourceFingerprint
      );
      const samePrimary = Boolean(
        primarySource && itemPrimarySource && primarySource === itemPrimarySource
      );

      if (sameFingerprint) {
        if (!blockingFingerprintMatch) {
          blockingFingerprintMatch = { item, overlappedUrls };
        }
      } else if (samePrimary) {
        if (!blockingPrimaryMatch) {
          blockingPrimaryMatch = { item, overlappedUrls };
        }
      } else if (overlappedUrls.length > 0) {
        partialSourceOverlap.push({
          articleId: item.id,
          title: item.title,
          relPath: item.relPath,
          overlappedUrls,
        });
      }
    }

    const blocking = blockingFingerprintMatch || blockingPrimaryMatch;
    if (blocking) {
      const { item: existing, overlappedUrls } = blocking;
      const errorMsg = `该主要来源已入库为《${existing.title}》（${existing.id}），默认不重复入库；如需保留两份，请启用 allowDuplicate / keepBoth 重试。`;
      return {
        ok: false,
        code: 'DUPLICATE_SOURCE',
        error: errorMsg,
        message: errorMsg,
        duplicateArticleId: existing.id,
        duplicateTitle: existing.title,
        duplicateRelPath: existing.relPath,
        overlappedUrls,
        existing,
      };
    }
  }

  const attachmentMode =
    payload.attachmentMode === 'vault-wiki' || payload.attachmentMode === 'relative'
      ? payload.attachmentMode
      : effectiveConfig.attachmentMode || 'relative';
  const assetDestDir =
    attachmentMode === 'vault-wiki'
      ? path.join(vaultRoot, 'assets', 'orca_articles', id)
      : path.join(targetAbsDir, 'assets', id);

  const attResult = copyAttachmentsAndRewrite({
    attachments: payload.attachments,
    destDir: assetDestDir,
    allowedRoot: vaultRoot,
    mode: attachmentMode,
    articleId: id,
    body: sourceBody,
    sourceDraftAssetDir,
    sourceDraftId: draftRecord ? draftRecord.id : undefined,
  });
  const finalBody = attResult.body;
  const lastAgentHash = computeBodyHash(finalBody);

  const fmUpdates = {
    ...sourceFm,
    id,
    title,
    source_title:
      payload.sourceTitle ?? (draftRecord ? draftRecord.sourceTitle : sourceFm.source_title) ?? title,
    source_type: sourceType,
    sources,
    source_fingerprint: sourceFingerprint,
    ingested: true,
    read_status: READ_STATUSES.includes(payload.readStatus)
      ? payload.readStatus
      : READ_STATUSES.includes(sourceFm.read_status)
        ? sourceFm.read_status
        : 'unread',
    review_status: REVIEW_STATUSES.includes(payload.reviewStatus)
      ? payload.reviewStatus
      : REVIEW_STATUSES.includes(sourceFm.review_status)
        ? sourceFm.review_status
        : 'pending',
    template_id:
      payload.templateId ?? (draftRecord ? draftRecord.templateId : sourceFm.template_id) ?? '',
    template_version:
      payload.templateVersion ??
      (draftRecord ? draftRecord.templateVersion : sourceFm.template_version) ??
      '',
    tags: toStringArray(payload.tags ?? (draftRecord ? draftRecord.tags : sourceFm.tags)),
    related: toStringArray(payload.related ?? (draftRecord ? draftRecord.related : sourceFm.related)),
    bot_chat_id:
      payload.botChatId ?? (draftRecord ? draftRecord.botChatId : sourceFm.bot_chat_id) ?? '',
    last_agent_hash: lastAgentHash,
    archived: false,
    created_at: sourceFm.created_at || (draftRecord && draftRecord.createdAt) || now,
    updated_at: now,
  };

  let content;
  if (sourceRaw && finalBody === sourceBody && splitFrontmatter(sourceRaw).hasFrontmatter) {
    content = updateFrontmatterLossless(sourceRaw, fmUpdates);
  } else {
    content = updateFrontmatterLossless(finalBody, fmUpdates);
  }

  const destPath = resolveUniqueMdPath(targetAbsDir, title, id);
  assertWithinRoot(destPath, vaultRoot);
  atomicWriteFile(destPath, content);

  let draftArchivedPath = null;
  const cleanedDraftPaths = [];
  const draftsDir = path.resolve(config.draftsDir);
  if (draftRecord && fs.existsSync(draftRecord.filePath)) {
    draftArchivedPath = softMoveDraftToSubdir(draftsDir, draftRecord.filePath, '_ingested');
    cleanedDraftPaths.push(draftArchivedPath);
  }
  if (!keepBoth) {
    const staleDrafts = findMatchingDraftsBySource(
      effectiveConfig,
      sourceFingerprint,
      sources,
      draftRecord ? draftRecord.id : undefined
    );
    for (const stale of staleDrafts) {
      if (fs.existsSync(stale.filePath)) {
        try {
          cleanedDraftPaths.push(softMoveDraftToSubdir(draftsDir, stale.filePath, '_ingested'));
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  const article = getArticleById(effectiveConfig, id, { includeBody: false, includeArchived: false });
  const fileUrl = article?.fileUrl || toFileUrl(destPath);
  const markdownLink = article?.markdownLink || buildMarkdownFileLink(title, destPath);
  const result = {
    ok: true,
    id,
    filePath: destPath,
    fileUrl,
    markdownLink,
    relPath: path.relative(vaultRoot, destPath).split(path.sep).join('/'),
    targetDir,
    attachmentMode,
    attachmentCount: attResult.copiedCount,
    draftArchivedPath,
    cleanedDraftPaths,
    article,
  };
  if (partialSourceOverlap.length > 0) {
    result.partialSourceOverlap = partialSourceOverlap;
    result.warnings = partialSourceOverlap.map(
      (o) => `与已入库文章《${o.title}》（${o.articleId}）共享次要参考来源：${o.overlappedUrls.join('、')}`
    );
  }
  return result;
}

export function setArticleStatus(config, { id, readStatus, reviewStatus, botChatId, tags } = {}) {
  if (readStatus !== undefined && !READ_STATUSES.includes(readStatus)) {
    return {
      ok: false,
      code: 'INVALID_READ_STATUS',
      message: `Invalid readStatus "${readStatus}". Allowed: ${READ_STATUSES.join(', ')}`,
    };
  }
  if (reviewStatus !== undefined && !REVIEW_STATUSES.includes(reviewStatus)) {
    return {
      ok: false,
      code: 'INVALID_REVIEW_STATUS',
      message: `Invalid reviewStatus "${reviewStatus}". Allowed: ${REVIEW_STATUSES.join(', ')}`,
    };
  }

  const article = getArticleById(config, id, { includeBody: true, includeArchived: true });
  if (!article) {
    return {
      ok: false,
      code: 'ARTICLE_NOT_FOUND',
      message: `Article not found: ${id}`,
    };
  }

  const updates = {
    updated_at: new Date().toISOString(),
  };
  if (readStatus !== undefined) updates.read_status = readStatus;
  if (reviewStatus !== undefined) updates.review_status = reviewStatus;
  if (botChatId !== undefined) updates.bot_chat_id = String(botChatId);
  if (tags !== undefined) updates.tags = toStringArray(tags);

  const nextContent = updateFrontmatterLossless(article.raw, updates);
  const root = article.isDraft ? config.draftsDir : config.vaultRoot;
  assertWithinRoot(article.filePath, root);
  atomicWriteFile(article.filePath, nextContent);

  const updated = getArticleById(config, id, { includeBody: false, includeArchived: true });
  return {
    ok: true,
    id,
    filePath: article.filePath,
    fileUrl: updated?.fileUrl || toFileUrl(article.filePath),
    markdownLink: updated?.markdownLink || buildMarkdownFileLink(updated?.title || article.title, article.filePath),
    article: updated,
  };
}

export function saveUserDirectEdit(config, { id, body } = {}) {
  if (typeof body !== 'string') {
    return {
      ok: false,
      code: 'INVALID_BODY',
      message: 'Body must be a string',
    };
  }
  const article = getArticleById(config, id, { includeBody: true, includeArchived: true });
  if (!article) {
    return {
      ok: false,
      code: 'ARTICLE_NOT_FOUND',
      message: `Article not found: ${id}`,
    };
  }
  const allowedRoot = article.isDraft ? config.draftsDir : config.vaultRoot;
  assertWithinRoot(article.filePath, allowedRoot);

  const now = new Date().toISOString();
  const nextHash = computeBodyHash(body);
  const split = splitFrontmatter(article.raw);
  let nextRaw;
  if (split.hasFrontmatter) {
    const headerRaw = article.raw.slice(0, article.raw.length - split.body.length);
    const updatedHeader = updateFrontmatterLossless(headerRaw, {
      last_agent_hash: nextHash,
      updated_at: now,
    });
    nextRaw = updatedHeader + body;
  } else {
    nextRaw = updateFrontmatterLossless(body, {
      id: article.id,
      last_agent_hash: nextHash,
      updated_at: now,
    });
  }

  atomicWriteFile(article.filePath, nextRaw);
  const updated = getArticleById(config, id, { includeBody: false, includeArchived: true });
  return {
    ok: true,
    id: article.id,
    filePath: article.filePath,
    fileUrl: updated?.fileUrl || toFileUrl(article.filePath),
    markdownLink: updated?.markdownLink || buildMarkdownFileLink(updated?.title || article.title, article.filePath),
    lastAgentHash: nextHash,
    article: updated,
  };
}

export function archiveArticle(config, { id } = {}) {
  const article = getArticleById(config, id, { includeBody: true, includeArchived: true });
  if (!article) {
    return {
      ok: false,
      code: 'ARTICLE_NOT_FOUND',
      message: `Article not found: ${id}`,
    };
  }

  const root = path.resolve(article.isDraft ? config.draftsDir : config.vaultRoot);
  assertWithinRoot(article.filePath, root);

  const archiveDirName = config.archiveDirName || '_archive';
  const archiveDir = path.join(root, archiveDirName);
  assertWithinRoot(archiveDir, root);
  fs.mkdirSync(archiveDir, { recursive: true });

  const baseName = path.basename(article.filePath);
  const ext = /\.md$/i.test(baseName) ? baseName.slice(-3) : path.extname(baseName);
  const stem = ext ? baseName.slice(0, -ext.length) : baseName;
  let destPath = path.join(archiveDir, baseName);
  if (fs.existsSync(destPath)) {
    const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
    destPath = path.join(archiveDir, `${stem}_${stamp}${ext}`);
  }
  assertWithinRoot(destPath, root);

  const nextContent = updateFrontmatterLossless(article.raw, {
    archived: true,
    updated_at: new Date().toISOString(),
  });
  atomicWriteFile(destPath, nextContent);
  if (path.resolve(destPath) !== path.resolve(article.filePath)) {
    fs.unlinkSync(article.filePath);
  }

  const updated = getArticleById(config, id, { includeBody: false, includeArchived: true });
  return {
    ok: true,
    id,
    oldPath: article.filePath,
    filePath: destPath,
    fileUrl: updated?.fileUrl || toFileUrl(destPath),
    markdownLink: updated?.markdownLink || buildMarkdownFileLink(updated?.title || article.title, destPath),
    archived: true,
    article: updated,
  };
}

export function renameDraft(config, { id, newTitle } = {}) {
  const article = getArticleById(config, id, { includeBody: true, includeArchived: true });
  if (!article) {
    return {
      ok: false,
      code: 'ARTICLE_NOT_FOUND',
      message: `Article not found: ${id}`,
    };
  }

  if (!article.isDraft || article.ingested) {
    return {
      ok: false,
      code: 'CANNOT_RENAME_INGESTED',
      message: '已入库文章请在 Obsidian 中重命名以自动维护全库双链',
    };
  }

  const cleanTitle = typeof newTitle === 'string' ? newTitle.trim() : '';
  if (!cleanTitle) {
    return {
      ok: false,
      code: 'INVALID_TITLE',
      message: 'New title must be a non-empty string',
    };
  }

  const draftsDir = path.resolve(config.draftsDir);
  assertWithinRoot(article.filePath, draftsDir);

  const dir = path.dirname(article.filePath);
  let destPath = path.join(dir, `${sanitizeFileName(cleanTitle)}.md`);
  if (path.resolve(destPath) !== path.resolve(article.filePath) && fs.existsSync(destPath)) {
    destPath = resolveUniqueMdPath(dir, cleanTitle, id);
  }
  assertWithinRoot(destPath, draftsDir);

  const nextContent = updateFrontmatterLossless(article.raw, {
    title: cleanTitle,
    updated_at: new Date().toISOString(),
  });
  atomicWriteFile(destPath, nextContent);
  if (path.resolve(destPath) !== path.resolve(article.filePath)) {
    fs.unlinkSync(article.filePath);
  }

  const updated = getArticleById(config, id, { includeBody: false, includeArchived: true });
  return {
    ok: true,
    id,
    oldPath: article.filePath,
    filePath: destPath,
    fileUrl: updated?.fileUrl || toFileUrl(destPath),
    markdownLink: updated?.markdownLink || buildMarkdownFileLink(cleanTitle, destPath),
    title: cleanTitle,
    article: updated,
  };
}

function validateVaultRelMdPath(vaultRoot, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0')) {
    const err = new Error(`Invalid relative file path: "${String(relPath)}"`);
    err.code = 'PATH_OUTSIDE_SANDBOX';
    throw err;
  }
  const trimmed = relPath.trim();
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
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) {
    const err = new Error(`Path traversal is not allowed: "${relPath}"`);
    err.code = 'PATH_OUTSIDE_SANDBOX';
    throw err;
  }
  const cleanRel = parts.join('/');
  if (!cleanRel.toLowerCase().endsWith('.md')) {
    const err = new Error(`Only Markdown (.md) files are supported: "${cleanRel}"`);
    err.code = 'INVALID_FILE_TYPE';
    throw err;
  }
  const absPath = path.join(path.resolve(vaultRoot), cleanRel);
  assertWithinRoot(absPath, vaultRoot);
  return { cleanRel, absPath };
}

export function saveVaultFileDirect(config, { relPath, body } = {}) {
  if (typeof body !== 'string') {
    return {
      ok: false,
      code: 'INVALID_BODY',
      message: 'Body must be a string',
    };
  }
  const vaultRoot = path.resolve(config.vaultRoot);
  const { cleanRel, absPath } = validateVaultRelMdPath(vaultRoot, relPath);
  if (!fs.existsSync(absPath)) {
    return {
      ok: false,
      code: 'VAULT_FILE_NOT_FOUND',
      message: `Vault file not found: ${cleanRel}`,
    };
  }
  const existingRaw = fs.readFileSync(absPath, 'utf8');
  const split = splitFrontmatter(existingRaw);
  const fm = split.hasFrontmatter ? parseYamlFlat(split.yamlText) : {};
  const isManaged = Boolean(
    (typeof fm.id === 'string' && fm.id.trim()) ||
      (typeof fm.last_agent_hash === 'string' && fm.last_agent_hash.trim())
  );

  let nextRaw;
  if (isManaged && split.hasFrontmatter) {
    const headerRaw = existingRaw.slice(0, existingRaw.length - split.body.length);
    const updatedHeader = updateFrontmatterLossless(headerRaw, {
      last_agent_hash: computeBodyHash(body),
      updated_at: new Date().toISOString(),
    });
    nextRaw = updatedHeader + body;
  } else if (split.hasFrontmatter) {
    // Native Obsidian note: preserve existing YAML frontmatter header byte-for-byte
    const headerRaw = existingRaw.slice(0, existingRaw.length - split.body.length);
    nextRaw = headerRaw + body;
  } else {
    // Native Obsidian note without frontmatter: NEVER inject research metadata
    nextRaw = body;
  }

  atomicWriteFile(absPath, nextRaw);
  const stat = fs.statSync(absPath);
  return {
    ok: true,
    relPath: cleanRel,
    filePath: absPath,
    isManaged,
    mtimeMs: stat.mtimeMs,
  };
}

export function adoptVaultFile(
  config,
  { relPath, readStatus = 'unread', reviewStatus = 'pending', addToScanDirs = true, configPath } = {}
) {
  const vaultRoot = path.resolve(config.vaultRoot);
  const { cleanRel, absPath } = validateVaultRelMdPath(vaultRoot, relPath);
  if (!fs.existsSync(absPath)) {
    return {
      ok: false,
      code: 'VAULT_FILE_NOT_FOUND',
      message: `Vault file not found: ${cleanRel}`,
    };
  }

  const raw = fs.readFileSync(absPath, 'utf8');
  const split = splitFrontmatter(raw);
  const fm = split.hasFrontmatter ? parseYamlFlat(split.yamlText) : {};
  const dirRaw = path.posix.dirname(cleanRel);
  const dir = dirRaw === '.' ? '' : dirRaw;

  let nextConfig = config;
  let scanDirs = Array.isArray(config.scanDirs) ? [...config.scanDirs] : [];
  if (addToScanDirs && dir) {
    try {
      const toggled = toggleScanDir(config, dir, true, { configPath });
      nextConfig = toggled.config;
      scanDirs = toggled.scanDirs;
    } catch {
      // ignore if dir cannot be added
    }
  }

  if (typeof fm.id === 'string' && fm.id.trim()) {
    const existingId = fm.id.trim();
    const article = getArticleById(nextConfig, existingId, { includeBody: false, includeArchived: true });
    return {
      ok: true,
      alreadyManaged: true,
      id: existingId,
      relPath: cleanRel,
      filePath: absPath,
      dir,
      article,
      scanDirs,
    };
  }

  const id = generateArticleId();
  const title =
    typeof fm.title === 'string' && fm.title.trim()
      ? fm.title.trim()
      : extractTitleFromBody(split.body, absPath);
  const safeRead = READ_STATUSES.includes(readStatus) ? readStatus : 'unread';
  const safeReview = REVIEW_STATUSES.includes(reviewStatus) ? reviewStatus : 'pending';
  const now = new Date().toISOString();

  const nextContent = updateFrontmatterLossless(raw, {
    id,
    title,
    source_type: typeof fm.source_type === 'string' && fm.source_type.trim() ? fm.source_type.trim() : 'mixed',
    ingested: true,
    read_status: safeRead,
    review_status: safeReview,
    last_agent_hash: computeBodyHash(split.body),
    updated_at: now,
  });
  atomicWriteFile(absPath, nextContent);

  const article = getArticleById(nextConfig, id, { includeBody: false, includeArchived: true });
  return {
    ok: true,
    alreadyManaged: false,
    id,
    relPath: cleanRel,
    filePath: absPath,
    dir,
    article,
    scanDirs,
  };
}
