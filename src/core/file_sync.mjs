import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expandHomePath, saveConfig } from './config.mjs';
import { resolveSecret, setUserSecret } from './secrets.mjs';

const execFileAsync = promisify(execFile);

export const SYNC_DIRECTIONS = Object.freeze(['push', 'pull', 'bidirectional']);
export const SYNC_SECRET_ENV_VAR = 'SYNC_SSH_PASSWORD';

const FORBIDDEN_REMOTE_ROOTS = new Set([
  '/',
  '/root',
  '/etc',
  '/usr',
  '/var',
  '/home',
  '/bin',
  '/sbin',
  '/lib',
  '/boot',
  '/dev',
  '/proc',
  '/sys',
  '/tmp',
]);

const PROTECTED_MOUNT_ROOTS = new Set([
  '/autodl-tmp',
  '/root/autodl-tmp',
]);

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export function buildDefaultSyncConfig() {
  return {
    enabled: false,
    direction: 'push',
    intervalMinutes: 0,
    remoteHost: '',
    remotePort: 22,
    remoteUser: 'root',
    remotePath: '',
    authType: 'password',
    secretKey: SYNC_SECRET_ENV_VAR,
    deleteExtra: false,
    lastSyncAt: '',
    lastSyncStatus: '',
    lastSyncMessage: '',
  };
}

export function normalizeSyncConfig(raw = {}, fallback = {}) {
  const base = { ...buildDefaultSyncConfig(), ...(fallback && typeof fallback === 'object' ? fallback : {}) };
  const src = raw && typeof raw === 'object' ? raw : {};
  const direction = SYNC_DIRECTIONS.includes(src.direction)
    ? src.direction
    : SYNC_DIRECTIONS.includes(base.direction)
      ? base.direction
      : 'push';
  const rawPort = src.remotePort !== undefined ? Number(src.remotePort) : Number(base.remotePort);
  const remotePort = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 22;
  const rawInterval = src.intervalMinutes !== undefined ? Number(src.intervalMinutes) : Number(base.intervalMinutes);
  const intervalMinutes = Number.isFinite(rawInterval) && rawInterval >= 0 ? Math.floor(rawInterval) : 0;
  const authType = src.authType === 'key' ? 'key' : src.authType === 'password' ? 'password' : base.authType || 'password';
  const secretKey =
    typeof src.secretKey === 'string' && /^[A-Z][A-Z0-9_]*$/.test(src.secretKey.trim())
      ? src.secretKey.trim()
      : base.secretKey || SYNC_SECRET_ENV_VAR;

  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : Boolean(base.enabled),
    direction,
    intervalMinutes,
    remoteHost: String(src.remoteHost !== undefined ? src.remoteHost : base.remoteHost || '').trim(),
    remotePort,
    remoteUser: String(src.remoteUser !== undefined ? src.remoteUser : base.remoteUser || 'root').trim() || 'root',
    remotePath: String(src.remotePath !== undefined ? src.remotePath : base.remotePath || '').trim(),
    authType,
    secretKey,
    deleteExtra: typeof src.deleteExtra === 'boolean' ? src.deleteExtra : Boolean(base.deleteExtra),
    lastSyncAt: String(src.lastSyncAt !== undefined ? src.lastSyncAt : base.lastSyncAt || ''),
    lastSyncStatus: String(src.lastSyncStatus !== undefined ? src.lastSyncStatus : base.lastSyncStatus || ''),
    lastSyncMessage: String(src.lastSyncMessage !== undefined ? src.lastSyncMessage : base.lastSyncMessage || ''),
  };
}

export function validateSyncTarget(syncCfg) {
  const cfg = normalizeSyncConfig(syncCfg);
  if (!cfg.remoteHost || !/^[a-zA-Z0-9._:-]+$/.test(cfg.remoteHost)) {
    throw makeError('INVALID_SYNC_HOST', '远端主机地址格式无效（请输入域名或 IP）');
  }
  if (!Number.isInteger(cfg.remotePort) || cfg.remotePort < 1 || cfg.remotePort > 65535) {
    throw makeError('INVALID_SYNC_PORT', 'SSH 端口必须在 1–65535 之间');
  }
  if (!cfg.remoteUser || !/^[a-zA-Z0-9._-]+$/.test(cfg.remoteUser)) {
    throw makeError('INVALID_SYNC_USER', '远端用户名格式无效');
  }
  if (!cfg.remotePath || !cfg.remotePath.startsWith('/')) {
    throw makeError('INVALID_SYNC_PATH', '远端同步路径必须是绝对路径（以 / 开头，例如 /root/autodl-tmp/orca）');
  }
  if (/[\r\n\0'"`$\\;|&<>]/.test(cfg.remotePath)) {
    throw makeError('INVALID_SYNC_PATH', '远端同步路径包含非法特殊字符');
  }
  const normalizedPath = path.posix.normalize(cfg.remotePath).replace(/\/+$/, '') || '/';
  if (normalizedPath.includes('/../') || normalizedPath.endsWith('/..')) {
    throw makeError('INVALID_SYNC_PATH', '远端同步路径不允许包含 .. 越权跳转');
  }
  if (FORBIDDEN_REMOTE_ROOTS.has(normalizedPath)) {
    throw makeError('FORBIDDEN_SYNC_PATH', `禁止将系统根目录设为同步目标：${normalizedPath}`);
  }
  if (cfg.deleteExtra && PROTECTED_MOUNT_ROOTS.has(normalizedPath)) {
    throw makeError(
      'PROTECTED_MOUNT_DELETE',
      `禁止在数据盘根目录（${normalizedPath}）开启镜像删除，请指定专属子目录（如 ${normalizedPath}/orca）`
    );
  }
  return { ...cfg, remotePath: normalizedPath };
}

function createTempAskpassScript() {
  const token = crypto.randomBytes(8).toString('hex');
  const scriptPath = path.join(os.tmpdir(), `rr-askpass-${process.pid}-${token}.sh`);
  // Reads password from env var RR_SSH_PASS without echoing args or writing secret to disk
  const script = '#!/bin/sh\nprintf "%s\\n" "$RR_SSH_PASS"\n';
  fs.writeFileSync(scriptPath, script, { encoding: 'utf8', mode: 0o700 });
  try {
    fs.chmodSync(scriptPath, 0o700);
  } catch {
    // ignore
  }
  return scriptPath;
}

function buildSshBaseArgs(cfg) {
  return [
    '-p',
    String(cfg.remotePort),
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=2',
    ...(cfg.authType === 'key'
      ? ['-o', 'BatchMode=yes']
      : ['-o', 'NumberOfPasswordPrompts=1', '-o', 'PreferredAuthentications=password,keyboard-interactive,publickey']),
  ];
}

function shellQuotePosix(str) {
  return `'${String(str).replace(/'/g, "'\\''")}'`;
}

async function withSshEnv(cfg, { passwordOverride = '', secretsPath } = {}, fn) {
  let askpassPath = '';
  const env = { ...process.env };
  if (cfg.authType !== 'key') {
    const resolved = passwordOverride
      ? { value: String(passwordOverride).trim(), configured: true }
      : resolveSecret(cfg.secretKey || SYNC_SECRET_ENV_VAR, { secretsPath });
    if (!resolved.value) {
      throw makeError(
        'SYNC_SECRET_MISSING',
        `尚未配置同步 SSH 密码（密钥项 ${cfg.secretKey || SYNC_SECRET_ENV_VAR}），请先在「文件同步」中输入并保存密码或改用 SSH 密钥。`
      );
    }
    askpassPath = createTempAskpassScript();
    env.SSH_ASKPASS = askpassPath;
    env.SSH_ASKPASS_REQUIRE = 'force';
    env.DISPLAY = env.DISPLAY || 'none';
    env.RR_SSH_PASS = resolved.value;
  }
  try {
    return await fn(env);
  } finally {
    if (askpassPath) {
      try {
        fs.unlinkSync(askpassPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

export function getSyncPasswordStatus(syncCfg, { secretsPath } = {}) {
  const cfg = normalizeSyncConfig(syncCfg);
  const res = resolveSecret(cfg.secretKey || SYNC_SECRET_ENV_VAR, { secretsPath });
  return {
    secretKey: cfg.secretKey || SYNC_SECRET_ENV_VAR,
    configured: res.configured,
    masked: res.masked,
    source: res.source,
  };
}

export function saveSyncPassword(password, { secretKey = SYNC_SECRET_ENV_VAR, secretsPath } = {}) {
  return setUserSecret(secretKey, password, { secretsPath });
}

export async function testSyncConnection(config, overrideSync = {}, { passwordOverride = '', secretsPath } = {}) {
  const cfg = validateSyncTarget({ ...(config?.syncConfig || {}), ...(overrideSync || {}) });
  const target = `${cfg.remoteUser}@${cfg.remoteHost}`;
  const sshArgs = buildSshBaseArgs(cfg);
  const remotePathQ = shellQuotePosix(cfg.remotePath);
  const probeCmd = [
    'printf "OK_HOST=%s\\n" "$(hostname 2>/dev/null || echo unknown)"',
    'printf "OK_USER=%s\\n" "$(whoami 2>/dev/null || echo unknown)"',
    'printf "HAS_RSYNC=%s\\n" "$(command -v rsync >/dev/null 2>&1 && echo 1 || echo 0)"',
    `if [ -d ${remotePathQ} ]; then printf "PATH_EXISTS=1\\n"; else printf "PATH_EXISTS=0\\n"; fi`,
    'if [ -d /root/autodl-tmp ]; then printf "HAS_ROOT_AUTODL=1\\n"; fi',
    'if [ -d /autodl-tmp ]; then printf "HAS_SLASH_AUTODL=1\\n"; fi',
    `df -h $(dirname ${remotePathQ}) 2>/dev/null | tail -n 1 | awk '{printf "DISK_FREE=%s/%s (%s)\\n", $4, $2, $5}' || true`,
  ].join('; ');

  const start = Date.now();
  return withSshEnv(cfg, { passwordOverride, secretsPath }, async (env) => {
    try {
      const { stdout } = await execFileAsync('ssh', [...sshArgs, target, probeCmd], {
        env,
        timeout: 15000,
        maxBuffer: 1024 * 1024,
      });
      const kv = {};
      for (const line of String(stdout || '').split('\n')) {
        const idx = line.indexOf('=');
        if (idx > 0) kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
      const latencyMs = Date.now() - start;
      const hasRsync = kv.HAS_RSYNC === '1';
      const pathExists = kv.PATH_EXISTS === '1';
      const hints = [];
      if (!hasRsync) hints.push('远端未检测到 rsync（需安装 rsync 才能执行同步）');
      if (cfg.remotePath.startsWith('/autodl-tmp') && !kv.HAS_SLASH_AUTODL && kv.HAS_ROOT_AUTODL === '1') {
        hints.push(`提示：云端数据盘实际位于 /root/autodl-tmp，建议改为 /root${cfg.remotePath}`);
      }
      const message = hasRsync
        ? `连接成功（${latencyMs}ms · 账号 ${kv.OK_USER || cfg.remoteUser}${kv.DISK_FREE ? ` · 剩余空间 ${kv.DISK_FREE}` : ''}${pathExists ? ' · 目录已存在' : ' · 首次同步将自动创建目录'}）${hints.length ? `；${hints.join('；')}` : ''}`
        : `SSH 已连通（${latencyMs}ms），但远端缺少 rsync`;
      return {
        ok: hasRsync,
        connected: true,
        hasRsync,
        pathExists,
        remoteUser: kv.OK_USER || cfg.remoteUser,
        remoteHostName: kv.OK_HOST || cfg.remoteHost,
        diskFree: kv.DISK_FREE || '',
        hasRootAutodl: kv.HAS_ROOT_AUTODL === '1',
        hasSlashAutodl: kv.HAS_SLASH_AUTODL === '1',
        latencyMs,
        message,
      };
    } catch (err) {
      const rawMsg = String(err?.stderr || err?.message || err).trim();
      return {
        ok: false,
        connected: false,
        hasRsync: false,
        latencyMs: Date.now() - start,
        message: `连接失败：${rawMsg.slice(0, 260)}`,
      };
    }
  });
}

export async function runFileSync(
  config,
  overrideSync = {},
  { configPath, dryRun = false, passwordOverride = '', secretsPath } = {}
) {
  const cfg = validateSyncTarget({ ...(config?.syncConfig || {}), ...(overrideSync || {}) });
  const localRoot = path.resolve(expandHomePath(config?.vaultRoot || ''));
  if (!localRoot || !fs.existsSync(localRoot) || !fs.statSync(localRoot).isDirectory()) {
    throw makeError('INVALID_LOCAL_WORKDIR', `本地工作目录不存在：${localRoot || '(空)'}`);
  }

  const target = `${cfg.remoteUser}@${cfg.remoteHost}`;
  const sshArgs = buildSshBaseArgs(cfg);
  const sshCmd = ['ssh', ...sshArgs].join(' ');
  const remoteSpec = `${target}:${cfg.remotePath}/`;
  const localSpec = `${localRoot}/`;

  const commonRsyncArgs = [
    '-az',
    '--itemize-changes',
    '--exclude=.DS_Store',
    '--exclude=.git/',
    '--exclude=.trash/',
    '--exclude=.obsidian/',
    '-e',
    sshCmd,
  ];
  if (dryRun) commonRsyncArgs.push('--dry-run');

  const start = Date.now();
  return withSshEnv(cfg, { passwordOverride, secretsPath }, async (env) => {
    try {
      // Ensure remote target folder exists first
      await execFileAsync('ssh', [...sshArgs, target, `mkdir -p ${shellQuotePosix(cfg.remotePath)}`], {
        env,
        timeout: 15000,
      });

      const passes = [];
      if (cfg.direction === 'push') {
        const args = [...commonRsyncArgs];
        if (cfg.deleteExtra) args.push('--delete');
        args.push(localSpec, remoteSpec);
        passes.push({ label: 'local→remote', args });
      } else if (cfg.direction === 'pull') {
        const args = [...commonRsyncArgs];
        if (cfg.deleteExtra) args.push('--delete');
        args.push(remoteSpec, localSpec);
        passes.push({ label: 'remote→local', args });
      } else {
        // bidirectional: update newer files both ways without deleting either side
        passes.push({
          label: 'local→remote',
          args: [...commonRsyncArgs, '--update', localSpec, remoteSpec],
        });
        passes.push({
          label: 'remote→local',
          args: [...commonRsyncArgs, '--update', remoteSpec, localSpec],
        });
      }

      const itemLines = [];
      for (const pass of passes) {
        const { stdout } = await execFileAsync('rsync', pass.args, {
          env,
          timeout: 120000,
          maxBuffer: 8 * 1024 * 1024,
        });
        const lines = String(stdout || '')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        for (const l of lines) {
          itemLines.push(`[${pass.label}] ${l}`);
        }
      }

      const elapsedMs = Date.now() - start;
      const nowIso = new Date().toISOString();
      const changedCount = itemLines.length;
      const dirLabel =
        cfg.direction === 'push'
          ? '单向推送（本地→云端）'
          : cfg.direction === 'pull'
            ? '单向拉取（云端→本地）'
            : '双向增量同步';
      const summary = dryRun
        ? `[预演] ${dirLabel}：待同步 ${changedCount} 项（${elapsedMs}ms）`
        : changedCount > 0
          ? `${dirLabel}完成：同步 ${changedCount} 项（${elapsedMs}ms）`
          : `${dirLabel}完成：两端已是最新（${elapsedMs}ms）`;

      const nextSyncConfig = {
        ...cfg,
        lastSyncAt: nowIso,
        lastSyncStatus: 'ok',
        lastSyncMessage: summary,
      };
      if (configPath && !dryRun) {
        saveConfig(configPath, { ...config, syncConfig: nextSyncConfig });
      }

      return {
        ok: true,
        dryRun,
        direction: cfg.direction,
        changedCount,
        changes: itemLines.slice(0, 50),
        elapsedMs,
        lastSyncAt: nowIso,
        syncConfig: nextSyncConfig,
        message: summary,
      };
    } catch (err) {
      const rawMsg = String(err?.stderr || err?.message || err).trim();
      const nowIso = new Date().toISOString();
      const errMsg = `同步失败：${rawMsg.slice(0, 260)}`;
      const nextSyncConfig = {
        ...cfg,
        lastSyncAt: nowIso,
        lastSyncStatus: 'error',
        lastSyncMessage: errMsg,
      };
      if (configPath && !dryRun) {
        try {
          saveConfig(configPath, { ...config, syncConfig: nextSyncConfig });
        } catch {
          // ignore
        }
      }
      return {
        ok: false,
        dryRun,
        direction: cfg.direction,
        changedCount: 0,
        changes: [],
        elapsedMs: Date.now() - start,
        lastSyncAt: nowIso,
        syncConfig: nextSyncConfig,
        message: errMsg,
      };
    }
  });
}
