import crypto from 'node:crypto';

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/;

const RECOMMENDED_KEY_ORDER = [
  'id',
  'title',
  'source_title',
  'source_type',
  'sources',
  'source_fingerprint',
  'ingested',
  'read_status',
  'review_status',
  'template_id',
  'template_version',
  'tags',
  'related',
  'bot_chat_id',
  'last_agent_hash',
  'archived',
  'created_at',
  'updated_at',
];

const NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const SPECIAL_YAML_START_RE = /^[\s\-?:,\[\]{}#&*!|>'"%@`]|[\s]$/;

export function splitFrontmatter(raw) {
  const source = typeof raw === 'string' ? raw : '';
  const match = FRONTMATTER_RE.exec(source);
  if (!match) {
    return {
      hasFrontmatter: false,
      yamlText: '',
      eol: '\n',
      closingDelim: '',
      body: source,
    };
  }
  const eol = match[0].startsWith('---\r\n') ? '\r\n' : '\n';
  return {
    hasFrontmatter: true,
    yamlText: match[1],
    eol,
    closingDelim: match[2],
    body: source.slice(match[0].length),
  };
}

function stripInlineComment(value) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      if (inSingle && value[i + 1] === "'") {
        i += 1;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === '#' && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(value[i - 1])) {
        return value.slice(0, i).trimEnd();
      }
    }
  }
  return value.trimEnd();
}

function unquoteDouble(str) {
  try {
    return JSON.parse(str);
  } catch {
    return str
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
}

function parseScalar(rawValue) {
  const cleaned = stripInlineComment(rawValue).trim();
  if (cleaned === '' || cleaned === 'null' || cleaned === '~') return null;
  if (cleaned === 'true') return true;
  if (cleaned === 'false') return false;
  if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
    return parseInlineArray(cleaned);
  }
  if (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) {
    return unquoteDouble(cleaned);
  }
  if (cleaned.startsWith("'") && cleaned.endsWith("'") && cleaned.length >= 2) {
    return cleaned.slice(1, -1).replace(/''/g, "'");
  }
  if (NUMBER_RE.test(cleaned)) {
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return cleaned;
}

function parseInlineArray(text) {
  const inner = text.slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '\\' && inDouble) {
      current += ch;
      if (i + 1 < inner.length) {
        current += inner[i + 1];
        i += 1;
      }
      continue;
    }
    if (ch === "'" && !inDouble) {
      current += ch;
      if (inSingle && inner[i + 1] === "'") {
        current += "'";
        i += 1;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      current += ch;
      inDouble = !inDouble;
      continue;
    }
    if (ch === ',' && !inSingle && !inDouble) {
      items.push(parseScalar(current));
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) {
    items.push(parseScalar(current));
  }
  return items;
}

export function parseYamlFlat(yamlText) {
  const result = {};
  if (!yamlText || typeof yamlText !== 'string') return result;

  const lines = yamlText.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }

    const kvMatch = /^([A-Za-z0-9_-]+)\s*:(.*)$/.exec(line);
    if (!kvMatch) {
      i += 1;
      continue;
    }

    const key = kvMatch[1];
    const rawRest = kvMatch[2];
    const restTrimmed = stripInlineComment(rawRest).trim();

    if (restTrimmed === '') {
      const items = [];
      let j = i + 1;
      let sawBlockItem = false;
      while (j < lines.length) {
        const nextLine = lines[j];
        const nextTrimmed = nextLine.trim();
        if (!nextTrimmed || nextTrimmed.startsWith('#')) {
          j += 1;
          continue;
        }
        const listMatch = /^\s*-\s*(.*)$/.exec(nextLine);
        if (listMatch) {
          sawBlockItem = true;
          items.push(parseScalar(listMatch[1]));
          j += 1;
          continue;
        }
        break;
      }
      if (sawBlockItem) {
        result[key] = items;
        i = j;
        continue;
      }
      result[key] = null;
      i += 1;
      continue;
    }

    result[key] = parseScalar(rawRest);
    i += 1;
  }

  return result;
}

function formatScalar(value) {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  const str = String(value);
  if (
    str.length === 0 ||
    SPECIAL_YAML_START_RE.test(str) ||
    str === 'true' ||
    str === 'false' ||
    str === 'null' ||
    str === '~' ||
    NUMBER_RE.test(str) ||
    /[:#\n\r\t"'\\\[\]{},]/.test(str)
  ) {
    return JSON.stringify(str);
  }
  return str;
}

function formatYamlEntry(key, value) {
  if (Array.isArray(value)) {
    const encoded = value
      .filter((item) => item !== undefined)
      .map((item) => {
        if (item === null) return 'null';
        if (typeof item === 'boolean' || typeof item === 'number') return String(item);
        return JSON.stringify(String(item));
      });
    return `${key}: [${encoded.join(', ')}]`;
  }
  return `${key}: ${formatScalar(value)}`;
}

function orderedKeys(keys) {
  const present = new Set(keys);
  const result = [];
  for (const key of RECOMMENDED_KEY_ORDER) {
    if (present.has(key)) {
      result.push(key);
      present.delete(key);
    }
  }
  const rest = Array.from(present).sort((a, b) => a.localeCompare(b));
  return [...result, ...rest];
}

export function serializeFrontmatter(obj) {
  const input = obj && typeof obj === 'object' ? obj : {};
  const lines = [];
  for (const key of orderedKeys(Object.keys(input))) {
    const value = input[key];
    if (value === undefined || value === null) continue;
    lines.push(formatYamlEntry(key, value));
  }
  return lines.join('\n');
}

export function computeBodyHash(body) {
  const normalized = (typeof body === 'string' ? body : '').replace(/\r\n/g, '\n');
  const hex = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
  return `sha256:${hex}`;
}

function parseTopLevelSegments(yamlText) {
  const lines = yamlText.length ? yamlText.split(/\r?\n/) : [];
  const segments = [];
  let current = null;

  for (const line of lines) {
    const kvMatch = /^([A-Za-z0-9_-]+)\s*:/.exec(line);
    if (kvMatch) {
      current = { key: kvMatch[1], lines: [line] };
      segments.push(current);
    } else if (current) {
      current.lines.push(line);
    } else {
      segments.push({ key: null, lines: [line] });
    }
  }
  return segments;
}

export function updateFrontmatterLossless(raw, updates = {}) {
  const source = typeof raw === 'string' ? raw : '';
  const patch = updates && typeof updates === 'object' ? updates : {};
  const split = splitFrontmatter(source);

  if (!split.hasFrontmatter) {
    const yamlBody = serializeFrontmatter(patch);
    if (!yamlBody) return source;
    return `---\n${yamlBody}\n---\n${source}`;
  }

  const segments = parseTopLevelSegments(split.yamlText);
  const handled = new Set();
  const nextSegments = [];

  for (const seg of segments) {
    if (seg.key !== null && Object.prototype.hasOwnProperty.call(patch, seg.key)) {
      handled.add(seg.key);
      const nextVal = patch[seg.key];
      if (nextVal === undefined) {
        nextSegments.push(seg);
      } else if (nextVal === null) {
        continue;
      } else {
        nextSegments.push({ key: seg.key, lines: [formatYamlEntry(seg.key, nextVal)] });
      }
    } else {
      nextSegments.push(seg);
    }
  }

  const missingKeys = orderedKeys(
    Object.keys(patch).filter(
      (key) => !handled.has(key) && patch[key] !== undefined && patch[key] !== null
    )
  );
  for (const key of missingKeys) {
    nextSegments.push({ key, lines: [formatYamlEntry(key, patch[key])] });
  }

  const eol = split.eol;
  const serializedYaml = nextSegments.flatMap((seg) => seg.lines).join(eol);
  return `---${eol}${serializedYaml}${eol}---${split.closingDelim}${split.body}`;
}
