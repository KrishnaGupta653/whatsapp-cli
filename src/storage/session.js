/**
 * Coalesced, atomic session metadata persistence.
 * WhatsApp credentials are managed separately by Baileys under .wa_auth.
 */

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ensureDataDir, getSessionMetaPath } from "../core/paths.js";
import { logger } from "../core/logger.js";

const WRITE_COALESCE_MS = 50;
let _flushTimer = null;
let _flushPromise = null;
let _beforeExitRegistered = false;
const _cache = new Map();
const _pendingWrites = new Map();

function _loadFromDisk(metaFile) {
  if (!fs.existsSync(metaFile)) return {};
  try {
    return JSON.parse(fs.readFileSync(metaFile, "utf8"));
  } catch (err) {
    throw new Error(`Could not read session metadata from ${metaFile}: ${err.message}`);
  }
}

async function _writeAtomically(metaFile, data) {
  const temporary = path.join(
    path.dirname(metaFile),
    `.${path.basename(metaFile)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    await fs.promises.writeFile(temporary, JSON.stringify(data, null, 2));
    await fs.promises.rename(temporary, metaFile);
  } catch (err) {
    try {
      await fs.promises.unlink(temporary);
    } catch (cleanupError) {
      if (cleanupError.code !== "ENOENT") {
        logger.debug(`Could not remove temporary session file: ${cleanupError.message}`);
      }
    }
    throw err;
  }
}

function _scheduleFlush() {
  if (_flushTimer) clearTimeout(_flushTimer);
  _flushTimer = setTimeout(() => {
    _flushTimer = null;
    void SessionStore.flush().catch((err) => {
      logger.error(`Session metadata write failed: ${err.message}`);
    });
  }, WRITE_COALESCE_MS);
  _flushTimer.unref?.();
}

export class SessionStore {
  static load() {
    const metaFile = getSessionMetaPath();
    if (_cache.has(metaFile)) return { ..._cache.get(metaFile) };
    const data = _loadFromDisk(metaFile);
    _cache.set(metaFile, data);
    return { ...data };
  }

  static save(data) {
    ensureDataDir();
    const metaFile = getSessionMetaPath();
    const current = _cache.has(metaFile)
      ? _cache.get(metaFile)
      : _loadFromDisk(metaFile);
    const next = {
      ...current,
      ...data,
      updatedAt: Date.now(),
    };
    _cache.set(metaFile, next);
    _pendingWrites.set(metaFile, next);
    _scheduleFlush();

    if (!_beforeExitRegistered) {
      _beforeExitRegistered = true;
      process.once("beforeExit", async () => {
        await SessionStore.flush();
      });
    }
  }

  static async flush() {
    if (_flushTimer) {
      clearTimeout(_flushTimer);
      _flushTimer = null;
    }
    if (_flushPromise) {
      await _flushPromise;
      if (_pendingWrites.size) return SessionStore.flush();
      return;
    }
    if (!_pendingWrites.size) return;
    const batch = [..._pendingWrites.entries()];
    _pendingWrites.clear();
    _flushPromise = (async () => {
      for (const [file, data] of batch) await _writeAtomically(file, data);
    })();
    try {
      await _flushPromise;
    } catch (err) {
      for (const [file, data] of batch) {
        if (!_pendingWrites.has(file)) _pendingWrites.set(file, data);
      }
      throw err;
    } finally {
      _flushPromise = null;
    }
  }

  static async clear() {
    await SessionStore.flush();
    const metaFile = getSessionMetaPath();
    _pendingWrites.delete(metaFile);
    _cache.delete(metaFile);
    try {
      await fs.promises.unlink(metaFile);
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  }
}

export function getLastSyncLabel() {
  const timestamp = Number(SessionStore.load().lastSyncedAt) || 0;
  return timestamp
    ? new Date(timestamp).toLocaleString()
    : "time unknown";
}
