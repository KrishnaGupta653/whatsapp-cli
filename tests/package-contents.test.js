import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

describe('package publication contract', () => {
  test('ships the license, setup script, and README-linked documentation', () => {
    const files = new Set(pkg.files);
    expect(fs.existsSync(path.join(root, 'LICENSE'))).toBe(true);
    expect(files.has('LICENSE')).toBe(true);
    expect(files.has('scripts/')).toBe(true);
    expect(files.has('docs/')).toBe(true);
    expect(files.has('PERFORMANCE.md')).toBe(true);
    expect(files.has('MIGRATION.md')).toBe(true);
    expect(files.has('CODE_OF_CONDUCT.md')).toBe(true);
    expect(fs.existsSync(path.join(root, 'CODE_OF_CONDUCT.md'))).toBe(true);
  });
});
