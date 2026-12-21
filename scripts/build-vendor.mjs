import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const VENDOR_DIR = path.join(REPO_ROOT, 'src', 'vendor');
const CORE_VENDOR_DIR = path.join(REPO_ROOT, 'src', 'core', 'vendor');
const FONTS_DIR = path.join(VENDOR_DIR, 'fonts');
const MAX_FRAME_FILE_BYTES = 950 * 1024; // Orca limit is 1 MiB per transpiled frame file

function resetDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function stripNonWoff2Sources(css) {
  // Keep only woff2 sources inside @font-face src declarations so offline frames never hit missing .woff/.ttf
  return css.replace(/src:([^;]+);/g, (_match, srcBody) => {
    const woff2Parts = srcBody
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.includes('.woff2'));
    return woff2Parts.length > 0 ? `src:${woff2Parts.join(',')};` : '';
  });
}

async function buildMdCore() {
  const entry = `
import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import bash from 'highlight.js/lib/languages/bash';
import shell from 'highlight.js/lib/languages/shell';
import json from 'highlight.js/lib/languages/json';
import yaml from 'highlight.js/lib/languages/yaml';
import markdown from 'highlight.js/lib/languages/markdown';
import sql from 'highlight.js/lib/languages/sql';
import css from 'highlight.js/lib/languages/css';
import xml from 'highlight.js/lib/languages/xml';
import diff from 'highlight.js/lib/languages/diff';
import rust from 'highlight.js/lib/languages/rust';
import go from 'highlight.js/lib/languages/go';
import plaintext from 'highlight.js/lib/languages/plaintext';

hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('js', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('ts', typescript);
hljs.registerLanguage('python', python);
hljs.registerLanguage('py', python);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('sh', bash);
hljs.registerLanguage('shell', shell);
hljs.registerLanguage('json', json);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('yml', yaml);
hljs.registerLanguage('markdown', markdown);
hljs.registerLanguage('md', markdown);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('css', css);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('html', xml);
hljs.registerLanguage('diff', diff);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('rs', rust);
hljs.registerLanguage('go', go);
hljs.registerLanguage('plaintext', plaintext);
hljs.registerLanguage('txt', plaintext);

export { MarkdownIt, DOMPurify, hljs };
`;
  await esbuild.build({
    stdin: { contents: entry, resolveDir: REPO_ROOT, loader: 'js', sourcefile: 'md-core-entry.js' },
    outfile: path.join(VENDOR_DIR, 'md-core.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    legalComments: 'none',
    logLevel: 'warning',
  });
}

async function buildKatex() {
  const entry = `
import katex from 'katex';
export const renderToString = (expr, options) => katex.renderToString(expr, options);
export { katex };
`;
  await esbuild.build({
    stdin: { contents: entry, resolveDir: REPO_ROOT, loader: 'js', sourcefile: 'katex-entry.js' },
    outfile: path.join(VENDOR_DIR, 'katex-bundle.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    legalComments: 'none',
    logLevel: 'warning',
  });

  const katexCssSrc = path.join(REPO_ROOT, 'node_modules', 'katex', 'dist', 'katex.min.css');
  const rawCss = fs.readFileSync(katexCssSrc, 'utf8');
  fs.writeFileSync(path.join(VENDOR_DIR, 'katex.min.css'), stripNonWoff2Sources(rawCss), 'utf8');

  const srcFonts = path.join(REPO_ROOT, 'node_modules', 'katex', 'dist', 'fonts');
  fs.mkdirSync(FONTS_DIR, { recursive: true });
  for (const name of fs.readdirSync(srcFonts)) {
    if (name.endsWith('.woff2')) {
      fs.copyFileSync(path.join(srcFonts, name), path.join(FONTS_DIR, name));
    }
  }
}

async function buildWorkerMermaid() {
  const entry = `
export { renderMermaidSVG, THEMES } from 'beautiful-mermaid';
`;
  await esbuild.build({
    stdin: { contents: entry, resolveDir: REPO_ROOT, loader: 'js', sourcefile: 'mermaid-worker-entry.js' },
    outfile: path.join(CORE_VENDOR_DIR, 'mermaid-svg.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: ['node20'],
    minify: true,
    legalComments: 'none',
    logLevel: 'warning',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
}

function writeTypings() {
  const dts = `// Generated by scripts/build-vendor.mjs. Do not edit manually.
declare module '../vendor/md-core.mjs' {
  export interface MarkdownItToken {
    type: string;
    tag: string;
    content: string;
    info: string;
    map: [number, number] | null;
    attrGet(name: string): string | null;
    attrSet(name: string, value: string): void;
    attrJoin(name: string, value: string): void;
    children: MarkdownItToken[] | null;
    markup: string;
    hidden: boolean;
    nesting: number;
    meta?: unknown;
  }
  export interface MarkdownItInstance {
    render(src: string, env?: Record<string, unknown>): string;
    parse(src: string, env?: Record<string, unknown>): MarkdownItToken[];
    utils: { escapeHtml(str: string): string };
    renderer: { rules: Record<string, (...args: unknown[]) => string> };
    inline: {
      ruler: {
        before(beforeName: string, ruleName: string, fn: unknown): void;
        push(ruleName: string, fn: unknown): void;
      };
    };
    block: {
      ruler: {
        before(beforeName: string, ruleName: string, fn: unknown, opt?: unknown): void;
      };
    };
    core: { ruler: { push(ruleName: string, fn: unknown): void } };
  }
  export const MarkdownIt: new (options?: Record<string, unknown>) => MarkdownItInstance;
  export const DOMPurify: {
    sanitize(dirty: string, cfg?: Record<string, unknown>): string;
  };
  export const hljs: {
    getLanguage(name: string): unknown;
    highlight(code: string, options: { language: string; ignoreIllegals?: boolean }): { value: string };
    highlightAuto(code: string): { value: string; language?: string };
  };
}

declare module '../vendor/katex-bundle.mjs' {
  export function renderToString(
    expression: string,
    options?: { displayMode?: boolean; throwOnError?: boolean; strict?: string | boolean; output?: string }
  ): string;
}
`;
  fs.writeFileSync(path.join(VENDOR_DIR, 'vendor.d.ts'), dts, 'utf8');
}

function reportDir(label, dir, enforceMaxBytes) {
  const entries = [];
  let total = 0;
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else {
        const size = fs.statSync(full).size;
        total += size;
        entries.push({ rel: path.relative(dir, full), size });
      }
    }
  };
  walk(dir);
  entries.sort((a, b) => b.size - a.size);
  console.log(`=== ${label} ===`);
  for (const e of entries) {
    if (!e.rel.startsWith('fonts/')) {
      console.log(`  ${(e.size / 1024).toFixed(1).padStart(7)} KiB  ${e.rel}`);
    }
  }
  const fontCount = entries.filter((e) => e.rel.startsWith('fonts/')).length;
  if (fontCount > 0) {
    const fontBytes = entries.filter((e) => e.rel.startsWith('fonts/')).reduce((s, e) => s + e.size, 0);
    console.log(`  ${(fontBytes / 1024).toFixed(1).padStart(7)} KiB  fonts/ (${fontCount} woff2 files)`);
  }
  console.log(`  ${(total / 1024).toFixed(1).padStart(7)} KiB  TOTAL`);
  if (enforceMaxBytes) {
    const oversized = entries.filter(
      (e) => (e.rel.endsWith('.mjs') || e.rel.endsWith('.js') || e.rel.endsWith('.css')) && e.size > enforceMaxBytes
    );
    if (oversized.length > 0) {
      throw new Error(
        `Oversized frame vendor file(s) exceed ${enforceMaxBytes} bytes: ${oversized
          .map((x) => `${x.rel} (${(x.size / 1024).toFixed(1)} KiB)`)
          .join(', ')}`
      );
    }
  }
}

resetDir(VENDOR_DIR);
resetDir(CORE_VENDOR_DIR);
await buildMdCore();
await buildKatex();
await buildWorkerMermaid();
writeTypings();
reportDir('Frame vendor (src/vendor)', VENDOR_DIR, MAX_FRAME_FILE_BYTES);
reportDir('Worker vendor (src/core/vendor)', CORE_VENDOR_DIR, null);
