import fs from 'node:fs';
import path from 'node:path';
import { detectOuterObsidianRoot, discoverObsidianVaults, expandHomePath, getUserConfigDir } from './config.mjs';
import { resolveSecret } from './secrets.mjs';

export const SOURCE_CATEGORIES = ['source', 'engine'];

export const CATEGORY_META = [
  {
    id: 'engine',
    order: 1,
    title: '一、智能体自带能力',
    shortTitle: '智能体自带',
    description: '极速主通道：直接复用当前智能体自带功能（Codex / Antigravity），不重复造轮子，无需安装第三方工具或配置 Key。',
  },
  {
    id: 'source',
    order: 2,
    title: '二、专用数据源',
    shortTitle: '专用数据源',
    description: '插件直连免 Key 数据源（可实时测通）：本机 Vault 默认必跑，学术/代码 API 默认仅深度模式按需启用，不拖慢日常研读。',
  },
];

export const SOURCE_STAGES = ['extract', 'academic', 'web_deep', 'private_custom'];

const AGENT_NATIVE_IDS = new Set(['host_web_search', 'local_pdf', 'direct_http']);
const DEEP_DEFAULT_BUILTIN_IDS = new Set(['openalex', 'arxiv', 'github_public']);

const LEGACY_REMOVED_BUILTIN_IDS = new Set([
  'firecrawl',
  'zhipu_reader',
  'semantic_scholar',
  'scite',
  'tavily',
  'exa',
  'perplexity',
  'zhipu_search',
  'bocha_search',
  'metaso_search',
  'jina_reader',
  'hf_papers',
  'hacker_news',
  'wikipedia',
]);

export const STAGE_META = [
  {
    id: 'extract',
    order: 1,
    title: '① 原文解析与读页',
    shortTitle: '原文解析',
    description: '将 PDF、网页 URL 或 JS 重度站点转为干净结构化 Markdown。',
  },
  {
    id: 'academic',
    order: 2,
    title: '② 学术与引用溯源',
    shortTitle: '学术溯源',
    description: '查论文元数据、前向参考文献、后向引用关系与支持/质疑语境。',
  },
  {
    id: 'web_deep',
    order: 3,
    title: '③ 广域检索与 Deep Research',
    shortTitle: '广深检索',
    description: '围绕初读总结的检索蓝图，多路搜讲解、复现、反例与跨领域案例。',
  },
  {
    id: 'private_custom',
    order: 4,
    title: '④ 本地知识与自定义来源',
    shortTitle: '本地与自定义',
    description: '锚定本机 Obsidian Vault 与额外只读资料目录，建立真实双链。',
  },
];

const VALID_KINDS = new Set(['builtin', 'mcp', 'http', 'site_whitelist', 'local_dir']);
const VALID_TRIGGERS = new Set(['always', 'deep_only', 'disabled']);
const VALID_DEPTHS = new Set(['standard', 'deep']);
const SOURCE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/;
const ENV_VAR_RE = /^[A-Z][A-Z0-9_]*$/;
const DOMAIN_RE = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/;

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export function getUserSourcesPath(config) {
  if (process.env.RESEARCH_READER_SOURCES && process.env.RESEARCH_READER_SOURCES.trim()) {
    return path.resolve(expandHomePath(process.env.RESEARCH_READER_SOURCES));
  }
  if (config && typeof config.sourcesPath === 'string' && config.sourcesPath.trim()) {
    return path.resolve(expandHomePath(config.sourcesPath));
  }
  return path.join(getUserConfigDir(), 'sources.json');
}

export function getDefaultSourcesRegistry() {
  return {
    version: 3,
    researchDepth: 'standard',
    confirmBeforeSearch: false,
    sources: [
      // 一、专用数据源 (category: 'source', 4 项免 Key 结构化数据源，可实时测通)
      {
        id: 'local_vault',
        name: '本地 Obsidian Vault',
        category: 'source',
        stage: 'private_custom',
        kind: 'builtin',
        builtin: true,
        triggerMode: 'always',
        priority: 10,
        roleSummary: '本地只读知识库检索，默认指向 Obsidian 根目录，可在检索源中细化可读取子目录。',
        setupHint: '本地只读检索（默认全库根目录）',
        envVar: '',
        endpoint: '',
        domains: [],
        localPath: '',
        readOnlyDirs: [],
        notes: '',
      },
      {
        id: 'openalex',
        name: 'OpenAlex 学术引用图谱',
        category: 'source',
        stage: 'academic',
        kind: 'builtin',
        builtin: true,
        triggerMode: 'deep_only',
        priority: 10,
        roleSummary: '2.5 亿+ 跨学科论文元数据与 DOI，沿引用图谱向前溯源理论、向后查后续引用。',
        setupHint: 'api.openalex.org',
        envVar: '',
        endpoint: 'https://api.openalex.org/works',
        domains: [],
        localPath: '',
        notes: '',
      },
      {
        id: 'arxiv',
        name: 'arXiv 论文预印本',
        category: 'source',
        stage: 'academic',
        kind: 'builtin',
        builtin: true,
        triggerMode: 'deep_only',
        priority: 20,
        roleSummary: '直连官方 API 检索 AI / 计算机 / 物理 / 数学预印本精确版本（v1/v2）与原 PDF 链接。',
        setupHint: 'export.arxiv.org',
        envVar: '',
        endpoint: 'https://export.arxiv.org/api/query',
        domains: [],
        localPath: '',
        notes: '',
      },
      {
        id: 'github_public',
        name: 'GitHub 公开仓库 & Issue',
        category: 'source',
        stage: 'web_deep',
        kind: 'builtin',
        builtin: true,
        triggerMode: 'deep_only',
        priority: 20,
        roleSummary: '检索官方开源实现、Release、复现踩坑与评测基准争议 Issue（反例核查专用）。',
        setupHint: 'api.github.com（免 Key 约 60 次/小时）',
        envVar: '',
        endpoint: 'https://api.github.com/search/repositories',
        domains: [],
        localPath: '',
        notes: '',
      },
      // 二、智能体自带能力 (category: 'engine', 3 项复用 Codex / Antigravity 原生能力)
      {
        id: 'host_web_search',
        name: '全网实时搜索（Google / 全网）',
        category: 'engine',
        stage: 'web_deep',
        kind: 'builtin',
        builtin: true,
        triggerMode: 'always',
        priority: 10,
        roleSummary: '直接复用当前智能体自带联网搜索（Antigravity 默认走 Google 搜索，Codex 走实时全网检索），覆盖网页、新闻、技术博客、中文站点与社区讨论。',
        setupHint: '智能体自带功能 · 停用后可切换为纯离线模式',
        envVar: '',
        endpoint: '',
        domains: [],
        localPath: '',
        notes: '',
      },
      {
        id: 'local_pdf',
        name: '本地 PDF / 图表多模态识读',
        category: 'engine',
        stage: 'extract',
        kind: 'builtin',
        builtin: true,
        triggerMode: 'always',
        priority: 10,
        roleSummary: '直接复用智能体原生 PDF 与图表多模态解析能力（本机直接读取，私密文档不上传第三方）。',
        setupHint: '智能体自带功能 · 跟随当前宿主',
        envVar: '',
        endpoint: '',
        domains: [],
        localPath: '',
        notes: '',
      },
      {
        id: 'direct_http',
        name: '网页正文读取与本地净化',
        category: 'engine',
        stage: 'extract',
        kind: 'builtin',
        builtin: true,
        triggerMode: 'always',
        priority: 20,
        roleSummary: '优先复用智能体自带读页与联网抓取；遇静态网页时由插件内置本地 HTML→Markdown 净化器静默兜底（含内网 SSRF 防护，不依赖第三方代理）。',
        setupHint: '智能体自带功能 + 本地零依赖净化兜底',
        envVar: '',
        endpoint: '',
        domains: [],
        localPath: '',
        notes: '',
      },
    ],
  };
}

function normalizeSourceRecord(raw, fallback = null) {
  const base = fallback ? { ...fallback } : {};
  const triggerMode = VALID_TRIGGERS.has(raw.triggerMode)
    ? raw.triggerMode
    : VALID_TRIGGERS.has(base.triggerMode)
      ? base.triggerMode
      : 'always';
  const kind = VALID_KINDS.has(raw.kind)
    ? raw.kind
    : VALID_KINDS.has(base.kind)
      ? base.kind
      : 'http';
  const stage = SOURCE_STAGES.includes(raw.stage)
    ? raw.stage
    : SOURCE_STAGES.includes(base.stage)
      ? base.stage
      : 'web_deep';
  const priorityNum = Number.isFinite(Number(raw.priority))
    ? Number(raw.priority)
    : Number.isFinite(Number(base.priority))
      ? Number(base.priority)
      : 100;

  const id = String(raw.id || base.id || '').trim();
  const inferredCategory =
    SOURCE_CATEGORIES.includes(raw.category)
      ? raw.category
      : SOURCE_CATEGORIES.includes(base.category)
        ? base.category
        : stage === 'extract' || id === 'host_web_search' || kind === 'mcp' || kind === 'http'
          ? 'engine'
          : 'source';

  return {
    id,
    name: String(raw.name || base.name || raw.id || '').trim(),
    category: inferredCategory,
    stage,
    kind,
    builtin: Boolean(base.builtin),
    triggerMode,
    priority: priorityNum,
    roleSummary: String(raw.roleSummary !== undefined ? raw.roleSummary : base.roleSummary || '').trim(),
    setupHint: String(raw.setupHint !== undefined ? raw.setupHint : base.setupHint || '').trim(),
    envVar: String(raw.envVar !== undefined ? raw.envVar : base.envVar || '').trim(),
    endpoint: String(raw.endpoint !== undefined ? raw.endpoint : base.endpoint || '').trim(),
    domains: Array.isArray(raw.domains)
      ? raw.domains.map((d) => String(d).trim()).filter(Boolean)
      : Array.isArray(base.domains)
        ? [...base.domains]
        : [],
    localPath: String(raw.localPath !== undefined ? raw.localPath : base.localPath || '').trim(),
    readOnlyDirs: Array.isArray(raw.readOnlyDirs)
      ? Array.from(
          new Set(
            raw.readOnlyDirs
              .map((d) => String(d || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim())
              .filter(Boolean)
          )
        )
      : Array.isArray(base.readOnlyDirs)
        ? [...base.readOnlyDirs]
        : [],
    notes: String(raw.notes !== undefined ? raw.notes : base.notes || '').trim(),
  };
}

export function listLocalSourceDirs(rootPath) {
  const absRoot = rootPath ? path.resolve(expandHomePath(rootPath)) : '';
  if (!absRoot || !fs.existsSync(absRoot)) return [];
  try {
    if (!fs.statSync(absRoot).isDirectory()) return [];
    const ignored = new Set(['.obsidian', '.trash', '.git', 'node_modules', '_archive', 'assets']);
    return fs
      .readdirSync(absRoot, { withFileTypes: true })
      .filter((ent) => ent.isDirectory() && !ent.name.startsWith('.') && !ignored.has(ent.name))
      .map((ent) => ent.name)
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  } catch {
    return [];
  }
}

export function resolveLocalVaultSourceScope(config, sourceItem = null) {
  const configuredPath =
    sourceItem && typeof sourceItem.localPath === 'string' && sourceItem.localPath.trim()
      ? path.resolve(expandHomePath(sourceItem.localPath.trim()))
      : '';
  let rootPath = configuredPath;
  if (!rootPath) {
    rootPath = detectOuterObsidianRoot(config?.vaultRoot || '') || '';
  }
  if (!rootPath) {
    const discovered = discoverObsidianVaults();
    if (discovered[0]?.path) rootPath = path.resolve(discovered[0].path);
  }
  if (!rootPath && config?.vaultRoot) {
    rootPath = path.resolve(expandHomePath(config.vaultRoot));
  }
  const readOnlyDirs = Array.isArray(sourceItem?.readOnlyDirs)
    ? sourceItem.readOnlyDirs
        .map((d) => String(d || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim())
        .filter(Boolean)
    : [];
  return {
    rootPath,
    readOnlyDirs,
    availableSubdirs: listLocalSourceDirs(rootPath),
  };
}

export function loadSourcesRegistry(config, { sourcesPath } = {}) {
  const targetPath = sourcesPath ? path.resolve(expandHomePath(sourcesPath)) : getUserSourcesPath(config);
  const defaults = getDefaultSourcesRegistry();
  const defaultMap = new Map(defaults.sources.map((s) => [s.id, s]));

  let persisted = null;
  if (fs.existsSync(targetPath)) {
    try {
      const raw = fs.readFileSync(targetPath, 'utf8');
      persisted = raw.trim() ? JSON.parse(raw) : null;
    } catch {
      persisted = null;
    }
  }

  const researchDepth =
    persisted && VALID_DEPTHS.has(persisted.researchDepth)
      ? persisted.researchDepth
      : defaults.researchDepth;
  const confirmBeforeSearch =
    persisted && typeof persisted.confirmBeforeSearch === 'boolean'
      ? persisted.confirmBeforeSearch
      : defaults.confirmBeforeSearch;

  const mergedMap = new Map();
  for (const def of defaults.sources) {
    mergedMap.set(def.id, { ...def });
  }

  const persistedVersion = Number(persisted?.version || 1);
  if (persisted && Array.isArray(persisted.sources)) {
    for (const item of persisted.sources) {
      if (!item || typeof item !== 'object' || !item.id) continue;
      const id = String(item.id).trim();
      const base = defaultMap.get(id) || null;
      if (base) {
        // Migrate legacy v1/v2 overseas API defaults (always -> deep_only) so standard mode stays fast;
        // once saved at v3+, explicit user overrides to 'always' are strictly preserved.
        const migratedTrigger =
          persistedVersion < 3 && DEEP_DEFAULT_BUILTIN_IDS.has(id) && item.triggerMode === 'always'
            ? base.triggerMode
            : item.triggerMode !== undefined
              ? item.triggerMode
              : base.triggerMode;
        mergedMap.set(
          id,
          normalizeSourceRecord(
            {
              ...base,
              triggerMode: migratedTrigger,
              priority: item.priority !== undefined ? item.priority : base.priority,
              notes: item.notes !== undefined ? item.notes : base.notes,
              envVar: typeof item.envVar === 'string' && item.envVar.trim() ? item.envVar : base.envVar,
              endpoint: typeof item.endpoint === 'string' && item.endpoint.trim() ? item.endpoint : base.endpoint,
            },
            base
          )
        );
      } else {
        // Filter out legacy paid / removed redundant builtins unless user explicitly configured a custom key
        if (LEGACY_REMOVED_BUILTIN_IDS.has(id)) {
          const hasCustomKey =
            typeof item.envVar === 'string' &&
            item.envVar.trim() &&
            resolveSecret(item.envVar.trim()).configured;
          if (!hasCustomKey) continue;
        }
        const custom = normalizeSourceRecord({ ...item, builtin: false }, null);
        if (custom.id) mergedMap.set(custom.id, custom);
      }
    }
  }

  const sources = Array.from(mergedMap.values()).sort((a, b) => {
    const stageDiff = SOURCE_STAGES.indexOf(a.stage) - SOURCE_STAGES.indexOf(b.stage);
    if (stageDiff !== 0) return stageDiff;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  return {
    version: 3,
    researchDepth,
    confirmBeforeSearch,
    sources,
    sourcesPath: targetPath,
  };
}

export function saveSourcesRegistry(registry, { sourcesPath } = {}) {
  const targetPath = sourcesPath
    ? path.resolve(expandHomePath(sourcesPath))
    : registry?.sourcesPath
      ? path.resolve(expandHomePath(registry.sourcesPath))
      : getUserSourcesPath();

  const defaults = getDefaultSourcesRegistry();
  const defaultMap = new Map(defaults.sources.map((s) => [s.id, s]));

  const serializableSources = (Array.isArray(registry?.sources) ? registry.sources : []).map((src) => {
    const base = defaultMap.get(src.id) || null;
    if (base) {
      return {
        id: src.id,
        triggerMode: VALID_TRIGGERS.has(src.triggerMode) ? src.triggerMode : base.triggerMode,
        priority: Number.isFinite(Number(src.priority)) ? Number(src.priority) : base.priority,
        notes: String(src.notes || ''),
        ...(src.envVar && src.envVar !== base.envVar ? { envVar: src.envVar } : {}),
        ...(src.endpoint && src.endpoint !== base.endpoint ? { endpoint: src.endpoint } : {}),
      };
    }
    return normalizeSourceRecord({ ...src, builtin: false }, null);
  });

  const payload = {
    version: 3,
    researchDepth: VALID_DEPTHS.has(registry?.researchDepth) ? registry.researchDepth : 'standard',
    confirmBeforeSearch: Boolean(registry?.confirmBeforeSearch),
    sources: serializableSources,
  };

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = path.join(
    path.dirname(targetPath),
    `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.tmp`
  );
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, targetPath);
  return { ...payload, sourcesPath: targetPath };
}

export function computeSourceAvailability(source, config, env = process.env, { secretsPath } = {}) {
  if (!source) {
    return {
      status: 'disabled',
      statusLabel: '已停用',
      detail: '无效来源',
      keyConfigured: false,
      keySource: 'none',
      keyMasked: '',
    };
  }
  const keyMeta = source.envVar
    ? resolveSecret(source.envVar, { env, secretsPath })
    : { configured: false, source: 'none', masked: '' };
  const keyFields = {
    keyConfigured: keyMeta.configured,
    keySource: keyMeta.source,
    keyMasked: keyMeta.masked,
  };

  if (source.triggerMode === 'disabled') {
    return { status: 'disabled', statusLabel: '已停用', detail: '当前未启用', ...keyFields };
  }

  if (source.id === 'local_vault') {
    const scope = resolveLocalVaultSourceScope(config, source);
    const readRoot = scope.rootPath;
    const subHint =
      scope.readOnlyDirs.length > 0
        ? `（仅只读 ${scope.readOnlyDirs.length} 个目录：${scope.readOnlyDirs.slice(0, 3).join(' / ')}${scope.readOnlyDirs.length > 3 ? '…' : ''}）`
        : '（默认只读全库根目录，可按需细化）';
    try {
      if (readRoot && fs.existsSync(readRoot) && fs.statSync(readRoot).isDirectory()) {
        return {
          status: 'ready',
          statusLabel: '本地知识库',
          detail: `${readRoot} ${subHint}`,
          resolvedLocalPath: readRoot,
          availableSubdirs: scope.availableSubdirs,
          ...keyFields,
        };
      }
    } catch {
      // fall through
    }
    return {
      status: 'missing_path',
      statusLabel: '目录不存在',
      detail: readRoot || '未配置本地只读知识库路径',
      resolvedLocalPath: readRoot,
      availableSubdirs: [],
      ...keyFields,
    };
  }

  if (source.kind === 'local_dir') {
    const dir = source.localPath ? path.resolve(expandHomePath(source.localPath)) : '';
    try {
      if (dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return { status: 'ready', statusLabel: '目录就绪', detail: dir, ...keyFields };
      }
    } catch {
      // fall through
    }
    return { status: 'missing_path', statusLabel: '目录不存在', detail: dir || '未填写本地路径', ...keyFields };
  }

  if (source.kind === 'site_whitelist') {
    const count = Array.isArray(source.domains) ? source.domains.length : 0;
    if (count > 0) {
      return {
        status: 'ready',
        statusLabel: '白名单就绪',
        detail: `${count} 个优先站点：${source.domains.slice(0, 4).join(', ')}${count > 4 ? '…' : ''}`,
        ...keyFields,
      };
    }
    return { status: 'needs_config', statusLabel: '待填域名', detail: '请至少配置 1 个站点域名', ...keyFields };
  }

  if (source.builtin && AGENT_NATIVE_IDS.has(source.id)) {
    return { status: 'ready', statusLabel: '智能体自带', detail: source.setupHint || '跟随当前智能体宿主', ...keyFields };
  }

  if (source.builtin && !source.envVar) {
    if (source.triggerMode === 'deep_only') {
      return {
        status: 'ready',
        statusLabel: '按需 / 深度',
        detail: source.setupHint || '深度模式或按需启用',
        ...keyFields,
      };
    }
    return { status: 'ready', statusLabel: '专用 API · 免 Key', detail: source.setupHint || '开箱即用', ...keyFields };
  }

  if (source.envVar) {
    if (keyMeta.source === 'secrets_file') {
      return {
        status: 'ready',
        statusLabel: '已配密钥',
        detail: `${source.envVar} (${keyMeta.masked} · 本地密钥库)`,
        ...keyFields,
      };
    }
    if (keyMeta.source === 'env') {
      return {
        status: 'ready',
        statusLabel: '已配环境变量',
        detail: `检测到 ${source.envVar} (${keyMeta.masked})`,
        ...keyFields,
      };
    }
    return {
      status: 'needs_key',
      statusLabel: '待配',
      detail: source.setupHint || `请配置 ${source.envVar}`,
      ...keyFields,
    };
  }

  if (source.endpoint) {
    return { status: 'ready', statusLabel: '已配端点', detail: source.endpoint, ...keyFields };
  }

  return { status: 'needs_config', statusLabel: '待配置', detail: source.setupHint || '请补充端点或环境变量', ...keyFields };
}

export function buildFallbackChains(registry, config, depth, env = process.env, { secretsPath } = {}) {
  const effectiveDepth = VALID_DEPTHS.has(depth) ? depth : registry?.researchDepth || 'standard';
  const chains = {};
  for (const stage of SOURCE_STAGES) {
    const items = (registry?.sources || [])
      .filter((s) => s.stage === stage)
      .filter((s) => {
        if (s.triggerMode === 'disabled') return false;
        if (effectiveDepth === 'standard' && s.triggerMode === 'deep_only') return false;
        return computeSourceAvailability(s, config, env, { secretsPath }).status === 'ready';
      })
      .sort((a, b) => a.priority - b.priority);
    chains[stage] = items.map((s) => s.id);
  }
  return chains;
}

export function listSourcesWithStatus(config, { sourcesPath, secretsPath, stage, env = process.env } = {}) {
  const registry = loadSourcesRegistry(config, { sourcesPath });
  const enriched = registry.sources
    .filter((s) => (!stage ? true : s.stage === stage))
    .map((s) => {
      const avail = computeSourceAvailability(s, config, env, { secretsPath });
      return {
        ...s,
        status: avail.status,
        statusLabel: avail.statusLabel,
        statusDetail: avail.detail,
        ...(avail.resolvedLocalPath !== undefined ? { resolvedLocalPath: avail.resolvedLocalPath } : {}),
        ...(Array.isArray(avail.availableSubdirs) ? { availableSubdirs: avail.availableSubdirs } : {}),
        keyConfigured: avail.keyConfigured,
        keySource: avail.keySource,
        keyMasked: avail.keyMasked,
      };
    });

  const activeSourcesSummary = {};
  for (const st of SOURCE_STAGES) {
    activeSourcesSummary[st] = registry.sources
      .filter((s) => s.stage === st && s.triggerMode !== 'disabled')
      .filter((s) => !(registry.researchDepth === 'standard' && s.triggerMode === 'deep_only'))
      .filter((s) => computeSourceAvailability(s, config, env, { secretsPath }).status === 'ready')
      .sort((a, b) => a.priority - b.priority)
      .map((s) => ({ id: s.id, name: s.name, kind: s.kind }));
  }

  return {
    sourcesPath: registry.sourcesPath,
    researchDepth: registry.researchDepth,
    confirmBeforeSearch: registry.confirmBeforeSearch,
    categories: CATEGORY_META,
    stages: STAGE_META,
    sources: enriched,
    fallbackChains: buildFallbackChains(registry, config, registry.researchDepth, env, { secretsPath }),
    activeSourcesSummary,
  };
}

function slugifySourceId(name) {
  const ascii = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  if (ascii && SOURCE_ID_RE.test(ascii)) return ascii;
  return `custom_${Date.now().toString(36)}`;
}

function normalizeDomains(input) {
  const list = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[\s,;，；\n]+/)
      : [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    let cleaned = String(raw || '').trim().toLowerCase();
    if (!cleaned) continue;
    cleaned = cleaned.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
    if (cleaned.startsWith('*.')) cleaned = cleaned.slice(2);
    if (!DOMAIN_RE.test(cleaned)) {
      throw makeError('INVALID_DOMAIN', `域名格式无效："${raw}"（示例：openreview.net）`);
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

function validateEnvVarName(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (!ENV_VAR_RE.test(trimmed)) {
    throw makeError(
      'INVALID_ENV_VAR',
      `环境变量名只能包含大写字母、数字与下划线（如 TAVILY_API_KEY），切勿直接粘贴 API Key 明文。`
    );
  }
  return trimmed;
}

export function upsertSource(config, input = {}, { sourcesPath } = {}) {
  if (!input || typeof input !== 'object') {
    throw makeError('INVALID_SOURCE', '来源参数不能为空');
  }
  const registry = loadSourcesRegistry(config, { sourcesPath });
  const existingIdx = input.id ? registry.sources.findIndex((s) => s.id === String(input.id).trim()) : -1;
  const existing = existingIdx >= 0 ? registry.sources[existingIdx] : null;

  if (existing && existing.builtin) {
    const nextTrigger =
      input.triggerMode !== undefined
        ? VALID_TRIGGERS.has(input.triggerMode)
          ? input.triggerMode
          : (() => {
              throw makeError('INVALID_TRIGGER_MODE', `无效触发策略：${String(input.triggerMode)}`);
            })()
        : existing.triggerMode;
    const nextPriority =
      input.priority !== undefined && Number.isFinite(Number(input.priority))
        ? Number(input.priority)
        : existing.priority;
    const nextEnvVar = input.envVar !== undefined ? validateEnvVarName(input.envVar) : existing.envVar;
    const nextNotes = input.notes !== undefined ? String(input.notes).trim() : existing.notes;
    const nextEndpoint = input.endpoint !== undefined ? String(input.endpoint).trim() : existing.endpoint;
    const nextLocalPath =
      existing.id === 'local_vault' && input.localPath !== undefined
        ? String(input.localPath || '').trim()
          ? path.resolve(expandHomePath(String(input.localPath).trim()))
          : ''
        : existing.localPath || '';
    const nextReadOnlyDirs =
      existing.id === 'local_vault' && Array.isArray(input.readOnlyDirs)
        ? Array.from(
            new Set(
              input.readOnlyDirs
                .map((d) => String(d || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim())
                .filter(Boolean)
            )
          )
        : Array.isArray(existing.readOnlyDirs)
          ? [...existing.readOnlyDirs]
          : [];

    registry.sources[existingIdx] = {
      ...existing,
      triggerMode: nextTrigger,
      priority: nextPriority,
      envVar: nextEnvVar,
      notes: nextNotes,
      endpoint: nextEndpoint,
      localPath: nextLocalPath,
      readOnlyDirs: nextReadOnlyDirs,
    };
    const saved = saveSourcesRegistry(registry, { sourcesPath: registry.sourcesPath });
    const snapshot = listSourcesWithStatus(config, { sourcesPath: saved.sourcesPath });
    return {
      ok: true,
      source: snapshot.sources.find((s) => s.id === existing.id),
      snapshot,
    };
  }

  const name = String(input.name ?? existing?.name ?? '').trim();
  if (!name) {
    throw makeError('INVALID_SOURCE', '来源名称不能为空');
  }

  const rawId = input.id ? String(input.id).trim() : existing?.id || slugifySourceId(name);
  if (!SOURCE_ID_RE.test(rawId)) {
    throw makeError(
      'INVALID_SOURCE_ID',
      `来源 ID 格式无效："${rawId}"（仅允许字母、数字、下划线与连字符）`
    );
  }

  const stage = input.stage ?? existing?.stage ?? 'web_deep';
  if (!SOURCE_STAGES.includes(stage)) {
    throw makeError('INVALID_STAGE', `无效环节："${stage}"`);
  }

  const kind = input.kind ?? existing?.kind ?? 'site_whitelist';
  if (!VALID_KINDS.has(kind) || kind === 'builtin') {
    throw makeError('INVALID_KIND', `自定义来源类型仅支持：mcp / http / site_whitelist / local_dir`);
  }

  const triggerMode = input.triggerMode ?? existing?.triggerMode ?? 'always';
  if (!VALID_TRIGGERS.has(triggerMode)) {
    throw makeError('INVALID_TRIGGER_MODE', `无效触发策略："${triggerMode}"`);
  }

  const domains =
    kind === 'site_whitelist'
      ? normalizeDomains(input.domains !== undefined ? input.domains : existing?.domains || [])
      : [];
  if (kind === 'site_whitelist' && domains.length === 0) {
    throw makeError('INVALID_DOMAIN', '站点白名单至少需要 1 个有效域名（如 openreview.net）');
  }

  let localPath = '';
  if (kind === 'local_dir') {
    const rawPath = String(input.localPath ?? existing?.localPath ?? '').trim();
    if (!rawPath) {
      throw makeError('INVALID_LOCAL_PATH', '本地参考目录路径不能为空');
    }
    localPath = path.resolve(expandHomePath(rawPath));
  }

  const envVar =
    input.envVar !== undefined ? validateEnvVarName(input.envVar) : existing?.envVar || '';
  const endpoint = String(input.endpoint ?? existing?.endpoint ?? '').trim();
  if ((kind === 'http' || kind === 'mcp') && endpoint && !/^(https?:\/\/|stdio:|npx\s|node\s|uvx\s)/i.test(endpoint)) {
    throw makeError('INVALID_ENDPOINT', `端点格式不支持："${endpoint}"（请填 http(s):// 地址或启动命令）`);
  }

  const roleSummary = String(
    input.roleSummary !== undefined ? input.roleSummary : existing?.roleSummary || ''
  ).trim();
  const setupHint = String(
    input.setupHint !== undefined
      ? input.setupHint
      : existing?.setupHint ||
          (kind === 'site_whitelist'
            ? `优先检索域名：${domains.join(', ')}`
            : kind === 'local_dir'
              ? `本地只读目录：${localPath}`
              : envVar
                ? `环境变量 ${envVar}`
                : endpoint || '自定义来源')
  ).trim();
  const priority =
    input.priority !== undefined && Number.isFinite(Number(input.priority))
      ? Number(input.priority)
      : existing?.priority ?? 80;

  const record = {
    id: rawId,
    name,
    stage: kind === 'local_dir' ? 'private_custom' : stage,
    kind,
    builtin: false,
    triggerMode,
    priority,
    roleSummary:
      roleSummary ||
      (kind === 'site_whitelist'
        ? `优先检索站点：${domains.slice(0, 3).join(', ')}`
        : kind === 'local_dir'
          ? '挂载额外本地只读参考资料目录。'
          : '自定义扩展检索/解析工具。'),
    setupHint,
    envVar,
    endpoint,
    domains,
    localPath,
    notes: String(input.notes ?? existing?.notes ?? '').trim(),
  };

  if (existingIdx >= 0) {
    registry.sources[existingIdx] = record;
  } else {
    registry.sources.push(record);
  }

  const saved = saveSourcesRegistry(registry, { sourcesPath: registry.sourcesPath });
  const snapshot = listSourcesWithStatus(config, { sourcesPath: saved.sourcesPath });
  return {
    ok: true,
    source: snapshot.sources.find((s) => s.id === rawId),
    snapshot,
  };
}

export function deleteSource(config, id, { sourcesPath } = {}) {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    throw makeError('INVALID_SOURCE_ID', '来源 ID 不能为空');
  }
  const registry = loadSourcesRegistry(config, { sourcesPath });
  const target = registry.sources.find((s) => s.id === cleanId);
  if (!target) {
    throw makeError('SOURCE_NOT_FOUND', `未找到来源：${cleanId}`);
  }
  if (target.builtin) {
    throw makeError('CANNOT_DELETE_BUILTIN_SOURCE', `内置来源「${target.name}」不能删除，可改为「已停用」。`);
  }
  registry.sources = registry.sources.filter((s) => s.id !== cleanId);
  const saved = saveSourcesRegistry(registry, { sourcesPath: registry.sourcesPath });
  return {
    ok: true,
    deletedId: cleanId,
    snapshot: listSourcesWithStatus(config, { sourcesPath: saved.sourcesPath }),
  };
}

export function updateResearchSettings(
  config,
  { researchDepth, confirmBeforeSearch } = {},
  { sourcesPath } = {}
) {
  const registry = loadSourcesRegistry(config, { sourcesPath });
  if (researchDepth !== undefined) {
    if (!VALID_DEPTHS.has(researchDepth)) {
      throw makeError('INVALID_RESEARCH_DEPTH', `研究深度仅支持 standard 或 deep，收到：${String(researchDepth)}`);
    }
    registry.researchDepth = researchDepth;
  }
  if (confirmBeforeSearch !== undefined) {
    registry.confirmBeforeSearch = Boolean(confirmBeforeSearch);
  }
  const saved = saveSourcesRegistry(registry, { sourcesPath: registry.sourcesPath });
  return {
    ok: true,
    researchDepth: saved.researchDepth,
    confirmBeforeSearch: saved.confirmBeforeSearch,
    snapshot: listSourcesWithStatus(config, { sourcesPath: saved.sourcesPath }),
  };
}
