import { describe, expect, test } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wa = path.join(root, 'bin/wa.js');

function run(args) {
  return spawnSync(process.execPath, [wa, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 5_000,
  });
}

describe('one-shot command failures', () => {
  test('empty text send exits nonzero without starting a WhatsApp connection', () => {
    const result = run(['send', '15550000000', '']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Message must not be empty');
    expect(result.stdout).not.toContain('Connecting');
  });

  test('missing media file exits nonzero without starting a WhatsApp connection', () => {
    const result = run(['sendfile', '15550000000', 'does-not-exist.jpg']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('File not found: does-not-exist.jpg');
    expect(result.stdout).not.toContain('Connecting');
  });
});
