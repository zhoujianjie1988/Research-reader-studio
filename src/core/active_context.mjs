import fs from 'node:fs';
import path from 'node:path';
import { expandHomePath, getUserConfigDir } from './config.mjs';
import { buildMarkdownFileLink, toFileUrl } from './file_url.mjs';
import { getArticleById } from './library.mjs';
import { getTemplate } from './templates.mjs';

export function resolveActiveContextPath({ contextPath, configPath } = {}) {
  if (contextPath && String(contextPath).trim()) {
    return path.resolve(expandHomePath(String(contextPath).trim()));
  }
  if (
    process.env.RESEARCH_READER_ACTIVE_CONTEXT &&
    process.env.RESEARCH_READER_ACTIVE_CONTEXT.trim()
  ) {
    return path.resolve(expandHomePath(process.env.RESEARCH_READER_ACTIVE_CONTEXT.trim()));
  }
  if (configPath && String(configPath).trim()) {
    const resolvedDir = path.dirname(path.resolve(expandHomePath(String(configPath).trim())));
    if (resolvedDir !== path.resolve(getUserConfigDir())) {
      return path.join(resolvedDir, 'active-context.json');
    }
  }
  return path.join(getUserConfigDir(), 'active-context.json');
}

export function getActiveContextPath(options = {}) {
  return resolveActiveContextPath(options);
}

export function saveActiveEditorContext(payload = {}, options = {}) {
  const targetPath = resolveActiveContextPath(options);
  if (!payload || typeof payload !== 'object' || !payload.kind) {
    return { ok: false, message: 'Invalid active editor context payload' };
  }
  const record = {
    version: 1,
    kind: String(payload.kind),
    id: payload.id ? String(payload.id) : '',
    relPath: payload.relPath ? String(payload.relPath) : '',
    templateId: payload.templateId ? String(payload.templateId) : '',
    templateVersion: payload.templateVersion ? String(payload.templateVersion) : '',
    title: payload.title ? String(payload.title) : '',
    filePath: payload.filePath ? String(payload.filePath) : '',
    updatedAt: payload.updatedAt || new Date().toISOString(),
  };
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, targetPath);
  return { ok: true, context: record, contextPath: targetPath };
}

export function loadActiveEditorContext(options = {}) {
  const targetPath = resolveActiveContextPath(options);
  if (!fs.existsSync(targetPath)) return null;
  try {
    const raw = fs.readFileSync(targetPath, 'utf8');
    if (!raw.trim()) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.kind) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearActiveEditorContext(options = {}) {
  const targetPath = resolveActiveContextPath(options);
  const existed = fs.existsSync(targetPath);
  if (existed) {
    fs.rmSync(targetPath, { force: true });
  }
  return { ok: true, cleared: existed, contextPath: targetPath };
}

export function resolveValidActiveContext(config, options = {}) {
  const ctx = loadActiveEditorContext(options);
  if (!ctx) return { activeContext: null, staleCleared: false };
  const shouldClear = options.clearStale !== false;

  if (ctx.kind === 'article') {
    const art = ctx.id
      ? getArticleById(config, ctx.id, { includeBody: false, includeArchived: false })
      : null;
    if (art) {
      return {
        activeContext: {
          ...ctx,
          id: art.id,
          title: art.title,
          filePath: art.filePath,
          fileUrl: art.fileUrl || toFileUrl(art.filePath),
          markdownLink: art.markdownLink || buildMarkdownFileLink(art.title, art.filePath),
          relPath: art.relPath || '',
          templateId: art.templateId || ctx.templateId || '',
          templateVersion: art.templateVersion || ctx.templateVersion || '',
          ingested: art.ingested,
          readStatus: art.readStatus,
          reviewStatus: art.reviewStatus,
        },
        staleCleared: false,
      };
    }
    if (shouldClear) clearActiveEditorContext(options);
    return {
      activeContext: null,
      staleCleared: true,
      staleReason: 'ARTICLE_MISSING_OR_ARCHIVED',
    };
  }

  if (ctx.kind === 'vault-note') {
    if (ctx.filePath && fs.existsSync(ctx.filePath)) {
      return {
        activeContext: {
          ...ctx,
          fileUrl: toFileUrl(ctx.filePath),
          markdownLink: buildMarkdownFileLink(ctx.title, ctx.filePath),
        },
        staleCleared: false,
      };
    }
    if (shouldClear) clearActiveEditorContext(options);
    return {
      activeContext: null,
      staleCleared: true,
      staleReason: 'FILE_MISSING',
    };
  }

  if (ctx.kind === 'template') {
    if (ctx.templateId && getTemplate(config, ctx.templateId, ctx.templateVersion || undefined)) {
      const enriched = ctx.filePath
        ? {
            ...ctx,
            fileUrl: toFileUrl(ctx.filePath),
            markdownLink: buildMarkdownFileLink(ctx.title, ctx.filePath),
          }
        : ctx;
      return { activeContext: enriched, staleCleared: false };
    }
    if (shouldClear) clearActiveEditorContext(options);
    return {
      activeContext: null,
      staleCleared: true,
      staleReason: 'TEMPLATE_MISSING',
    };
  }

  const enriched = ctx.filePath
    ? {
        ...ctx,
        fileUrl: toFileUrl(ctx.filePath),
        markdownLink: buildMarkdownFileLink(ctx.title, ctx.filePath),
      }
    : ctx;
  return { activeContext: enriched, staleCleared: false };
}
