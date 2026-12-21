import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile } from './ingest.mjs';
import { normalizeSourceUrl } from './library.mjs';

const ALLOWED_PATCH_KEYS = ['status', 'articleId', 'error', 'templateId', 'targetDir', 'titleHint'];

function generateInboxId(date = new Date()) {
  const y = String(date.getUTCFullYear());
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `inb_${y}${m}${d}_${crypto.randomBytes(3).toString('hex')}`;
}

function detectInputType(input) {
  const trimmed = String(input || '').trim();
  const hasUrl = /https?:\/\/\S+/i.test(trimmed);
  const singleUrl = /^https?:\/\/\S+$/i.test(trimmed);
  if (singleUrl) {
    if (/\.pdf($|[?#])/i.test(trimmed)) return 'pdf';
    return 'url';
  }
  if (/^[^\n]+\.pdf$/i.test(trimmed)) return 'pdf';
  if (hasUrl) return 'mixed';
  return 'comment';
}

function readInboxFile(inboxPath) {
  const resolved = path.resolve(inboxPath);
  if (!fs.existsSync(resolved)) return [];
  const raw = fs.readFileSync(resolved, 'utf8').trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [];
}

function writeInboxFile(inboxPath, items) {
  atomicWriteFile(path.resolve(inboxPath), JSON.stringify(items, null, 2) + '\n');
}

export function listInbox(config, { status = 'all' } = {}) {
  const items = readInboxFile(config.inboxPath);
  const filtered =
    !status || status === 'all' ? items : items.filter((item) => item.status === status);
  return [...filtered].sort((a, b) => {
    const tA = Date.parse(a.updatedAt || a.createdAt || '') || 0;
    const tB = Date.parse(b.updatedAt || b.createdAt || '') || 0;
    return tB - tA;
  });
}

export function enqueueInboxItem(
  config,
  { input, inputType = 'auto', titleHint = '', templateId = 'auto', targetDir = '' } = {}
) {
  const cleanInput = typeof input === 'string' ? input.trim() : '';
  if (!cleanInput) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: 'Inbox input must be a non-empty string',
    };
  }

  const items = readInboxFile(config.inboxPath);
  const normInput = /^https?:\/\//i.test(cleanInput) ? normalizeSourceUrl(cleanInput) : cleanInput;
  const duplicate = items.find((item) => {
    if (item.status !== 'queued' && item.status !== 'ingested') return false;
    const itemNorm = /^https?:\/\//i.test(item.input || '')
      ? normalizeSourceUrl(item.input)
      : String(item.input || '').trim();
    return itemNorm === normInput;
  });

  if (duplicate) {
    return {
      ok: false,
      code: 'DUPLICATE_INBOX_ITEM',
      message: `Identical input already exists in inbox (${duplicate.id}, status=${duplicate.status})`,
      existing: duplicate,
    };
  }

  const now = new Date().toISOString();
  const item = {
    id: generateInboxId(),
    input: cleanInput,
    inputType: inputType && inputType !== 'auto' ? inputType : detectInputType(cleanInput),
    titleHint: String(titleHint || ''),
    templateId: String(templateId || 'auto'),
    targetDir: String(targetDir || ''),
    status: 'queued',
    articleId: '',
    error: '',
    createdAt: now,
    updatedAt: now,
  };

  items.push(item);
  writeInboxFile(config.inboxPath, items);
  return { ok: true, item };
}

export function updateInboxItem(config, itemId, patch = {}) {
  const items = readInboxFile(config.inboxPath);
  const idx = items.findIndex((item) => item.id === itemId);
  if (idx === -1) {
    return {
      ok: false,
      code: 'INBOX_ITEM_NOT_FOUND',
      message: `Inbox item not found: ${itemId}`,
    };
  }

  const next = { ...items[idx] };
  for (const key of ALLOWED_PATCH_KEYS) {
    if (Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== undefined) {
      next[key] = patch[key];
    }
  }
  next.updatedAt = new Date().toISOString();
  items[idx] = next;
  writeInboxFile(config.inboxPath, items);
  return { ok: true, item: next };
}

export function removeInboxItem(config, itemId) {
  const items = readInboxFile(config.inboxPath);
  const idx = items.findIndex((item) => item.id === itemId);
  if (idx === -1) {
    return {
      ok: false,
      code: 'INBOX_ITEM_NOT_FOUND',
      message: `Inbox item not found: ${itemId}`,
    };
  }
  const [removed] = items.splice(idx, 1);
  writeInboxFile(config.inboxPath, items);
  return { ok: true, removed };
}
