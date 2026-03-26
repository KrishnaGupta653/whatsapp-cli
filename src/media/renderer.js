/**
 * src/media/renderer.js
 * Terminal media renderer — rich cards, pixel-art image preview, download support
 */

import chalk from 'chalk';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { termWidth } from '../core/terminal.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MEDIA_DIR = path.join(__dirname, '../../data/media');
if (!fs.existsSync(MEDIA_DIR)) fs.mkdirSync(MEDIA_DIR, { recursive: true });

const TYPE_META = {
  image:    { icon: '🖼 ',  label: 'Image',    color: chalk.magenta },
  video:    { icon: '🎬 ',  label: 'Video',    color: chalk.blue },
  audio:    { icon: '🎵 ',  label: 'Audio',    color: chalk.cyan },
  ptt:      { icon: '🎙 ',  label: 'Voice',    color: chalk.cyan },
  document: { icon: '📄 ',  label: 'Document', color: chalk.yellow },
  sticker:  { icon: '🎭 ',  label: 'Sticker',  color: chalk.green },
  location: { icon: '📍 ',  label: 'Location', color: chalk.greenBright },
  vcard:    { icon: '👤 ',  label: 'Contact',  color: chalk.white },
  poll:     { icon: '📊 ',  label: 'Poll',     color: chalk.yellowBright },
  default:  { icon: '📎 ',  label: 'Media',    color: chalk.gray },
};

export function getTypeMeta(type) { return TYPE_META[type] || TYPE_META.default; }

export function renderMediaCard(msg) {
  const width = Math.min(termWidth() - 4, 68);
  const meta  = getTypeMeta(msg.type);
  const lines = [];
  const bl = chalk.gray('│');

  const padLine = (content) => {
    // Strip ANSI to count real width
    const plain = content.replace(/\x1b\[[0-9;]*m/g, '');
    const pad = width - plain.length - 2;
    return bl + content + ' '.repeat(Math.max(0, pad)) + bl;
  };

  lines.push(chalk.gray('╭' + '─'.repeat(width) + '╮'));
  lines.push(padLine(`  ${meta.icon}${meta.color.bold(meta.label)}  ${chalk.gray(msg.mediaInfo?.mimetype || msg.type || '')}`));

  if (msg.mediaInfo?.filename) lines.push(padLine(chalk.dim(`  📁 ${msg.mediaInfo.filename.slice(0, width - 8)}`)));
  if (msg.mediaInfo?.filesize) {
    const sz = msg.mediaInfo.filesize > 1024 * 1024
      ? `${(msg.mediaInfo.filesize / 1024 / 1024).toFixed(2)} MB`
      : `${(msg.mediaInfo.filesize / 1024).toFixed(1)} KB`;
    lines.push(padLine(chalk.dim(`  📦 ${sz}`)));
  }
  if (msg.mediaInfo?.caption) lines.push(padLine(chalk.italic.dim(`  "${msg.mediaInfo.caption.slice(0, width - 8)}"`)));

  // Type-specific hints
  if (msg.type === 'image')    lines.push(padLine(chalk.dim('  🖼  Use /download to save & auto-open image')));
  if (msg.type === 'video')    lines.push(padLine(chalk.dim('  ▶   Use /download to save video')));
  if (msg.type === 'audio' || msg.type === 'ptt') {
    lines.push(padLine(chalk.dim('  ♫   ━━━━━━━━━━━━━━━━━━━━━━━━ (audio)')));
    lines.push(padLine(chalk.dim('  Use /download to save audio')));
  }
  if (msg.type === 'document') lines.push(padLine(chalk.dim('  📎  Use /download to save file')));
  if (msg.type === 'location' && msg.body) lines.push(padLine(`  📍  ${chalk.cyan(msg.body)}`));
  if (msg.type === 'sticker')  lines.push(padLine(chalk.dim('  🎭  Sticker (use /download to save as WebP)')));

  lines.push(chalk.gray('╰' + '─'.repeat(width) + '╯'));
  return lines.join('\n');
}

export async function downloadMedia(msg) {
  if (!msg.hasMedia || !msg.raw) throw new Error('No media in this message');
  const media = await msg.raw.downloadMedia();
  if (!media) throw new Error('Failed to download media — try again');
  const ext  = (media.mimetype || 'application/octet-stream').split('/')[1]?.split(';')[0] || 'bin';
  const name = msg.mediaInfo?.filename || `${msg.type}-${Date.now()}.${ext}`;
  const dest = path.join(MEDIA_DIR, name);
  fs.writeFileSync(dest, Buffer.from(media.data, 'base64'));
  return dest;
}

export async function tryRenderImagePixelArt(filePath, maxWidth = 36) {
  try {
    const jimpMod = await import('jimp').catch(() => null);
    if (!jimpMod) return null;
    const Jimp = jimpMod.Jimp || jimpMod.default;
    const img  = await Jimp.read(filePath);
    const h    = Math.floor(maxWidth / 2);
    img.resize({ w: maxWidth, h });
    const rows = [];
    for (let y = 0; y < h; y += 2) {
      let row = '';
      for (let x = 0; x < maxWidth; x++) {
        const top    = Jimp.intToRGBA(img.getPixelColor(x, y));
        const bottom = y + 1 < h ? Jimp.intToRGBA(img.getPixelColor(x, y + 1)) : top;
        row += chalk.rgb(top.r, top.g, top.b).bgRgb(bottom.r, bottom.g, bottom.b)('▀');
      }
      rows.push(row);
    }
    return rows;
  } catch (_) { return null; }
}
