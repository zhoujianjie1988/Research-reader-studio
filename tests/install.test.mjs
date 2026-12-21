import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const INSTALLER = path.resolve(__dirname, '..', 'bin', 'install.mjs');

const tempDirs = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('cross-agent installer (bin/install.mjs)', () => {
  it('supports --dry-run with zero writes and installs skills + user config cleanly for all targets', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-install-test-'));
    tempDirs.push(tmp);
    const fakeHome = path.join(tmp, 'home');
    const fakeVault = path.join(tmp, 'vault');
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(fakeVault, { recursive: true });

    const dryRaw = execFileSync(
      process.execPath,
      [INSTALLER, '--home', fakeHome, '--vault', fakeVault, '--target', 'all', '--dry-run', '--json'],
      { encoding: 'utf8' }
    );
    const dry = JSON.parse(dryRaw);
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(fs.existsSync(path.join(fakeHome, '.config', 'research-reader', 'config.json')), false);
    assert.equal(fs.existsSync(path.join(fakeHome, '.claude', 'skills')), false);

    const runRaw = execFileSync(
      process.execPath,
      [INSTALLER, '--home', fakeHome, '--vault', fakeVault, '--target', 'all', '--json'],
      { encoding: 'utf8' }
    );
    const res = JSON.parse(runRaw);
    assert.equal(res.ok, true);
    assert.equal(res.skillsCount, 4);

    const cfgPath = path.join(fakeHome, '.config', 'research-reader', 'config.json');
    assert.equal(fs.existsSync(cfgPath), true);
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(cfg.vaultRoot, fakeVault);

    for (const relSkillRoot of [
      path.join('.claude', 'skills'),
      path.join('.codex', 'skills'),
      path.join('.dsh', 'skills'),
      path.join('.gemini', 'config', 'skills'),
      path.join('.agents', 'skills'),
    ]) {
      const skillPath = path.join(fakeHome, relSkillRoot, 'research-ingest', 'SKILL.md');
      assert.equal(fs.existsSync(skillPath), true, `Missing skill: ${skillPath}`);
    }
    assert.ok(res.reports.dsh.nextSteps.some((line) => line.includes('dsh plugin --profile web add')));
  });
});
