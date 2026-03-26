/**
 * tests/no-ansi.test.js — --no-ansi / NO_COLOR / chalk.level integration
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const wa = path.join(root, 'bin/wa.js');

const ansiRe = /\x1b\[[\d;]*m/;

describe('plain output', () => {
  it('wa --no-ansi --help has no ANSI escapes', () => {
    const env = { ...process.env };
    delete env.NO_COLOR;
    const out = execFileSync(process.execPath, [wa, '--no-ansi', '--help'], {
      encoding: 'utf8',
      env,
    });
    expect(out).not.toMatch(ansiRe);
    expect(out).toContain('--no-ansi');
    expect(out).toContain('--plain');
  });

  it('wa --plain --help has no ANSI escapes', () => {
    const out = execFileSync(process.execPath, [wa, '--plain', '--help'], {
      encoding: 'utf8',
    });
    expect(out).not.toMatch(ansiRe);
  });

  it('NO_COLOR=1 wa --help has no ANSI escapes', () => {
    const out = execFileSync(process.execPath, [wa, '--help'], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
    });
    expect(out).not.toMatch(ansiRe);
  });

  it('accepts --no-ansi after subcommand (e.g. list)', () => {
    expect(() => {
      execFileSync(process.execPath, [wa, 'list', '--no-ansi', '--help'], {
        encoding: 'utf8',
        timeout: 5000,
      });
    }).not.toThrow();
  });
});
