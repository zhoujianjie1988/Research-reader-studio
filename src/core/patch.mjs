import fs from 'node:fs';
import path from 'node:path';
import { resolveSectionHeadingByCode } from './chat_visual.mjs';
import { assertWithinRoot } from './config.mjs';
import { buildMarkdownFileLink, toFileUrl } from './file_url.mjs';
import { computeBodyHash, splitFrontmatter, updateFrontmatterLossless } from './frontmatter.mjs';
import { atomicWriteFile, ensureUserNotesSection } from './ingest.mjs';
import { getArticleById } from './library.mjs';
import { getTemplate, updateTemplate } from './templates.mjs';

const USER_NOTES_START = '<!-- USER_NOTES_START -->';
const USER_NOTES_END = '<!-- USER_NOTES_END -->';
const USER_NOTES_HEADING_RE = /^##\s+个人批注与追问\s*$/;
const MARKER_BLOCK_RE = /<!--\s*USER_NOTES_START\s*-->[\s\S]*?<!--\s*USER_NOTES_END\s*-->/g;
const MAX_LCS_CELLS = 4_000_000;

function splitLines(text) {
  if (!text) return [];
  return text.replace(/\r\n/g, '\n').split('\n');
}

function buildEditOps(oldLines, newLines) {
  // Trim common prefix and suffix for speed
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const ops = [];
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ type: 'eq', line: oldLines[i], oldIdx: i, newIdx: i });
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);

  if (midOld.length === 0 && midNew.length === 0) {
    // identical
  } else if (midOld.length * midNew.length > MAX_LCS_CELLS) {
    // Large-file fallback: emit deleted middle followed by inserted middle
    for (let i = 0; i < midOld.length; i += 1) {
      ops.push({ type: 'del', line: midOld[i], oldIdx: prefix + i });
    }
    for (let j = 0; j < midNew.length; j += 1) {
      ops.push({ type: 'add', line: midNew[j], newIdx: prefix + j });
    }
  } else {
    const m = midOld.length;
    const n = midNew.length;
    const stride = n + 1;
    const dp = new Int32Array((m + 1) * stride);

    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midOld[i] === midNew[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        ops.push({ type: 'eq', line: midOld[i], oldIdx: prefix + i, newIdx: prefix + j });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        ops.push({ type: 'del', line: midOld[i], oldIdx: prefix + i });
        i += 1;
      } else {
        ops.push({ type: 'add', line: midNew[j], newIdx: prefix + j });
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ type: 'del', line: midOld[i], oldIdx: prefix + i });
      i += 1;
    }
    while (j < n) {
      ops.push({ type: 'add', line: midNew[j], newIdx: prefix + j });
      j += 1;
    }
  }

  for (let k = 0; k < suffix; k += 1) {
    const oldIdx = oldLines.length - suffix + k;
    const newIdx = newLines.length - suffix + k;
    ops.push({ type: 'eq', line: oldLines[oldIdx], oldIdx, newIdx });
  }

  return ops;
}

export function createUnifiedDiff(oldText, newText, label = 'article.md', context = 3) {
  const normOld = (typeof oldText === 'string' ? oldText : '').replace(/\r\n/g, '\n');
  const normNew = (typeof newText === 'string' ? newText : '').replace(/\r\n/g, '\n');
  if (normOld === normNew) return '';

  const oldLines = splitLines(normOld);
  const newLines = splitLines(normNew);
  const ops = buildEditOps(oldLines, newLines);

  const changeIndices = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx].type !== 'eq') changeIndices.push(idx);
  }
  if (changeIndices.length === 0) return '';

  const groups = [];
  let start = Math.max(0, changeIndices[0] - context);
  let end = Math.min(ops.length - 1, changeIndices[0] + context);
  for (let k = 1; k < changeIndices.length; k += 1) {
    const nextStart = Math.max(0, changeIndices[k] - context);
    const nextEnd = Math.min(ops.length - 1, changeIndices[k] + context);
    if (nextStart <= end + 1) {
      end = Math.max(end, nextEnd);
    } else {
      groups.push([start, end]);
      start = nextStart;
      end = nextEnd;
    }
  }
  groups.push([start, end]);

  const out = [`--- a/${label}`, `+++ b/${label}`];
  for (const [gStart, gEnd] of groups) {
    const slice = ops.slice(gStart, gEnd + 1);
    let oldCount = 0;
    let newCount = 0;
    let oldStart = 1;
    let newStart = 1;

    let oldCursor = 1;
    let newCursor = 1;
    for (let idx = 0; idx < gStart; idx += 1) {
      if (ops[idx].type === 'eq' || ops[idx].type === 'del') oldCursor += 1;
      if (ops[idx].type === 'eq' || ops[idx].type === 'add') newCursor += 1;
    }
    oldStart = oldCursor;
    newStart = newCursor;

    const hunkLines = [];
    for (const op of slice) {
      if (op.type === 'eq') {
        oldCount += 1;
        newCount += 1;
        hunkLines.push(` ${op.line}`);
      } else if (op.type === 'del') {
        oldCount += 1;
        hunkLines.push(`-${op.line}`);
      } else {
        newCount += 1;
        hunkLines.push(`+${op.line}`);
      }
    }
    if (oldCount === 0) oldStart = Math.max(0, oldStart - 1);
    if (newCount === 0) newStart = Math.max(0, newStart - 1);
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    out.push(...hunkLines);
  }

  return out.join('\n');
}

function countDiffLines(diff) {
  let addedLines = 0;
  let removedLines = 0;
  if (!diff) return { addedLines, removedLines };
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ') || line.startsWith('--- ') || line.startsWith('@@ ')) continue;
    if (line.startsWith('+')) addedLines += 1;
    else if (line.startsWith('-')) removedLines += 1;
  }
  return { addedLines, removedLines };
}

function normalizeBlockText(text) {
  return String(text || '').replace(/\r\n/g, '\n').trimEnd();
}

export function extractProtectedBlocks(body) {
  const norm = (typeof body === 'string' ? body : '').replace(/\r\n/g, '\n');
  const blocks = [];

  MARKER_BLOCK_RE.lastIndex = 0;
  let markerMatch;
  while ((markerMatch = MARKER_BLOCK_RE.exec(norm)) !== null) {
    blocks.push({
      type: 'marker',
      content: normalizeBlockText(markerMatch[0]),
    });
  }

  const lines = norm.split('\n');
  let inFence = false;
  let fenceMarker = '';
  let sectionStart = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const m = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = m;
      } else if (m === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      continue;
    }
    if (inFence) continue;

    if (sectionStart === -1) {
      if (USER_NOTES_HEADING_RE.test(line)) {
        sectionStart = i;
      }
    } else if (/^#{1,2}\s+/.test(line)) {
      blocks.push({
        type: 'heading',
        content: normalizeBlockText(lines.slice(sectionStart, i).join('\n')),
      });
      sectionStart = USER_NOTES_HEADING_RE.test(line) ? i : -1;
    }
  }

  if (sectionStart !== -1) {
    blocks.push({
      type: 'heading',
      content: normalizeBlockText(lines.slice(sectionStart).join('\n')),
    });
  }

  return blocks;
}

export function detectProtectedUserNotesViolation(oldBody, newBody) {
  const oldBlocks = extractProtectedBlocks(oldBody);
  if (oldBlocks.length === 0) return false;

  const normNew = (typeof newBody === 'string' ? newBody : '').replace(/\r\n/g, '\n');
  const newBlocks = extractProtectedBlocks(normNew);

  for (const oldBlock of oldBlocks) {
    const stillExact = newBlocks.some(
      (nb) => nb.type === oldBlock.type && nb.content === oldBlock.content
    );
    if (!stillExact) {
      return true;
    }
  }

  // Also guard orphan marker tampering (e.g., deleting start/end tags when unclosed marker existed)
  const oldStartCount = (oldBody || '').split(USER_NOTES_START).length - 1;
  const oldEndCount = (oldBody || '').split(USER_NOTES_END).length - 1;
  const newStartCount = (newBody || '').split(USER_NOTES_START).length - 1;
  const newEndCount = (newBody || '').split(USER_NOTES_END).length - 1;
  if (oldStartCount > newStartCount || oldEndCount > newEndCount) {
    return true;
  }

  return false;
}

export function replaceMarkdownSection(body, sectionHeading, replacementSection) {
  const source = typeof body === 'string' ? body : '';
  const queryRaw = String(sectionHeading || '').trim();
  if (!queryRaw) return { found: false, body: source };

  const byCode = resolveSectionHeadingByCode(source, queryRaw);
  const effectiveQuery = byCode ? byCode.headingLine : queryRaw;
  const queryLevelMatch = /^(#{1,6})\s+(.+?)\s*$/.exec(effectiveQuery);
  const wantLevel = queryLevelMatch ? queryLevelMatch[1].length : null;
  const wantText = (queryLevelMatch ? queryLevelMatch[2] : effectiveQuery).trim();

  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);

  let inFence = false;
  let fenceMarker = '';
  let startIdx = -1;
  let targetLevel = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const m = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = m;
      } else if (m === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      continue;
    }
    if (inFence) continue;

    const hMatch = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (!hMatch) continue;
    const level = hMatch[1].length;
    const text = hMatch[2].trim();

    if (startIdx === -1) {
      const levelOk = wantLevel === null || level === wantLevel;
      if (levelOk && text === wantText) {
        startIdx = i;
        targetLevel = level;
      }
    } else if (level <= targetLevel) {
      const before = lines.slice(0, startIdx);
      const after = lines.slice(i);
      const headingLine = lines[startIdx];
      const replacementLines = String(replacementSection ?? '').replace(/\r\n/g, '\n').split('\n');
      const startsWithHeading = /^(#{1,6})\s+/.test(replacementLines[0] || '');

      const sectionBlock = startsWithHeading
        ? replacementLines
        : [headingLine, '', ...replacementLines];

      // Trim trailing blank lines in replacementBlock, keep a clean single blank line before next heading
      while (sectionBlock.length > 0 && sectionBlock[sectionBlock.length - 1] === '') {
        sectionBlock.pop();
      }
      const nextLines = [...before, ...sectionBlock, '', ...after];
      return {
        found: true,
        heading: headingLine,
        startLine: startIdx + 1,
        endLine: i,
        body: nextLines.join(eol),
      };
    }
  }

  if (startIdx === -1) {
    return { found: false, body: source };
  }

  const before = lines.slice(0, startIdx);
  const headingLine = lines[startIdx];
  const replacementLines = String(replacementSection ?? '').replace(/\r\n/g, '\n').split('\n');
  const startsWithHeading = /^(#{1,6})\s+/.test(replacementLines[0] || '');
  const sectionBlock = startsWithHeading ? replacementLines : [headingLine, '', ...replacementLines];

  const hadTrailingNewline = source.endsWith('\n');
  while (sectionBlock.length > 0 && sectionBlock[sectionBlock.length - 1] === '') {
    sectionBlock.pop();
  }
  const joined = [...before, ...sectionBlock].join(eol) + (hadTrailingNewline ? eol : '');
  return {
    found: true,
    heading: headingLine,
    startLine: startIdx + 1,
    endLine: lines.length,
    body: joined,
  };
}

function getPendingPatchesPath(config) {
  return path.join(path.resolve(config.draftsDir), '.pending-patches.json');
}

function readPendingPatchMap(config) {
  const filePath = getPendingPatchesPath(config);
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writePendingPatchMap(config, map) {
  const filePath = getPendingPatchesPath(config);
  assertWithinRoot(filePath, config.draftsDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  atomicWriteFile(filePath, JSON.stringify(map, null, 2) + '\n');
}

export function getTemplateProposalKey(templateId, version) {
  return `tpl:${String(templateId || '').trim()}@${String(version || 'v1.0').trim()}`;
}

export function savePendingProposal(config, proposal) {
  if (!proposal || !proposal.id) return null;
  const map = readPendingPatchMap(config);
  const record = {
    id: proposal.id,
    kind: proposal.kind === 'template' ? 'template' : 'article',
    templateId: proposal.templateId || '',
    templateVersion: proposal.templateVersion || '',
    mode: proposal.mode || 'overwrite',
    newVersion: proposal.newVersion || '',
    proposedFields: proposal.proposedFields || null,
    filePath: proposal.filePath,
    baselineHash: proposal.baselineHash || '',
    currentHash: proposal.currentHash || '',
    proposedHash: proposal.proposedHash || '',
    conflict: Boolean(proposal.conflict),
    protectedBlocked: Boolean(proposal.protectedBlocked),
    diff: proposal.diff || '',
    summary: proposal.summary || '',
    stats: proposal.stats || { addedLines: 0, removedLines: 0, hasChanges: false },
    proposedBody: proposal.proposedBody || '',
    sectionHeading: proposal.sectionHeading || '',
    createdAt: new Date().toISOString(),
  };
  map[proposal.id] = record;
  writePendingPatchMap(config, map);
  return record;
}

export function clearPendingProposal(config, articleId) {
  if (!articleId) return false;
  const map = readPendingPatchMap(config);
  if (!(articleId in map)) return false;
  delete map[articleId];
  writePendingPatchMap(config, map);
  return true;
}

export function listPendingProposals(config) {
  const map = readPendingPatchMap(config);
  const active = {};
  let pruned = false;
  for (const [id, entry] of Object.entries(map)) {
    if (entry && entry.kind === 'template' && entry.templateId) {
      const tpl = getTemplate(config, entry.templateId, entry.templateVersion || undefined);
      if (!tpl) {
        pruned = true;
        continue;
      }
      active[id] = entry;
      continue;
    }
    const art = getArticleById(config, id, { includeBody: true, includeArchived: true });
    if (!art || (entry && art.body === entry.proposedBody)) {
      pruned = true;
      continue;
    }
    active[id] = entry;
  }
  if (pruned) {
    try {
      writePendingPatchMap(config, active);
    } catch {
      // ignore prune write failure
    }
  }
  return active;
}

export function getPendingProposal(config, articleId) {
  const active = listPendingProposals(config);
  return active[articleId] || null;
}

export function proposeTemplatePatch(
  config,
  {
    templateId,
    version,
    sectionHeading,
    replacementSection,
    content,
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
    changelog = '',
    persistProposal = true,
  } = {}
) {
  const cleanId = String(templateId || '').trim();
  const base = getTemplate(config, cleanId, version);
  if (!base) {
    return {
      ok: false,
      code: 'TEMPLATE_NOT_FOUND',
      message: `Template not found: ${cleanId}${version ? `@${version}` : ''}`,
    };
  }

  let proposedBody = base.body;
  if (typeof content === 'string') {
    const bodySplit = splitFrontmatter(content);
    proposedBody = bodySplit.hasFrontmatter ? bodySplit.body : content;
  } else if (typeof sectionHeading === 'string' && sectionHeading.trim()) {
    const replaced = replaceMarkdownSection(base.body, sectionHeading, replacementSection ?? '');
    if (!replaced.found) {
      return {
        ok: false,
        code: 'SECTION_NOT_FOUND',
        message: `Section heading not found: ${sectionHeading}`,
      };
    }
    proposedBody = replaced.body;
  }

  const proposedFields = {};
  if (name !== undefined) proposedFields.name = name;
  if (precision !== undefined) proposedFields.precision = precision;
  if (domain !== undefined) proposedFields.domain = domain;
  if (description !== undefined) proposedFields.description = description;
  if (summaryFocus !== undefined) proposedFields.summaryFocus = summaryFocus;
  if (searchDirections !== undefined) proposedFields.searchDirections = searchDirections;
  if (preferredSources !== undefined) proposedFields.preferredSources = preferredSources;
  if (matchKeywords !== undefined) proposedFields.matchKeywords = matchKeywords;
  if (sourceTypes !== undefined) proposedFields.sourceTypes = sourceTypes;
  if (changelog) proposedFields.changelog = changelog;

  const metaPreviewLines = Object.entries(proposedFields)
    .filter(([k]) => k !== 'changelog')
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  const oldCompare = `${metaPreviewLines.length > 0 ? metaPreviewLines.map((l) => {
    const k = l.split(':')[0];
    const oldVal = k === 'summaryFocus' ? base.summaryFocus : base[k];
    return `${k}: ${JSON.stringify(oldVal ?? '')}`;
  }).join('\n') + '\n---\n' : ''}${base.body}`;
  const newCompare = `${metaPreviewLines.length > 0 ? metaPreviewLines.join('\n') + '\n---\n' : ''}${proposedBody}`;

  const diff = createUnifiedDiff(oldCompare, newCompare, `${base.templateId}.${base.version}.md`);
  const { addedLines, removedLines } = countDiffLines(diff);
  const hasChanges = proposedBody !== base.body || Object.keys(proposedFields).length > 0;
  const key = getTemplateProposalKey(base.templateId, base.version);
  const currentHash = computeBodyHash(base.body);
  const proposedHash = computeBodyHash(proposedBody);
  const effectiveMode = mode === 'new_version' ? 'new_version' : 'overwrite';
  const result = {
    ok: true,
    id: key,
    kind: 'template',
    templateId: base.templateId,
    templateVersion: base.version,
    mode: effectiveMode,
    newVersion: newVersion ? String(newVersion).trim() : '',
    proposedFields,
    filePath: base.filePath,
    baselineHash: currentHash,
    currentHash,
    proposedHash,
    conflict: false,
    protectedBlocked: false,
    diff,
    summary: `+${addedLines} / -${removedLines} lines; mode=${effectiveMode}`,
    sectionHeading: sectionHeading || '',
    stats: {
      addedLines,
      removedLines,
      hasChanges,
    },
    proposedBody,
  };
  if (persistProposal && hasChanges) {
    try {
      savePendingProposal(config, result);
    } catch {
      // ignore persistence failure
    }
  }
  return result;
}

export function applyTemplateProposal(config, { templateId, version, mode, newVersion } = {}) {
  const cleanId = String(templateId || '').trim();
  const base = getTemplate(config, cleanId, version);
  if (!base) {
    return {
      ok: false,
      code: 'TEMPLATE_NOT_FOUND',
      message: `Template not found: ${cleanId}${version ? `@${version}` : ''}`,
    };
  }
  const key = getTemplateProposalKey(base.templateId, base.version);
  const proposal = getPendingProposal(config, key);
  if (!proposal || proposal.kind !== 'template') {
    return {
      ok: false,
      code: 'PROPOSAL_NOT_FOUND',
      message: `没有待确认的模板修改提案：${base.templateId}@${base.version}`,
    };
  }
  const fields = proposal.proposedFields || {};
  const res = updateTemplate(config, {
    templateId: base.templateId,
    version: base.version,
    mode: mode || proposal.mode || 'overwrite',
    newVersion: newVersion || proposal.newVersion || undefined,
    ...fields,
    content: proposal.proposedBody || base.body,
  });
  clearPendingProposal(config, key);
  return { ...res, proposalKey: key };
}

export function rejectTemplateProposal(config, { templateId, version } = {}) {
  const key = getTemplateProposalKey(templateId, version);
  const cleared = clearPendingProposal(config, key);
  return {
    ok: true,
    proposalKey: key,
    cleared,
    message: cleared ? `已拒绝并清除提案：${templateId}@${version}` : '当前无待审模板提案',
  };
}

export function proposeLocalPatch(
  config,
  { id, sectionHeading, replacementSection, newBody, persistProposal = true } = {}
) {
  const article = getArticleById(config, id, { includeBody: true, includeArchived: true });
  if (!article) {
    return {
      ok: false,
      code: 'ARTICLE_NOT_FOUND',
      message: `Article not found: ${id}`,
    };
  }

  let proposedBody;
  if (typeof newBody === 'string') {
    proposedBody = newBody;
  } else if (typeof sectionHeading === 'string' && sectionHeading.trim()) {
    const replaced = replaceMarkdownSection(article.body, sectionHeading, replacementSection ?? '');
    if (!replaced.found) {
      return {
        ok: false,
        code: 'SECTION_NOT_FOUND',
        message: `Section heading not found: ${sectionHeading}`,
      };
    }
    proposedBody = replaced.body;
  } else {
    return {
      ok: false,
      code: 'INVALID_PATCH',
      message: 'Provide either newBody or sectionHeading with replacementSection',
    };
  }

  const baselineHash = article.lastAgentHash || '';
  const currentHash = computeBodyHash(article.body);
  const proposedHash = computeBodyHash(proposedBody);
  const conflict = Boolean(baselineHash && currentHash !== baselineHash);
  const protectedBlocked = detectProtectedUserNotesViolation(article.body, proposedBody);
  const diff = createUnifiedDiff(article.body, proposedBody, path.basename(article.filePath));
  const { addedLines, removedLines } = countDiffLines(diff);
  const hasChanges = proposedBody !== article.body;
  const summary = `+${addedLines} / -${removedLines} lines; conflict=${conflict}; protectedBlocked=${protectedBlocked}`;

  const result = {
    ok: true,
    id: article.id,
    filePath: article.filePath,
    baselineHash,
    currentHash,
    proposedHash,
    conflict,
    protectedBlocked,
    diff,
    summary,
    sectionHeading: sectionHeading || '',
    stats: {
      addedLines,
      removedLines,
      hasChanges,
    },
    proposedBody,
  };
  if (persistProposal && hasChanges && !protectedBlocked) {
    try {
      savePendingProposal(config, result);
    } catch {
      // ignore persistence failure so read-only callers still succeed
    }
  }
  return result;
}

export function applyLocalPatch(
  config,
  {
    id,
    sectionHeading,
    replacementSection,
    newBody,
    confirmConflict = false,
    allowUserNotesEdit = false,
  } = {}
) {
  const proposal = proposeLocalPatch(config, {
    id,
    sectionHeading,
    replacementSection,
    newBody,
    persistProposal: false,
  });
  if (!proposal.ok) return proposal;

  if (proposal.conflict && !confirmConflict) {
    return {
      ...proposal,
      ok: false,
      code: 'CONFLICT_EXTERNAL_EDIT',
      message: 'Article body was modified externally since last agent write',
    };
  }

  if (proposal.protectedBlocked && !allowUserNotesEdit) {
    return {
      ...proposal,
      ok: false,
      code: 'PROTECTED_USER_NOTES',
      message: 'Patch modifies or deletes protected user notes block',
    };
  }

  const article = getArticleById(config, id, { includeBody: true, includeArchived: true });
  const allowedRoot = article.isDraft ? config.draftsDir : config.vaultRoot;
  assertWithinRoot(article.filePath, allowedRoot);

  const now = new Date().toISOString();
  const split = splitFrontmatter(article.raw);
  let nextRaw;
  if (split.hasFrontmatter) {
    const headerRaw = article.raw.slice(0, article.raw.length - split.body.length);
    const updatedHeader = updateFrontmatterLossless(headerRaw, {
      last_agent_hash: proposal.proposedHash,
      updated_at: now,
    });
    nextRaw = updatedHeader + proposal.proposedBody;
  } else {
    nextRaw = updateFrontmatterLossless(proposal.proposedBody, {
      id: article.id,
      last_agent_hash: proposal.proposedHash,
      updated_at: now,
    });
  }

  atomicWriteFile(article.filePath, nextRaw);
  try {
    clearPendingProposal(config, article.id);
  } catch {
    // ignore cleanup errors
  }
  return {
    ok: true,
    id: article.id,
    filePath: article.filePath,
    fileUrl: article.fileUrl || toFileUrl(article.filePath),
    markdownLink: article.markdownLink || buildMarkdownFileLink(article.title, article.filePath),
    lastAgentHash: proposal.proposedHash,
    diff: proposal.diff,
    summary: proposal.summary,
  };
}

export function appendUserNote(config, { id, noteText, quote = '' } = {}) {
  const article = getArticleById(config, String(id || '').trim(), {
    includeBody: true,
    includeArchived: true,
  });
  if (!article) {
    return {
      ok: false,
      code: 'ARTICLE_NOT_FOUND',
      message: `Article not found: ${id}`,
    };
  }
  const cleanNote = String(noteText || '').replace(/\r\n/g, '\n').trim();
  if (!cleanNote) {
    return {
      ok: false,
      code: 'EMPTY_NOTE',
      message: '批注内容不能为空',
    };
  }

  const nowIso = new Date().toISOString();
  const dateTag = nowIso.slice(0, 10);
  const cleanQuote = String(quote || '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  const normalizedNote = cleanNote.replace(/\n+/g, ' ');
  const appendedLine = cleanQuote
    ? `- [${dateTag}] 「${cleanQuote}」— ${normalizedNote}`
    : `- [${dateTag}] ${normalizedNote}`;

  const bodyWithSection = ensureUserNotesSection(article.body || '');
  const eol = bodyWithSection.includes('\r\n') ? '\r\n' : '\n';
  const startIdx = bodyWithSection.indexOf(USER_NOTES_START);
  const endIdx = bodyWithSection.indexOf(USER_NOTES_END);

  let nextBody;
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const innerStart = startIdx + USER_NOTES_START.length;
    const innerRaw = bodyWithSection.slice(innerStart, endIdx);
    const existingLines = innerRaw
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0 && l.trim() !== '-');
    const nextInnerLines = [...existingLines, appendedLine];
    nextBody =
      bodyWithSection.slice(0, innerStart) +
      eol +
      nextInnerLines.join(eol) +
      eol +
      bodyWithSection.slice(endIdx);
  } else {
    const sep = bodyWithSection.endsWith('\n') ? '' : eol;
    nextBody = `${bodyWithSection}${sep}${eol}${USER_NOTES_START}${eol}${appendedLine}${eol}${USER_NOTES_END}${eol}`;
  }

  const allowedRoot = article.isDraft ? config.draftsDir : config.vaultRoot;
  assertWithinRoot(article.filePath, allowedRoot);

  const nextHash = computeBodyHash(nextBody);
  const split = splitFrontmatter(article.raw);
  let nextRaw;
  if (split.hasFrontmatter) {
    const headerRaw = article.raw.slice(0, article.raw.length - split.body.length);
    const updatedHeader = updateFrontmatterLossless(headerRaw, {
      last_agent_hash: nextHash,
      updated_at: nowIso,
    });
    nextRaw = updatedHeader + nextBody;
  } else {
    nextRaw = updateFrontmatterLossless(nextBody, {
      id: article.id,
      last_agent_hash: nextHash,
      updated_at: nowIso,
    });
  }

  atomicWriteFile(article.filePath, nextRaw);
  return {
    ok: true,
    id: article.id,
    filePath: article.filePath,
    fileUrl: article.fileUrl || toFileUrl(article.filePath),
    markdownLink: article.markdownLink || buildMarkdownFileLink(article.title, article.filePath),
    appendedLine,
    lastAgentHash: nextHash,
    message: '已无损追加到「个人批注与追问」保护区',
  };
}
