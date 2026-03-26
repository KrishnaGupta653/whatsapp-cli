/**
 * Media cache: hashing, extension parsing, prune by age
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  extFromMimetype,
  hashMediaBuffer,
  pruneMediaDirectory,
} from '../src/media/renderer.js';

describe('media cache helpers', () => {
  test('hashMediaBuffer returns 16 hex chars', () => {
    const h = hashMediaBuffer(Buffer.from('hello'));
    expect(h).toMatch(/^[a-f0-9]{16}$/);
    expect(hashMediaBuffer(Buffer.from('hello'))).toBe(h);
  });

  test('extFromMimetype handles svg+xml and defaults', () => {
    expect(extFromMimetype('image/svg+xml')).toBe('svg');
    expect(extFromMimetype('video/mp4')).toBe('mp4');
    expect(extFromMimetype(undefined)).toBe('bin');
  });

  test('pruneMediaDirectory removes oldest files first', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-mcache-'));
    const a = path.join(dir, 'a.bin');
    const b = path.join(dir, 'b.bin');
    fs.writeFileSync(a, Buffer.alloc(100));
    fs.writeFileSync(b, Buffer.alloc(100));
    const old = new Date(2000, 0, 1);
    const neu = new Date(2020, 0, 1);
    fs.utimesSync(a, old, old);
    fs.utimesSync(b, neu, neu);

    const freed = pruneMediaDirectory(dir, 150);
    expect(freed).toBe(100);
    expect(fs.existsSync(a)).toBe(false);
    expect(fs.existsSync(b)).toBe(true);

    fs.rmSync(dir, { recursive: true, force: true });
  });
});
