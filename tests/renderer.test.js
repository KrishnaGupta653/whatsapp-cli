/**
 * tests/renderer.test.js — pixel-art image renderer (Jimp)
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import stripAnsi from 'strip-ansi';
import { Jimp } from 'jimp';
import { renderMediaCard, tryRenderImagePixelArt } from '../src/media/renderer.js';

describe('renderMediaCard', () => {
  test('pads lines using strip-ansi width (colored label does not break layout)', () => {
    const msg = {
      type: 'image',
      mediaInfo: { mimetype: 'image/png', filename: 'pic.png' },
    };
    const card = renderMediaCard(msg);
    const lines = card.split('\n');
    const inner = lines.slice(1, -1);
    const widths = inner.map((line) => stripAnsi(line).length);
    expect(widths.length).toBeGreaterThan(0);
    expect(new Set(widths).size).toBe(1);
  });
});

describe('tryRenderImagePixelArt', () => {
  test('renders 1x1 red PNG to a non-empty string array', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-renderer-'));
    const pngPath = path.join(dir, 'red.png');
    const img = new Jimp({ width: 1, height: 1, color: 0xff0000ff });
    await img.write(pngPath);

    const rows = await tryRenderImagePixelArt(pngPath, 36);

    expect(Array.isArray(rows)).toBe(true);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((line) => typeof line === 'string' && line.length > 0)).toBe(true);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('returns null for missing file (graceful degradation)', async () => {
    const rows = await tryRenderImagePixelArt(
      path.join(os.tmpdir(), `wa-no-such-${Date.now()}.png`),
      36,
    );
    expect(rows).toBeNull();
  });
});
