import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Deterministically convert an absolute local file path to an RFC 8089 file:// URL
 * safe for CommonMark/GFM Markdown links and mobile WebViews.
 * Encodes spaces (%20), parentheses (%28/%29), hash (%23), query (%3F), percent (%25),
 * and non-ASCII characters; losslessly round-trips via node:url fileURLToPath().
 */
export function toFileUrl(absPath) {
  if (typeof absPath !== 'string' || !absPath.trim()) return '';
  const resolved = path.resolve(absPath);
  return pathToFileURL(resolved).href.replace(/\(/g, '%28').replace(/\)/g, '%29');
}

/**
 * Build a CommonMark/GFM-safe Markdown link `[title](file:///...)` for a local file.
 * Escapes `\`, `[`, and `]` in the link text and encodes the target path via toFileUrl().
 */
export function buildMarkdownFileLink(title, absPath) {
  const url = toFileUrl(absPath);
  if (!url) return '';
  const rawTitle =
    typeof title === 'string' && title.trim()
      ? title.trim()
      : path.basename(String(absPath || '')).replace(/\.md$/i, '') || 'untitled';
  const safeTitle = rawTitle
    .replace(/\r?\n+/g, ' ')
    .replace(/([\\[\]])/g, '\\$1');
  return `[${safeTitle}](${url})`;
}
