import fs from 'node:fs';
import path from 'node:path';
import { expandHomePath, getUserConfigDir } from './config.mjs';

const ENV_VAR_RE = /^[A-Z][A-Z0-9_]*$/;

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export function validateSecretEnvVarName(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed || !ENV_VAR_RE.test(trimmed)) {
    throw makeError(
      'INVALID_ENV_VAR',
      '环境变量名只能包含大写字母、数字与下划线（如 TAVILY_API_KEY）。'
    );
  }
  return trimmed;
}

export function getUserSecretsPath() {
  if (process.env.RESEARCH_READER_SECRETS && process.env.RESEARCH_READER_SECRETS.trim()) {
    return path.resolve(expandHomePath(process.env.RESEARCH_READER_SECRETS));
  }
  return path.join(getUserConfigDir(), 'secrets.json');
}

export function maskSecret(value) {
  const str = String(value || '');
  if (!str) return '';
  if (str.length <= 6) return '••••••';
  return `••••${str.slice(-4)}`;
}

export function loadUserSecrets({ secretsPath } = {}) {
  const targetPath = secretsPath
    ? path.resolve(expandHomePath(secretsPath))
    : getUserSecretsPath();
  if (!fs.existsSync(targetPath)) {
    return { version: 1, keys: {}, secretsPath: targetPath };
  }
  try {
    const raw = fs.readFileSync(targetPath, 'utf8');
    if (!raw.trim()) return { version: 1, keys: {}, secretsPath: targetPath };
    const parsed = JSON.parse(raw);
    const keys = {};
    if (parsed && typeof parsed.keys === 'object' && parsed.keys !== null) {
      for (const [k, v] of Object.entries(parsed.keys)) {
        if (ENV_VAR_RE.test(k) && typeof v === 'string' && v.trim()) {
          keys[k] = v.trim();
        }
      }
    }
    return { version: 1, keys, secretsPath: targetPath };
  } catch {
    return { version: 1, keys: {}, secretsPath: targetPath };
  }
}

function writeSecretsAtomic(targetPath, keys) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // ignore if filesystem does not support chmod
    }
  }
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.tmp`);
  const payload = JSON.stringify({ version: 1, keys }, null, 2) + '\n';
  fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      // ignore
    }
  }
  fs.renameSync(tmpPath, targetPath);
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(targetPath, 0o600);
    } catch {
      // ignore
    }
  }
}

export function setUserSecret(envVar, value, { secretsPath } = {}) {
  const key = validateSecretEnvVarName(envVar);
  const cleanVal = value === null || value === undefined ? '' : String(value).trim();
  const targetPath = secretsPath
    ? path.resolve(expandHomePath(secretsPath))
    : getUserSecretsPath();

  const current = loadUserSecrets({ secretsPath: targetPath });
  const nextKeys = { ...current.keys };
  if (!cleanVal) {
    delete nextKeys[key];
    if (fs.existsSync(targetPath) || Object.keys(nextKeys).length > 0) {
      writeSecretsAtomic(targetPath, nextKeys);
    }
    return {
      ok: true,
      envVar: key,
      configured: false,
      masked: '',
      secretsPath: targetPath,
    };
  }

  nextKeys[key] = cleanVal;
  writeSecretsAtomic(targetPath, nextKeys);
  return {
    ok: true,
    envVar: key,
    configured: true,
    masked: maskSecret(cleanVal),
    secretsPath: targetPath,
  };
}

export function deleteUserSecret(envVar, { secretsPath } = {}) {
  return setUserSecret(envVar, '', { secretsPath });
}

export function resolveSecret(envVar, { env = process.env, secretsPath } = {}) {
  const key = String(envVar || '').trim();
  if (!key || !ENV_VAR_RE.test(key)) {
    return { value: '', configured: false, source: 'none', masked: '' };
  }
  const store = loadUserSecrets({ secretsPath });
  const fileVal = store.keys[key];
  if (typeof fileVal === 'string' && fileVal.trim()) {
    const clean = fileVal.trim();
    return {
      value: clean,
      configured: true,
      source: 'secrets_file',
      masked: maskSecret(clean),
    };
  }
  const envVal = env && env[key];
  if (typeof envVal === 'string' && envVal.trim()) {
    const clean = envVal.trim();
    return {
      value: clean,
      configured: true,
      source: 'env',
      masked: maskSecret(clean),
    };
  }
  return { value: '', configured: false, source: 'none', masked: '' };
}
