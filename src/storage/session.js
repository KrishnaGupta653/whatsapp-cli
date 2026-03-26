/**
 * src/storage/session.js  v2
 * Session metadata store — persists last-known state, timestamps
 * NOTE: WhatsApp credentials are stored on disk by Baileys (useMultiFileAuthState under .wa_auth).
 */

import fs from 'fs';
import { ensureDataDir, getSessionMetaPath } from '../core/paths.js';

export class SessionStore {
  static load() {
    const metaFile = getSessionMetaPath();
    try {
      if (fs.existsSync(metaFile)) {
        return JSON.parse(fs.readFileSync(metaFile, 'utf-8'));
      }
    } catch (_) {}
    return {};
  }

  static save(data) {
    try {
      ensureDataDir();
      const metaFile = getSessionMetaPath();
      const current = SessionStore.load();
      fs.writeFileSync(
        metaFile,
        JSON.stringify(
          {
            ...current,
            ...data,
            updatedAt: Date.now(),
          },
          null,
          2,
        ),
      );
    } catch (_) {}
  }

  static clear() {
    try {
      const metaFile = getSessionMetaPath();
      if (fs.existsSync(metaFile)) fs.unlinkSync(metaFile);
    } catch (_) {}
  }
}
