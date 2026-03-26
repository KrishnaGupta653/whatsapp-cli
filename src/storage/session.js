/**
 * src/storage/session.js  v2
 * Session metadata store — persists last-known state, timestamps
 * NOTE: Actual WhatsApp auth tokens are handled by whatsapp-web.js LocalAuth
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR  = path.join(__dirname, '../../data');
const META_FILE = path.join(DATA_DIR, 'session-meta.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

export class SessionStore {
  static load() {
    try {
      if (fs.existsSync(META_FILE)) {
        return JSON.parse(fs.readFileSync(META_FILE, 'utf-8'));
      }
    } catch (_) {}
    return {};
  }

  static save(data) {
    try {
      const current = SessionStore.load();
      fs.writeFileSync(META_FILE, JSON.stringify({
        ...current,
        ...data,
        updatedAt: Date.now(),
      }, null, 2));
    } catch (_) {}
  }

  static clear() {
    try { if (fs.existsSync(META_FILE)) fs.unlinkSync(META_FILE); } catch (_) {}
  }
}
