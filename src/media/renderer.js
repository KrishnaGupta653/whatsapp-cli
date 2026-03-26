/**
 * src/media/renderer.js
 * Terminal media renderer — rich cards, pixel-art image preview, download support
 */

import chalk from 'chalk';
import stripAnsi from 'strip-ansi';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { Jimp } from 'jimp';
import { termWidth } from '../core/terminal.js';
import { ensureMediaDir, getMediaDir } from '../core/paths.js';
import { logger } from '../core/logger.js';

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

export function extFromMimetype(mimetype) {
  const part =
    (mimetype || 'application/octet-stream').split('/')[1]?.split(';')[0]?.trim() ||
    'bin';
  const base = part.includes('+') ? part.split('+')[0] : part;
  const safe = base.replace(/[^a-z0-9]/gi, '');
  if (!safe || safe === 'octetstream') return 'bin';
  return safe;
}

export function hashMediaBuffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
}

/**
 * @param {string} mediaDir
 * @param {number} maxBytes
 * @returns {number} bytes freed
 */
export function pruneMediaDirectory(mediaDir, maxBytes) {
  if (!fs.existsSync(mediaDir)) return 0;
  const files = [];
  for (const name of fs.readdirSync(mediaDir)) {
    const fp = path.join(mediaDir, name);
    let st;
    try {
      st = fs.statSync(fp);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    files.push({ fp, size: st.size, mtime: st.mtimeMs });
  }
  let total = files.reduce((s, f) => s + f.size, 0);
  if (total <= maxBytes) return 0;
  files.sort((a, b) => a.mtime - b.mtime);
  let freed = 0;
  for (const f of files) {
    if (total <= maxBytes) break;
    try {
      fs.unlinkSync(f.fp);
      total -= f.size;
      freed += f.size;
    } catch (_) {}
  }
  return freed;
}

export function renderMediaCard(msg) {
  const width = Math.min(termWidth() - 4, 68);
  const meta  = getTypeMeta(msg.type);
  const lines = [];
  const bl = chalk.gray('│');

  const padLine = (content) => {
    const plain = stripAnsi(content);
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

export async function downloadMedia(msg, client = null) {
  if (!msg.hasMedia) throw new Error('No media in this message');
  
  let rawMsg = msg.raw;
  
  // If no raw message (e.g., from storage), try to fetch it from client
  if (!rawMsg && client && msg.id) {
    try {
      rawMsg = await client.getMessageById(msg.id);
    } catch (err) {
      throw new Error(`Cannot fetch raw message for download: ${err.message}`);
    }
  }
  
  if (!rawMsg) {
    throw new Error('No raw message available for download - message may be too old');
  }
  
  const media = await rawMsg.downloadMedia();
  if (!media) throw new Error('Failed to download media — try again');
  const buffer = Buffer.from(media.data, 'base64');
  const hash = hashMediaBuffer(buffer);
  const ext = extFromMimetype(media.mimetype);
  const typeTag =
    String(msg.type || 'media').replace(/[^a-z0-9_-]/gi, '_') || 'media';
  const name = `${typeTag}-${hash}.${ext}`;
  ensureMediaDir();
  const mediaDir = getMediaDir();
  const dest = path.join(mediaDir, name);
  let cached = false;
  if (fs.existsSync(dest)) {
    cached = true;
    try {
      const now = new Date();
      fs.utimesSync(dest, now, now);
    } catch (_) {}
  } else {
    fs.writeFileSync(dest, buffer);
  }

  const maxMb = parseFloat(process.env.MAX_MEDIA_CACHE_MB ?? '500');
  const cap =
    Number.isFinite(maxMb) && maxMb > 0 ? Math.floor(maxMb * 1024 * 1024) : null;
  if (cap != null) {
    const freed = pruneMediaDirectory(mediaDir, cap);
    if (freed > 0) {
      logger.success(
        `Media cache pruned: freed ${(freed / 1024 / 1024).toFixed(2)} MB`,
      );
    }
  }

  return { path: dest, cached };
}

// Convert integer color to RGBA object (jimp 1.x compatibility)
function intToRGBA(color) {
  return {
    r: (color >>> 24) & 0xff,
    g: (color >>> 16) & 0xff,
    b: (color >>> 8) & 0xff,
    a: color & 0xff,
  };
}

export async function tryRenderImagePixelArt(filePath, maxWidth = 36) {
  try {
    const img = await Jimp.read(filePath);
    const h = Math.floor(maxWidth / 2);
    img.resize({ w: maxWidth, h: h });
    const rows = [];
    for (let y = 0; y < h; y += 2) {
      let row = '';
      for (let x = 0; x < maxWidth; x++) {
        const top = intToRGBA(img.getPixelColor(x, y));
        const bottom = y + 1 < h ? intToRGBA(img.getPixelColor(x, y + 1)) : top;
        row += chalk.rgb(top.r, top.g, top.b).bgRgb(bottom.r, bottom.g, bottom.b)('▀');
      }
      rows.push(row);
    }
    return rows;
  } catch {
    return null;
  }
}
