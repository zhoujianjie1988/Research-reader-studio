import fs from 'node:fs';
import path from 'node:path';
import { assertWithinRoot, getBundledKitDir } from './config.mjs';
import { parseYamlFlat, splitFrontmatter, updateFrontmatterLossless } from './frontmatter.mjs';
import { atomicWriteFile } from './ingest.mjs';
import { createUnifiedDiff } from './patch.mjs';

const VERSION_RE = /^v?\d+\.\d+(?:\.\d+)?$/i;
const TEMPLATE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const PAPER_HOST_RE = /(arxiv\.org|openreview\.net|aclweb\.org|biorxiv\.org|medrxiv\.org|semanticscholar\.org|doi\.org|proceedings\.mlr\.press)/i;
const COMMENT_HOST_RE = /(x\.com|twitter\.com|zhihu\.com|reddit\.com|news\.ycombinator\.com|mp\.weixin\.qq\.com)/i;
const BLOG_HOST_RE = /(substack\.com|medium\.com|lilianweng\.github\.io|distill\.pub|huggingface\.co\/blog)/i;

function compareVersions(a, b) {
  const partsA = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const partsB = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (partsA[i] || 0) - (partsB[i] || 0);
    if (diff !== 0) return diff;
  }
  return String(a || '').localeCompare(String(b || ''));
}

function toStringArray(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

function parseTemplateFileName(fileName) {
  const stem = path.basename(fileName, '.md');
  const m = /^(.+?)\.(v\d+\.\d+(?:\.\d+)?)$/i.exec(stem);
  if (m) {
    return { templateId: m[1], version: m[2] };
  }
  return { templateId: stem, version: 'v1.0' };
}

function readTemplatesFromDir(templatesDir, source) {
  if (!templatesDir || !fs.existsSync(templatesDir)) return [];
  const results = [];
  let entries;
  try {
    entries = fs.readdirSync(templatesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
    const filePath = path.join(templatesDir, entry.name);
    const raw = fs.readFileSync(filePath, 'utf8');
    const split = splitFrontmatter(raw);
    const fm = split.hasFrontmatter ? parseYamlFlat(split.yamlText) : {};
    const inferred = parseTemplateFileName(entry.name);

    results.push({
      templateId:
        typeof fm.template_id === 'string' && fm.template_id.trim()
          ? fm.template_id.trim()
          : inferred.templateId,
      version:
        typeof fm.version === 'string' && fm.version.trim()
          ? fm.version.trim()
          : inferred.version,
      name:
        typeof fm.name === 'string' && fm.name.trim()
          ? fm.name.trim()
          : inferred.templateId,
      precision:
        typeof fm.precision === 'string' && fm.precision.trim()
          ? fm.precision.trim()
          : inferDefaultPrecision(fm.template_id || inferred.templateId),
      domain: typeof fm.domain === 'string' ? fm.domain.trim() : '',
      description: typeof fm.description === 'string' ? fm.description.trim() : '',
      summaryFocus: typeof fm.summary_focus === 'string' ? fm.summary_focus.trim() : '',
      searchDirections: toStringArray(fm.search_directions),
      preferredSources: toStringArray(fm.preferred_sources),
      status:
        typeof fm.status === 'string' && fm.status.trim()
          ? fm.status.trim()
          : 'active',
      matchKeywords: toStringArray(fm.match_keywords),
      sourceTypes: toStringArray(fm.source_types),
      changelog: typeof fm.changelog === 'string' ? fm.changelog : '',
      filePath,
      fileName: entry.name,
      source,
    });
  }
  return results;
}

function inferDefaultPrecision(templateId) {
  const id = String(templateId || '').toLowerCase();
  if (id.includes('quick') || id.includes('brief')) return '速览级';
  if (id.includes('paper')) return '硬核级';
  if (id.includes('tech') || id.includes('arch')) return '工程级';
  if (id.includes('biz') || id.includes('opinion')) return '核查级';
  if (id.includes('industry') || id.includes('market')) return '调研级';
  if (id.includes('cross') || id.includes('insight')) return '综合级';
  if (id.includes('video') || id.includes('script')) return '创作级';
  return '精读级';
}

export function nextMinorVersion(version = 'v1.0') {
  const cleaned = String(version || 'v1.0').trim().replace(/^v/i, '');
  const parts = cleaned.split('.').map((n) => parseInt(n, 10) || 0);
  const major = parts[0] ?? 1;
  const minor = (parts[1] ?? 0) + 1;
  return `v${major}.${minor}`;
}

function nextAvailableMinorVersion(config, templateId, baseVersion = 'v1.0') {
  const existing = new Set(
    listTemplates(config)
      .filter((t) => t.templateId === templateId)
      .map((t) => t.version.toLowerCase())
  );
  let candidate = nextMinorVersion(baseVersion);
  let guard = 0;
  while (existing.has(candidate.toLowerCase()) && guard < 100) {
    candidate = nextMinorVersion(candidate);
    guard += 1;
  }
  return candidate;
}

function ensureInheritanceNote(body) {
  const trimmed = String(body || '').trim();
  if (!trimmed) {
    return '> 继承关系：强制继承 `kit/core/base-pipeline.md` 与 `kit/core/personal-style.md`。不得削弱证据溯源、格式规范、隐私红线与 `USER_NOTES` 保护区。\n';
  }
  if (trimmed.includes('base-pipeline.md')) {
    return trimmed;
  }
  return `> 继承关系：强制继承 \`kit/core/base-pipeline.md\` 与 \`kit/core/personal-style.md\`。不得削弱证据溯源、格式规范、隐私红线与 \`USER_NOTES\` 保护区。\n\n${trimmed}`;
}

export function listTemplates(config) {
  const bundledDir = path.join(getBundledKitDir(), 'templates');
  const userDir = config?.templatesDir ? path.resolve(config.templatesDir) : '';
  const merged = new Map();

  for (const tpl of readTemplatesFromDir(bundledDir, 'bundled')) {
    merged.set(`${tpl.templateId}@${tpl.version}`, tpl);
  }
  if (userDir) {
    for (const tpl of readTemplatesFromDir(userDir, 'user')) {
      merged.set(`${tpl.templateId}@${tpl.version}`, tpl);
    }
  }

  const results = Array.from(merged.values());
  results.sort((a, b) => {
    const idCmp = a.templateId.localeCompare(b.templateId);
    if (idCmp !== 0) return idCmp;
    return compareVersions(a.version, b.version);
  });

  return results;
}

function readOptionalFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return '';
  }
}

export function getTemplate(config, templateId, version) {
  const all = listTemplates(config).filter((t) => t.templateId === templateId);
  if (all.length === 0) return null;

  let chosen;
  if (version) {
    chosen = all.find((t) => t.version === version);
  } else {
    const active = all.filter((t) => t.status === 'active');
    const pool = active.length > 0 ? active : all;
    chosen = [...pool].sort((a, b) => compareVersions(b.version, a.version))[0];
  }

  if (!chosen) return null;

  const raw = fs.readFileSync(chosen.filePath, 'utf8');
  const split = splitFrontmatter(raw);
  const coreDir = config?.coreDir ? path.resolve(config.coreDir) : '';
  const bundledCoreDir = path.join(getBundledKitDir(), 'core');
  const basePipeline =
    readOptionalFile(coreDir ? path.join(coreDir, 'base-pipeline.md') : '') ||
    readOptionalFile(path.join(bundledCoreDir, 'base-pipeline.md'));
  const personalStyle =
    readOptionalFile(coreDir ? path.join(coreDir, 'personal-style.md') : '') ||
    readOptionalFile(path.join(bundledCoreDir, 'personal-style.md'));
  const composedPrompt = [basePipeline, personalStyle, split.body.trim()].filter(Boolean).join('\n\n---\n\n');

  return {
    ...chosen,
    raw,
    body: split.body,
    basePipeline,
    personalStyle,
    composedPrompt,
  };
}

export function recommendTemplate(config, { title = '', url = '', sourceType = '', text = '' } = {}) {
  const all = listTemplates(config);
  const activeOnly = all.filter((t) => t.status === 'active');
  const pool = activeOnly.length > 0 ? activeOnly : all;
  // Deduplicate to latest version per templateId
  const latestMap = new Map();
  for (const tpl of pool) {
    const prev = latestMap.get(tpl.templateId);
    if (!prev) {
      latestMap.set(tpl.templateId, tpl);
    } else if (tpl.status === 'active' && prev.status !== 'active') {
      latestMap.set(tpl.templateId, tpl);
    } else if (tpl.status === prev.status && compareVersions(tpl.version, prev.version) > 0) {
      latestMap.set(tpl.templateId, tpl);
    }
  }

  const combined = `${title}\n${url}\n${text}`.toLowerCase();
  const normSourceType = String(sourceType || '').trim().toLowerCase();
  const isPaperUrl = PAPER_HOST_RE.test(url) || /\.pdf($|[?#])/i.test(url);
  const isCommentUrl = COMMENT_HOST_RE.test(url);
  const isBlogUrl = BLOG_HOST_RE.test(url);

  const candidates = [];
  for (const tpl of latestMap.values()) {
    let score = 0;
    const reasons = [];
    const tplIdLower = tpl.templateId.toLowerCase();
    const domainLower = tpl.domain.toLowerCase();
    const tplTypes = tpl.sourceTypes.map((s) => s.toLowerCase());

    const sourceTypeAliasMap = {
      paper: ['paper-deep', 'academic-paper'],
      blog: ['tech-arch', 'engineering-architecture'],
      comment: ['biz-opinion', 'business-opinion'],
      opinion: ['biz-opinion', 'business-opinion'],
      industry: ['industry-research', 'industry-landscape'],
      brief: ['quick-brief', 'quick-summary'],
      screenshot: ['cross-insight', 'cross-disciplinary'],
      mixed: ['cross-insight', 'cross-disciplinary'],
      video: ['video-script'],
      script: ['video-script'],
    };
    const aliases = sourceTypeAliasMap[normSourceType] || [];
    if (
      normSourceType &&
      (tplTypes.includes(normSourceType) ||
        tplIdLower.includes(normSourceType) ||
        aliases.includes(tplIdLower) ||
        aliases.includes(domainLower))
    ) {
      score += 5;
      reasons.push(`sourceType=${normSourceType}`);
    }

    if (isPaperUrl && (tplIdLower.includes('paper') || tplTypes.includes('paper') || domainLower.includes('paper'))) {
      score += tplIdLower === 'paper-deep' ? 7 : 5;
      reasons.push('paper URL cue');
    } else if (
      isCommentUrl &&
      (tplIdLower.includes('comment') || tplIdLower.includes('opinion') || tplTypes.includes('comment'))
    ) {
      score += 5;
      reasons.push('comment/social URL cue');
    } else if (
      isBlogUrl &&
      (tplIdLower.includes('blog') || tplIdLower.includes('tech-arch') || tplTypes.includes('blog'))
    ) {
      score += 4;
      reasons.push('blog URL cue');
    }

    for (const kw of tpl.matchKeywords) {
      const k = kw.toLowerCase();
      if (k && combined.includes(k)) {
        score += 3;
        reasons.push(`keyword:${kw}`);
      }
    }

    if (tpl.templateId === config.defaultTemplateId) {
      score += 0.5;
    }

    candidates.push({
      templateId: tpl.templateId,
      version: tpl.version,
      name: tpl.name,
      score,
      reason: reasons.length > 0 ? reasons.join(', ') : 'default fallback',
    });
  }

  candidates.sort((a, b) => b.score - a.score || a.templateId.localeCompare(b.templateId));

  if (candidates.length === 0) {
    return {
      templateId: config.defaultTemplateId || 'cross-insight',
      version: 'v1.0',
      name: config.defaultTemplateId || 'cross-insight',
      score: 0,
      reason: isPaperUrl ? 'paper URL cue (no templates loaded)' : 'default fallback (no templates loaded)',
      candidates: [],
    };
  }

  return {
    ...candidates[0],
    candidates,
  };
}

export function createTemplateVersion(
  config,
  {
    templateId,
    baseVersion,
    newVersion,
    changelog = '',
    content,
    name,
    precision,
    domain,
    description,
    summaryFocus,
    searchDirections,
    preferredSources,
    matchKeywords,
    sourceTypes,
  } = {}
) {
  const cleanId = String(templateId || '').trim();
  if (!TEMPLATE_ID_RE.test(cleanId)) {
    throw Object.assign(new Error(`Invalid templateId: "${templateId}"`), {
      code: 'INVALID_TEMPLATE_ID',
    });
  }
  const rawNewVer = String(newVersion || '').trim();
  if (!VERSION_RE.test(rawNewVer)) {
    throw Object.assign(new Error(`Invalid version format "${newVersion}". Expected e.g. v1.1`), {
      code: 'INVALID_TEMPLATE_VERSION',
    });
  }
  const normVersion = rawNewVer.toLowerCase().startsWith('v') ? rawNewVer : `v${rawNewVer}`;

  const templatesDir = path.resolve(config.templatesDir);
  fs.mkdirSync(templatesDir, { recursive: true });
  const fileName = `${cleanId}.${normVersion}.md`;
  const destPath = path.join(templatesDir, fileName);
  assertWithinRoot(destPath, templatesDir);

  if (fs.existsSync(destPath)) {
    throw Object.assign(
      new Error(`Template version already exists: ${cleanId} ${normVersion}`),
      { code: 'TEMPLATE_VERSION_EXISTS' }
    );
  }

  const base = getTemplate(config, cleanId, baseVersion);
  const baseFm = base ? parseYamlFlat(splitFrontmatter(base.raw).yamlText) : {};
  const body = typeof content === 'string' ? content : base ? base.body : '';
  const bodySplit = splitFrontmatter(body);
  const cleanBody = bodySplit.hasFrontmatter ? bodySplit.body : body;
  const now = new Date().toISOString();

  const fmUpdates = {
    ...baseFm,
    template_id: cleanId,
    version: normVersion,
    name: name ?? base?.name ?? cleanId,
    precision: precision ?? base?.precision ?? inferDefaultPrecision(cleanId),
    domain: domain ?? base?.domain ?? '',
    description: description ?? base?.description ?? '',
    summary_focus: summaryFocus ?? base?.summaryFocus ?? '',
    search_directions:
      searchDirections !== undefined ? toStringArray(searchDirections) : base?.searchDirections ?? [],
    preferred_sources:
      preferredSources !== undefined ? toStringArray(preferredSources) : base?.preferredSources ?? [],
    status: 'active',
    match_keywords: matchKeywords !== undefined ? toStringArray(matchKeywords) : base?.matchKeywords ?? [],
    source_types: sourceTypes !== undefined ? toStringArray(sourceTypes) : base?.sourceTypes ?? [],
    changelog: String(changelog || ''),
    created_at: now,
    updated_at: now,
  };

  const finalContent = updateFrontmatterLossless(cleanBody, fmUpdates);
  atomicWriteFile(destPath, finalContent);

  const created = getTemplate(config, cleanId, normVersion);
  return {
    ok: true,
    templateId: cleanId,
    version: normVersion,
    filePath: destPath,
    template: created,
  };
}

export function createTemplate(
  config,
  {
    templateId,
    version = 'v1.0',
    name,
    precision = '精读级',
    domain = 'custom',
    description = '',
    summaryFocus = '',
    searchDirections = [],
    preferredSources = [],
    matchKeywords = [],
    sourceTypes = [],
    content = '',
    changelog = '初始创建',
    autoSuffix = true,
  } = {}
) {
  const originalTemplateId = String(templateId || '').trim();
  let cleanId = originalTemplateId;
  if (!TEMPLATE_ID_RE.test(cleanId)) {
    throw Object.assign(new Error(`模板 ID 格式无效："${templateId}"（仅支持字母、数字、下划线与连字符）`), {
      code: 'INVALID_TEMPLATE_ID',
    });
  }
  const originalName = String(name || '').trim();
  let cleanName = originalName;
  if (!cleanName) {
    throw Object.assign(new Error('模板名称不能为空'), { code: 'INVALID_TEMPLATE_NAME' });
  }
  const rawVer = String(version || 'v1.0').trim();
  if (!VERSION_RE.test(rawVer)) {
    throw Object.assign(new Error(`版本号格式无效："${version}"（示例：v1.0）`), {
      code: 'INVALID_TEMPLATE_VERSION',
    });
  }
  const normVersion = rawVer.toLowerCase().startsWith('v') ? rawVer : `v${rawVer}`;

  const allExisting = listTemplates(config);
  const existingIds = new Set(allExisting.map((t) => t.templateId.toLowerCase()));
  const existingNames = new Set(allExisting.map((t) => t.name.trim().toLowerCase()));
  let autoSuffixed = false;

  const existsAny = getTemplate(config, cleanId, normVersion);
  if (autoSuffix) {
    if (existsAny || existingIds.has(cleanId.toLowerCase())) {
      let n = 2;
      while (existingIds.has(`${originalTemplateId}-${n}`.toLowerCase()) && n < 500) {
        n += 1;
      }
      cleanId = `${originalTemplateId}-${n}`;
      autoSuffixed = true;
    }
    if (existingNames.has(cleanName.toLowerCase())) {
      let n = 2;
      while (existingNames.has(`${originalName} (${n})`.toLowerCase()) && n < 500) {
        n += 1;
      }
      cleanName = `${originalName} (${n})`;
      autoSuffixed = true;
    }
  } else if (existsAny) {
    throw Object.assign(new Error(`模板 ${cleanId}@${normVersion} 已存在，请改用新 ID 或派生新版本`), {
      code: 'TEMPLATE_ALREADY_EXISTS',
    });
  }

  const templatesDir = path.resolve(config.templatesDir);
  fs.mkdirSync(templatesDir, { recursive: true });
  const destPath = path.join(templatesDir, `${cleanId}.${normVersion}.md`);
  assertWithinRoot(destPath, templatesDir);

  const bodySplit = splitFrontmatter(String(content || ''));
  let cleanBody = ensureInheritanceNote(bodySplit.hasFrontmatter ? bodySplit.body : content);
  if (autoSuffixed) {
    const escapedOldId = originalTemplateId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedVer = normVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleanBody = cleanBody.replace(
      new RegExp(`^(#\\s*模板：)([^\\n]+?)\\s*[（(]${escapedOldId}\\s+${escapedVer}[)）]\\s*$`, 'm'),
      `$1${cleanName}（${cleanId} ${normVersion}）`
    );
  }
  const now = new Date().toISOString();

  const fmUpdates = {
    template_id: cleanId,
    version: normVersion,
    name: cleanName,
    precision: String(precision || inferDefaultPrecision(cleanId)).trim(),
    domain: String(domain || 'custom').trim(),
    status: 'active',
    description: String(description || '').trim(),
    summary_focus: String(summaryFocus || '').trim(),
    search_directions: toStringArray(searchDirections),
    preferred_sources: toStringArray(preferredSources),
    match_keywords: toStringArray(matchKeywords),
    source_types: toStringArray(sourceTypes),
    changelog: String(changelog || '').trim(),
    created_at: now,
    updated_at: now,
  };

  const finalContent = updateFrontmatterLossless(cleanBody, fmUpdates);
  atomicWriteFile(destPath, finalContent);
  const created = getTemplate(config, cleanId, normVersion);
  return {
    ok: true,
    templateId: cleanId,
    version: normVersion,
    name: cleanName,
    autoSuffixed,
    originalTemplateId,
    originalName,
    filePath: destPath,
    template: created,
  };
}

export function updateTemplate(
  config,
  {
    templateId,
    version,
    mode = 'overwrite',
    newVersion,
    name,
    precision,
    domain,
    description,
    summaryFocus,
    searchDirections,
    preferredSources,
    matchKeywords,
    sourceTypes,
    content,
    changelog = '',
  } = {}
) {
  const cleanId = String(templateId || '').trim();
  const base = getTemplate(config, cleanId, version);
  if (!base) {
    throw Object.assign(new Error(`未找到模板：${cleanId}${version ? `@${version}` : ''}`), {
      code: 'TEMPLATE_NOT_FOUND',
    });
  }

  const effectiveMode = mode === 'new_version' ? 'new_version' : 'overwrite';
  let targetVersion = base.version;
  if (effectiveMode === 'new_version') {
    const rawNewVer = newVersion ? String(newVersion).trim() : nextAvailableMinorVersion(config, cleanId, base.version);
    if (!VERSION_RE.test(rawNewVer)) {
      throw Object.assign(new Error(`版本号格式无效："${rawNewVer}"（示例：v1.1）`), {
        code: 'INVALID_TEMPLATE_VERSION',
      });
    }
    targetVersion = rawNewVer.toLowerCase().startsWith('v') ? rawNewVer : `v${rawNewVer}`;
  }

  const templatesDir = path.resolve(config.templatesDir);
  fs.mkdirSync(templatesDir, { recursive: true });
  const destPath = path.join(templatesDir, `${cleanId}.${targetVersion}.md`);
  assertWithinRoot(destPath, templatesDir);

  if (effectiveMode === 'new_version' && fs.existsSync(destPath)) {
    throw Object.assign(new Error(`目标版本已存在：${cleanId}@${targetVersion}`), {
      code: 'TEMPLATE_VERSION_EXISTS',
    });
  }

  const baseSplit = splitFrontmatter(base.raw);
  const baseFm = baseSplit.hasFrontmatter ? parseYamlFlat(baseSplit.yamlText) : {};
  const rawBody = typeof content === 'string' ? content : base.body;
  const bodySplit = splitFrontmatter(rawBody);
  const cleanBody = ensureInheritanceNote(bodySplit.hasFrontmatter ? bodySplit.body : rawBody);
  const now = new Date().toISOString();

  const desiredFm = {
    template_id: cleanId,
    version: targetVersion,
    name: name !== undefined ? String(name).trim() || base.name : base.name,
    precision: precision !== undefined ? String(precision).trim() || base.precision : base.precision,
    domain: domain !== undefined ? String(domain).trim() : base.domain,
    description: description !== undefined ? String(description).trim() : base.description,
    summary_focus: summaryFocus !== undefined ? String(summaryFocus).trim() : base.summaryFocus,
    search_directions:
      searchDirections !== undefined ? toStringArray(searchDirections) : base.searchDirections,
    preferred_sources:
      preferredSources !== undefined ? toStringArray(preferredSources) : base.preferredSources,
    status: effectiveMode === 'new_version' ? 'active' : base.status,
    match_keywords: matchKeywords !== undefined ? toStringArray(matchKeywords) : base.matchKeywords,
    source_types: sourceTypes !== undefined ? toStringArray(sourceTypes) : base.sourceTypes,
    changelog: changelog ? String(changelog).trim() : base.changelog || '',
  };

  const patch = {};
  const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  for (const [k, v] of Object.entries(desiredFm)) {
    if (!Object.prototype.hasOwnProperty.call(baseFm, k) || !sameValue(baseFm[k], v)) {
      patch[k] = v;
    }
  }
  patch.updated_at = now;
  if (effectiveMode === 'new_version') {
    patch.created_at = now;
  }

  const baseForUpdate = baseSplit.hasFrontmatter
    ? `---${baseSplit.eol}${baseSplit.yamlText}${baseSplit.eol}---${baseSplit.closingDelim}${cleanBody}\n`
    : cleanBody;
  const finalContent = updateFrontmatterLossless(baseForUpdate, patch);
  atomicWriteFile(destPath, finalContent);
  const updated = getTemplate(config, cleanId, targetVersion);
  return {
    ok: true,
    mode: effectiveMode,
    copiedFromBundled: effectiveMode === 'overwrite' && base.source === 'bundled',
    templateId: cleanId,
    version: targetVersion,
    filePath: destPath,
    diff: createUnifiedDiff(base.raw, finalContent, `${cleanId}.md`),
    template: updated,
  };
}

export function setTemplateStatus(config, templateId, version, status = 'archived') {
  const cleanId = String(templateId || '').trim();
  const nextStatus = status === 'active' ? 'active' : 'archived';
  const base = getTemplate(config, cleanId, version);
  if (!base) {
    throw Object.assign(new Error(`未找到模板：${cleanId}${version ? `@${version}` : ''}`), {
      code: 'TEMPLATE_NOT_FOUND',
    });
  }

  const templatesDir = path.resolve(config.templatesDir);
  fs.mkdirSync(templatesDir, { recursive: true });
  const destPath = path.join(templatesDir, `${cleanId}.${base.version}.md`);
  assertWithinRoot(destPath, templatesDir);

  const finalContent = updateFrontmatterLossless(base.raw, {
    status: nextStatus,
    updated_at: new Date().toISOString(),
  });
  atomicWriteFile(destPath, finalContent);
  const updated = getTemplate(config, cleanId, base.version);
  return {
    ok: true,
    templateId: cleanId,
    version: base.version,
    status: nextStatus,
    filePath: destPath,
    template: updated,
  };
}

export function diffTemplateVersions(config, templateId, fromVersion, toVersion) {
  const fromTpl = getTemplate(config, templateId, fromVersion);
  if (!fromTpl) {
    return {
      ok: false,
      code: 'TEMPLATE_NOT_FOUND',
      message: `Template not found: ${templateId}@${fromVersion}`,
    };
  }
  const toTpl = getTemplate(config, templateId, toVersion);
  if (!toTpl) {
    return {
      ok: false,
      code: 'TEMPLATE_NOT_FOUND',
      message: `Template not found: ${templateId}@${toVersion}`,
    };
  }

  return {
    ok: true,
    templateId,
    fromVersion: fromTpl.version,
    toVersion: toTpl.version,
    diff: createUnifiedDiff(fromTpl.raw, toTpl.raw, `${templateId}.md`),
  };
}
