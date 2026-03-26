/**
 * src/storage/messages.js  v2
 * Message storage — SQLite with JSON fallback, media metadata, search, pagination
 */

import fs from 'fs';
import path from 'path';
import { logger } from '../core/logger.js';
import { ensureDataDir, getDataDir } from '../core/paths.js';

// ─── SQLite with safe dynamic import ──────────────────────────────────────────
let Database = null;
let useSQLite = false;
let _initPromise = null;

async function _tryLoadSQLite() {
  try {
    const mod = await import('better-sqlite3');
    Database  = mod.default;
    useSQLite = true;
  } catch (_) {
    logger.debug('better-sqlite3 unavailable — using JSON storage fallback');
  }
}

async function _ensureInitialized() {
  if (_initPromise) return _initPromise;
  _initPromise = _tryLoadSQLite();
  return _initPromise;
}

// ─── SQLite Store ──────────────────────────────────────────────────────────────
class SQLiteStore {
  constructor() {
    this.db = new Database(path.join(getDataDir(), 'messages.db'));
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id          TEXT PRIMARY KEY,
        chat_id     TEXT NOT NULL,
        body        TEXT DEFAULT '',
        from_me     INTEGER NOT NULL DEFAULT 0,
        sender_name TEXT DEFAULT '',
        timestamp   INTEGER NOT NULL,
        type        TEXT DEFAULT 'chat',
        has_media   INTEGER DEFAULT 0,
        media_mime  TEXT,
        media_file  TEXT,
        ack_status  TEXT DEFAULT 'pending',
        created_at  INTEGER DEFAULT (unixepoch())
      );
      CREATE INDEX IF NOT EXISTS idx_chat_ts ON messages(chat_id, timestamp);
      CREATE INDEX IF NOT EXISTS idx_ts ON messages(timestamp);
    `);
    // Prepare statements once
    this._ins = this.db.prepare(`
      INSERT OR REPLACE INTO messages
        (id, chat_id, body, from_me, sender_name, timestamp, type, has_media, media_mime, media_file, ack_status)
      VALUES
        (@id, @chatId, @body, @fromMe, @senderName, @timestamp, @type, @hasMedia, @mediaMime, @mediaFile, @ackStatus)
    `);
    this._ackUpd = this.db.prepare(`UPDATE messages SET ack_status=@ack WHERE id=@id`);
  }

  save(msg) {
    try {
      this._ins.run({
        id:         msg.id || `local-${Date.now()}-${Math.random()}`,
        chatId:     msg.chatId || '',
        body:       msg.body || '',
        fromMe:     msg.fromMe ? 1 : 0,
        senderName: msg.senderName || '',
        timestamp:  msg.timestamp || Date.now(),
        type:       msg.type || 'chat',
        hasMedia:   msg.hasMedia ? 1 : 0,
        mediaMime:  msg.mediaInfo?.mimetype || null,
        mediaFile:  msg.mediaFile || null,
        ackStatus:  msg.ackStatus || 'pending',
      });
    } catch (err) { logger.debug(`DB save error: ${err.message}`); }
  }

  updateAck(id, ack) {
    try { this._ackUpd.run({ id, ack }); } catch (_) {}
  }

  getMessages(chatId, limit = 50) {
    return this.db.prepare(
      `SELECT * FROM messages WHERE chat_id=? ORDER BY timestamp ASC LIMIT ?`
    ).all(chatId, limit).map(_row2msg);
  }

  search(chatId, query, limit = 20) {
    return this.db.prepare(
      `SELECT * FROM messages WHERE chat_id=? AND body LIKE ? ORDER BY timestamp DESC LIMIT ?`
    ).all(chatId, `%${query}%`, limit).map(_row2msg);
  }

  getRecentChats(limit = 20) {
    return this.db.prepare(`
      SELECT chat_id,
             MAX(timestamp) AS last_ts,
             (SELECT body FROM messages m2 WHERE m2.chat_id=m1.chat_id ORDER BY timestamp DESC LIMIT 1) AS last_body,
             (SELECT type FROM messages m3 WHERE m3.chat_id=m1.chat_id ORDER BY timestamp DESC LIMIT 1) AS last_type
      FROM messages m1
      GROUP BY chat_id
      ORDER BY last_ts DESC
      LIMIT ?
    `).all(limit);
  }

  stats() {
    const total = this.db.prepare(`SELECT COUNT(*) as c FROM messages`).get().c;
    const chats = this.db.prepare(`SELECT COUNT(DISTINCT chat_id) as c FROM messages`).get().c;
    return { total, chats };
  }

  close() { try { this.db.close(); } catch (_) {} }
}

// ─── JSON Store fallback ───────────────────────────────────────────────────────
class JSONStore {
  constructor() {
    this._file = path.join(getDataDir(), 'messages.json');
    this._data = {};
    this._flushTimeout = null;
    this._isFlushPending = false;
    
    try {
      if (fs.existsSync(this._file))
        this._data = JSON.parse(fs.readFileSync(this._file, 'utf-8'));
    } catch (_) { this._data = {}; }
  }

  _flush() {
    // Debounce flush operations to avoid blocking the event loop
    if (this._flushTimeout) {
      clearTimeout(this._flushTimeout);
    }
    
    this._flushTimeout = setTimeout(async () => {
      if (this._isFlushPending) return; // Already flushing
      
      this._isFlushPending = true;
      try {
        await fs.promises.writeFile(this._file, JSON.stringify(this._data));
      } catch (err) {
        logger.debug(`JSON store flush error: ${err.message}`);
      }
      this._isFlushPending = false;
      this._flushTimeout = null;
    }, 500); // 500ms debounce
  }

  save(msg) {
    const cid = msg.chatId;
    if (!this._data[cid]) this._data[cid] = [];
    const idx = this._data[cid].findIndex(m => m.id === msg.id);
    if (idx >= 0) this._data[cid][idx] = msg;
    else {
      this._data[cid].push(msg);
      if (this._data[cid].length > 300) this._data[cid] = this._data[cid].slice(-300);
    }
    this._flush();
  }

  updateAck(id, ack) {
    for (const msgs of Object.values(this._data)) {
      const m = msgs.find(x => x.id === id);
      if (m) { m.ackStatus = ack; this._flush(); return; }
    }
  }

  getMessages(chatId, limit = 50) {
    return (this._data[chatId] || []).slice(-limit);
  }

  search(chatId, query, limit = 20) {
    const q = query.toLowerCase();
    return (this._data[chatId] || [])
      .filter(m => m.body?.toLowerCase().includes(q))
      .slice(-limit).reverse();
  }

  getRecentChats(limit = 20) {
    return Object.entries(this._data)
      .map(([chat_id, msgs]) => ({
        chat_id,
        last_body: msgs.at(-1)?.body || '',
        last_type: msgs.at(-1)?.type || 'chat',
        last_ts:   msgs.at(-1)?.timestamp || 0,
      }))
      .sort((a, b) => b.last_ts - a.last_ts)
      .slice(0, limit);
  }

  stats() {
    const chats = Object.keys(this._data).length;
    const total = Object.values(this._data).reduce((s, a) => s + a.length, 0);
    return { total, chats };
  }

  async close() {
    // Ensure any pending flush completes before closing
    if (this._flushTimeout) {
      clearTimeout(this._flushTimeout);
      if (!this._isFlushPending) {
        this._isFlushPending = true;
        try {
          await fs.promises.writeFile(this._file, JSON.stringify(this._data));
        } catch (err) {
          logger.debug(`JSON store final flush error: ${err.message}`);
        }
        this._isFlushPending = false;
      }
    }
  }
}

function _row2msg(row) {
  return {
    id:         row.id,
    chatId:     row.chat_id,
    body:       row.body,
    fromMe:     row.from_me === 1,
    senderName: row.sender_name,
    timestamp:  row.timestamp,
    type:       row.type,
    hasMedia:   row.has_media === 1,
    mediaInfo:  row.media_mime ? { mimetype: row.media_mime } : null,
    mediaFile:  row.media_file,
    ackStatus:  row.ack_status,
  };
}

export class MessageStore {
  constructor() {
    this._store = null;
    this._ready = false;
  }

  async _ensureReady() {
    if (this._ready) return;
    await _ensureInitialized();
    ensureDataDir();
    this._store = useSQLite ? new SQLiteStore() : new JSONStore();
    this._ready = true;
  }

  async save(msg) {
    await this._ensureReady();
    return this._store.save(msg);
  }

  async updateAck(id, ack) {
    await this._ensureReady();
    return this._store.updateAck(id, ack);
  }

  async getMessages(chatId, limit) {
    await this._ensureReady();
    return this._store.getMessages(chatId, limit);
  }

  async search(chatId, query, limit) {
    await this._ensureReady();
    return this._store.search(chatId, query, limit);
  }

  async getRecentChats(limit) {
    await this._ensureReady();
    return this._store.getRecentChats(limit);
  }

  async stats() {
    await this._ensureReady();
    return this._store.stats();
  }

  async close() {
    if (this._store) {
      return this._store.close();
    }
  }
}

// Factory function for creating initialized MessageStore
export async function createMessageStore() {
  const store = new MessageStore();
  await store._ensureReady();
  return store;
}
