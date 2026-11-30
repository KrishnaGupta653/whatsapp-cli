import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { createDoctorReport } from '../src/commands/doctor.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('createDoctorReport', () => {
  test('reports a healthy supported environment without reading directory contents', () => {
    const existing = new Set(['auth', 'data', 'logs']);
    const report = createDoctorReport({
      nodeVersion: '22.12.0',
      profile: 'work',
      authDir: 'auth',
      dataDir: 'data',
      logDir: 'logs',
      ansiSupport: true,
      interactive: true,
      exists: (value) => existing.has(value),
    });

    expect(report).toMatchObject({
      ok: true,
      profile: 'work',
      node: { supported: true },
      directories: { auth: { exists: true }, data: { exists: true } },
    });
  });

  test('flags an unsupported Node.js version', () => {
    const report = createDoctorReport({
      nodeVersion: '18.20.0',
      exists: () => false,
    });

    expect(report.ok).toBe(false);
    expect(report.node).toMatchObject({ minimumMajor: 20, supported: false });
  });

  test('doctor --json emits one parseable diagnostic object without connecting', () => {
    const result = spawnSync(process.execPath, ['bin/wa.js', 'doctor', '--json'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10_000,
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      node: { minimumMajor: 20, supported: true },
    });
  });
});
