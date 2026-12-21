import crypto from 'node:crypto';

let mermaidModulePromise = null;
const svgCache = new Map();
const MAX_CACHE_ENTRIES = 64;

const DARK_COLORS = {
  bg: '#1c1c21',
  fg: '#f4f4f6',
  line: '#a1a1aa',
  accent: '#818cf8',
  muted: '#a8a8b3',
  surface: '#26262e',
  border: '#3f3f4a',
  transparent: true,
};

const LIGHT_COLORS = {
  bg: '#f7f7f9',
  fg: '#18181b',
  line: '#52525b',
  accent: '#4f46e5',
  muted: '#52525b',
  surface: '#ececf0',
  border: '#d4d4d8',
  transparent: true,
};

async function loadMermaidModule() {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import('./vendor/mermaid-svg.mjs');
  }
  return mermaidModulePromise;
}

function cacheSet(key, value) {
  if (svgCache.has(key)) svgCache.delete(key);
  svgCache.set(key, value);
  if (svgCache.size > MAX_CACHE_ENTRIES) {
    const oldest = svgCache.keys().next().value;
    svgCache.delete(oldest);
  }
}

export async function renderMermaidDiagram(code, options = {}) {
  const src = String(code || '').trim();
  if (!src) {
    return { ok: false, message: 'Mermaid 代码为空' };
  }
  const theme = options.theme === 'light' ? 'light' : 'dark';
  const cacheKey = crypto.createHash('sha1').update(`${theme}\n${src}`).digest('hex');
  if (svgCache.has(cacheKey)) {
    const cached = svgCache.get(cacheKey);
    cacheSet(cacheKey, cached);
    return { ok: true, svg: cached, cached: true };
  }
  try {
    const mod = await loadMermaidModule();
    const palette = theme === 'light' ? LIGHT_COLORS : DARK_COLORS;
    const svg = mod.renderMermaidSVG(src, {
      ...palette,
      font: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif',
      padding: 18,
    });
    if (typeof svg !== 'string' || !svg.trim().startsWith('<svg')) {
      return { ok: false, message: 'Mermaid 渲染未生成有效 SVG' };
    }
    cacheSet(cacheKey, svg);
    return { ok: true, svg, cached: false };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
