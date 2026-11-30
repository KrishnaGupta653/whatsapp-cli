/**
 * Profile-scoped message, chat, and contact persistence.
 */

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { logger } from "../core/logger.js";
import { ensureDataDir, getDataDir } from "../core/paths.js";

const SCHEMA_VERSION = 1;
const WRITE_BATCH_MS = 250;
const WRITE_BATCH_SIZE = 200;
const MAX_PENDING_WRITES = 5000;
const MAX_MESSAGES_PER_CHAT = 2000;
const MAX_STORED_CONTACTS = 10000;
const ERROR_LOG_INTERVAL_MS = 60_000;

function _boundedLimit(value, fallback, maximum) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, Math.min(Math.floor(parsed), maximum));
}

let Database = null;
let useSQLite = false;
let _initPromise = null;
const _activeStores = new Set();
let _beforeExitRegistered = false;

async function _tryLoadSQLite() {
  try {
    const mod = await import("better-sqlite3");
    Database = mod.default;
    useSQLite = true;
  } catch (err) {
    logger.warn(
      `better-sqlite3 unavailable; using JSON storage fallback, which may be slower: ${err.message}`,
    );
  }
}

async function _ensureInitialized() {
  if (!_initPromise) _initPromise = _tryLoadSQLite();
  await _initPromise;
}

function _parseJsonFile(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Could not read stored data from ${file}: ${err.message}`);
  }
}

async function _writeJsonAtomically(file, value) {
  const temporary = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    await fs.promises.writeFile(temporary, JSON.stringify(value));
    await fs.promises.rename(temporary, file);
  } catch (err) {
    try {
      await fs.promises.unlink(temporary);
    } catch (cleanupError) {
      if (cleanupError.code !== "ENOENT") {
        logger.debug(`Could not remove temporary storage file: ${cleanupError.message}`);
      }
    }
    throw err;
  }
}

function _readChatId(chat) {
  return String(chat?.id || chat?.jid || chat?._serialized || "");
}

function _chatSnapshot(chat) {
  const id = _readChatId(chat);
  if (!id) return null;
  const name = String(chat.name || chat.notify || chat.subject || "");
  const unreadCount = Math.max(0, Number(chat.unreadCount) || 0);
  const conversationTimestamp = Math.max(
    0,
    Number(chat.conversationTimestamp) || 0,
  );
  return {
    id,
    name,
    subject: String(chat.subject || ""),
    unreadCount,
    conversationTimestamp,
    isMuted: Boolean(chat.isMuted),
    isGroup: id.endsWith("@g.us"),
    data: JSON.stringify({
      id,
      name,
      subject: String(chat.subject || ""),
      unreadCount,
      conversationTimestamp,
      isMuted: Boolean(chat.isMuted),
      isGroup: id.endsWith("@g.us"),
      archived: Boolean(chat.archived),
      pinned: Number(chat.pinned) || 0,
      ephemeralExpiration: Number(chat.ephemeralExpiration) || 0,
    }),
  };
}

function _contactSnapshot(contact) {
  const id = _readChatId(contact);
  if (!id) return null;
  const data = {
    id,
    name: String(contact.name || ""),
    notify: String(contact.notify || ""),
    phoneJid: String(contact.phoneJid || ""),
    verifiedName: String(contact.verifiedName || ""),
    shortName: String(contact.shortName || ""),
    isBusiness: Boolean(contact.isBusiness),
    isGroup: Boolean(contact.isGroup),
    status: String(contact.status || ""),
  };
  return { id, data: JSON.stringify(data), updatedAt: Date.now() };
}

function _asBuffer(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return Buffer.from(value);
  }
  return null;
}

function _normalizeMessage(msg) {
  const chatId = String(msg.chatId || msg.chat_id || "");
  const id = String(msg.id || `local-${Date.now()}-${randomUUID()}`);
  const parsedTimestamp = Number(msg.timestamp);
  const timestamp = Number.isFinite(parsedTimestamp) ? parsedTimestamp : Date.now();
  return {
    id,
    chatId,
    body: String(msg.body || ""),
    fromMe: Boolean(msg.fromMe),
    senderName: String(msg.senderName || ""),
    timestamp,
    type: String(msg.type || "chat"),
    hasMedia: Boolean(msg.hasMedia),
    mediaMime: msg.mediaInfo?.mimetype || null,
    mediaCaption: msg.mediaInfo?.caption || null,
    mediaFile: msg.mediaFile || null,
    ackStatus: String(msg.ackStatus || "pending"),
    rawMessage: _asBuffer(msg.rawMessage),
  };
}

function _row2msg(row) {
  return {
    id: row.id,
    chatId: row.chat_id,
    body: row.body || "",
    fromMe: row.from_me === 1,
    senderName: row.sender_name || "",
    timestamp: row.timestamp,
    type: row.type || "chat",
    hasMedia: row.has_media === 1,
    mediaInfo: row.media_mime
      ? { mimetype: row.media_mime, caption: row.media_caption || null }
      : null,
    mediaFile: row.media_file || null,
    ackStatus: row.ack_status || "pending",
  };
}

function _chatRow2record(row) {
  return {
    chat_id: row.chat_id,
    name: row.name || row.subject || "",
    subject: row.subject || "",
    unread_count: row.unread_count || 0,
    conversation_timestamp: row.conversation_timestamp || 0,
    is_muted: row.is_muted === 1,
    is_group: row.is_group === 1,
    last_ts: row.last_ts || 0,
    last_body: row.last_body || "",
    last_type: row.last_type || "chat",
    last_has_media: row.last_has_media === 1,
    last_media_caption: row.last_media_caption || null,
  };
}

function _messageToJson(message) {
  return {
    ...message,
    rawMessage: message.rawMessage?.toString("base64") || null,
  };
}

function _messageFromJson(message) {
  return {
    ...message,
    rawMessage: message.rawMessage
      ? Buffer.from(message.rawMessage, "base64")
      : null,
  };
}

class SQLiteStore {
  constructor(dataDir) {
    this.file = path.join(dataDir, "messages.db");
    this.hadExistingDatabase =
      fs.existsSync(this.file) && fs.statSync(this.file).size > 0;
    this.db = new Database(this.file);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
  }

  async initialize() {
    const version = Number(this.db.pragma("user_version", { simple: true })) || 0;
    if (version > SCHEMA_VERSION) {
      throw new Error(
        `Messages database schema ${version} is newer than supported schema ${SCHEMA_VERSION}; refusing to modify it.`,
      );
    }
    if (version < SCHEMA_VERSION && this.hadExistingDatabase) {
      const backup = `${this.file}.backup.${Date.now()}.${randomUUID()}`;
      await this.db.backup(backup);
    }

    this.db.transaction(() => {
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
      `);
      const columns = new Set(
        this.db.prepare("PRAGMA table_info(messages)").all().map((row) => row.name),
      );
      if (!columns.has("raw_message")) {
        this.db.exec("ALTER TABLE messages ADD COLUMN raw_message BLOB");
      }
      if (!columns.has("media_caption")) {
        this.db.exec("ALTER TABLE messages ADD COLUMN media_caption TEXT");
      }
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_chat_ts ON messages(chat_id, timestamp);
        CREATE INDEX IF NOT EXISTS idx_ts ON messages(timestamp);
        CREATE TABLE IF NOT EXISTS chats (
          id TEXT PRIMARY KEY,
          name TEXT DEFAULT '',
          subject TEXT DEFAULT '',
          unread_count INTEGER NOT NULL DEFAULT 0,
          conversation_timestamp INTEGER NOT NULL DEFAULT 0,
          is_muted INTEGER NOT NULL DEFAULT 0,
          is_group INTEGER NOT NULL DEFAULT 0,
          data TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chats_recent
          ON chats(conversation_timestamp DESC);
        CREATE TABLE IF NOT EXISTS contacts (
          id TEXT PRIMARY KEY,
          data TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_contacts_updated
          ON contacts(updated_at DESC);
      `);
      this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
    }).immediate();

    this._insertMessage = this.db.prepare(`
      INSERT INTO messages
        (id, chat_id, body, from_me, sender_name, timestamp, type, has_media,
         media_mime, media_file, ack_status, raw_message, media_caption)
      VALUES
        (@id, @chatId, @body, @fromMe, @senderName, @timestamp, @type, @hasMedia,
         @mediaMime, @mediaFile, @ackStatus, @rawMessage, @mediaCaption)
      ON CONFLICT(id) DO UPDATE SET
        chat_id=excluded.chat_id, body=excluded.body, from_me=excluded.from_me,
        sender_name=excluded.sender_name, timestamp=excluded.timestamp,
        type=excluded.type, has_media=excluded.has_media, media_mime=excluded.media_mime,
        media_file=COALESCE(excluded.media_file, messages.media_file),
        ack_status=excluded.ack_status,
        raw_message=COALESCE(excluded.raw_message, messages.raw_message),
        media_caption=excluded.media_caption
    `);
    this._insertChat = this.db.prepare(`
      INSERT INTO chats
        (id, name, subject, unread_count, conversation_timestamp, is_muted, is_group, data)
      VALUES
        (@id, @name, @subject, @unreadCount, @conversationTimestamp, @isMuted, @isGroup, @data)
      ON CONFLICT(id) DO UPDATE SET
        name=excluded.name, subject=excluded.subject,
        unread_count=excluded.unread_count,
        conversation_timestamp=excluded.conversation_timestamp,
        is_muted=excluded.is_muted, is_group=excluded.is_group, data=excluded.data
    `);
    this._insertContact = this.db.prepare(`
      INSERT INTO contacts (id, data, updated_at)
      VALUES (@id, @data, @updatedAt)
      ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at
    `);
    this._deleteMessage = this.db.prepare("DELETE FROM messages WHERE id=?");
    this._deleteChat = this.db.prepare("DELETE FROM chats WHERE id=?");
    this._deleteChatMessages = this.db.prepare(
      "DELETE FROM messages WHERE chat_id=?",
    );
    this._updateAck = this.db.prepare(
      "UPDATE messages SET ack_status=? WHERE id=?",
    );
    this._deleteOldMessages = this.db.prepare(`
      DELETE FROM messages
      WHERE chat_id=?
        AND id NOT IN (
          SELECT id FROM messages WHERE chat_id=?
          ORDER BY timestamp DESC, rowid DESC LIMIT ?
        )
    `);
  }

  applyBatch(operations) {
    const touchedChats = new Set();
    this.db.transaction(() => {
      for (const operation of operations) {
        if (operation.type === "message") {
          this._insertMessage.run({
            ...operation.value,
            fromMe: operation.value.fromMe ? 1 : 0,
            hasMedia: operation.value.hasMedia ? 1 : 0,
          });
          if (operation.value.chatId) touchedChats.add(operation.value.chatId);
        } else if (operation.type === "chat") {
          this._insertChat.run({
            ...operation.value,
            isMuted: operation.value.isMuted ? 1 : 0,
            isGroup: operation.value.isGroup ? 1 : 0,
          });
        } else if (operation.type === "contact") {
          this._insertContact.run(operation.value);
        } else if (operation.type === "ack") {
          this._updateAck.run(operation.ack, operation.id);
        } else if (operation.type === "delete-message") {
          this._deleteMessage.run(operation.id);
        } else if (operation.type === "delete-chat") {
          this._deleteChat.run(operation.id);
          this._deleteChatMessages.run(operation.id);
        }
      }
      for (const chatId of touchedChats) {
        this._deleteOldMessages.run(
          chatId,
          chatId,
          MAX_MESSAGES_PER_CHAT,
        );
      }
    }).immediate();
  }

  getMessages(chatId, limit = 50) {
    limit = _boundedLimit(limit, 50, MAX_MESSAGES_PER_CHAT);
    if (!limit) return [];
    return this.db
      .prepare(
        `SELECT * FROM (
           SELECT messages.*, rowid AS store_order
           FROM messages WHERE chat_id=?
           ORDER BY timestamp DESC, rowid DESC LIMIT ?
         ) ORDER BY timestamp ASC, store_order ASC`,
      )
      .all(chatId, limit)
      .map(_row2msg);
  }

  getMessagesBefore(chatId, id, limit = 50) {
    limit = _boundedLimit(limit, 50, MAX_MESSAGES_PER_CHAT);
    if (!limit) return [];
    const target = this.db
      .prepare(
        "SELECT timestamp, rowid AS store_order FROM messages WHERE chat_id=? AND id=?",
      )
      .get(chatId, id);
    if (!target || limit <= 0) return [];
    return this.db
      .prepare(
        `SELECT * FROM (
           SELECT messages.*, rowid AS store_order
           FROM messages
           WHERE chat_id=? AND
             (timestamp < ? OR (timestamp = ? AND rowid < ?))
           ORDER BY timestamp DESC, rowid DESC LIMIT ?
         ) ORDER BY timestamp ASC, store_order ASC`,
      )
      .all(chatId, target.timestamp, target.timestamp, target.store_order, limit)
      .map(_row2msg);
  }

  getRawMessage(id) {
    const row = this.db
      .prepare("SELECT raw_message FROM messages WHERE id=?")
      .get(id);
    return row?.raw_message ? Buffer.from(row.raw_message) : null;
  }

  search(chatId, query, limit = 20) {
    limit = _boundedLimit(limit, 20, MAX_MESSAGES_PER_CHAT);
    if (!limit) return [];
    return this.db
      .prepare(
        `SELECT * FROM messages WHERE chat_id=? AND body LIKE ?
         ORDER BY timestamp DESC, rowid DESC LIMIT ?`,
      )
      .all(chatId, `%${query}%`, limit)
      .map(_row2msg);
  }

  getRecentChats(limit = 20, { unread = false } = {}) {
    limit = _boundedLimit(limit, 20, MAX_STORED_CONTACTS);
    if (!limit) return [];
    return this.db
      .prepare(
        `SELECT chat_id, name, subject, unread_count, conversation_timestamp,
                is_muted, is_group, last_ts, last_body, last_type, last_has_media,
                last_media_caption
         FROM (
           SELECT c.id AS chat_id, c.name, c.subject, c.unread_count,
                  c.conversation_timestamp, c.is_muted, c.is_group,
                  COALESCE(
                    (SELECT MAX(m.timestamp) FROM messages m WHERE m.chat_id=c.id),
                    c.conversation_timestamp * 1000, 0
                  ) AS last_ts,
                  (SELECT m.body FROM messages m WHERE m.chat_id=c.id
                   ORDER BY m.timestamp DESC, m.rowid DESC LIMIT 1) AS last_body,
                  (SELECT m.type FROM messages m WHERE m.chat_id=c.id
                   ORDER BY m.timestamp DESC, m.rowid DESC LIMIT 1) AS last_type,
                  (SELECT m.has_media FROM messages m WHERE m.chat_id=c.id
                   ORDER BY m.timestamp DESC, m.rowid DESC LIMIT 1) AS last_has_media,
                  (SELECT m.media_caption FROM messages m WHERE m.chat_id=c.id
                   ORDER BY m.timestamp DESC, m.rowid DESC LIMIT 1) AS last_media_caption
           FROM chats c
           UNION ALL
           SELECT m.chat_id, '', '', 0, 0, 0, 0,
                  m.last_ts, m.last_body, m.last_type, m.last_has_media,
                  m.last_media_caption
           FROM (
             SELECT chat_id, MAX(timestamp) AS last_ts,
                    (SELECT body FROM messages newest
                     WHERE newest.chat_id=messages.chat_id
                     ORDER BY timestamp DESC, rowid DESC LIMIT 1) AS last_body,
                    (SELECT type FROM messages newest
                     WHERE newest.chat_id=messages.chat_id
                     ORDER BY timestamp DESC, rowid DESC LIMIT 1) AS last_type,
                    (SELECT has_media FROM messages newest
                     WHERE newest.chat_id=messages.chat_id
                     ORDER BY timestamp DESC, rowid DESC LIMIT 1) AS last_has_media,
                    (SELECT media_caption FROM messages newest
                     WHERE newest.chat_id=messages.chat_id
                     ORDER BY timestamp DESC, rowid DESC LIMIT 1) AS last_media_caption
             FROM messages
             GROUP BY chat_id
           ) m
           WHERE NOT EXISTS (SELECT 1 FROM chats c WHERE c.id=m.chat_id)
         )
         WHERE (? = 0 OR unread_count > 0)
         ORDER BY last_ts DESC LIMIT ?`,
      )
      .all(unread ? 1 : 0, limit)
      .map(_chatRow2record);
  }

  getContacts(limit = MAX_STORED_CONTACTS) {
    limit = _boundedLimit(limit, MAX_STORED_CONTACTS, MAX_STORED_CONTACTS);
    return this.db
      .prepare("SELECT data FROM contacts ORDER BY updated_at DESC LIMIT ?")
      .all(limit)
      .map((row) => JSON.parse(row.data));
  }

  stats() {
    return {
      total: this.db.prepare("SELECT COUNT(*) AS c FROM messages").get().c,
      chats: this.db
        .prepare(
          "SELECT COUNT(*) AS c FROM (SELECT id FROM chats UNION SELECT chat_id FROM messages)",
        )
        .get().c,
      contacts: this.db.prepare("SELECT COUNT(*) AS c FROM contacts").get().c,
    };
  }

  close() {
    this.db.close();
  }
}

class JSONStore {
  constructor(dataDir) {
    this._messagesFile = path.join(dataDir, "messages.json");
    this._chatsFile = path.join(dataDir, "chats.json");
    this._contactsFile = path.join(dataDir, "contacts.json");
    this._messages = _parseJsonFile(this._messagesFile, {});
    this._chats = _parseJsonFile(this._chatsFile, {});
    this._contacts = _parseJsonFile(this._contactsFile, {});
    this._messageIndex = new Map();
    this._messageById = new Map();
    this._flushTimeout = null;
    for (const [chatId, messages] of Object.entries(this._messages)) {
      if (!Array.isArray(messages)) {
        throw new Error(`Invalid message history for chat ${chatId}`);
      }
      for (const message of messages) {
        if (message.id) {
          this._messageIndex.set(message.id, chatId);
          this._messageById.set(message.id, message);
        }
      }
    }
  }

  applyBatch(operations) {
    let messagesChanged = false;
    let chatsChanged = false;
    let contactsChanged = false;
    for (const operation of operations) {
      if (operation.type === "message") {
        const message = _messageToJson(operation.value);
        const list = (this._messages[message.chatId] ||= []);
        const index = list.findIndex((entry) => entry.id === message.id);
        if (index >= 0) list[index] = message;
        else list.push(message);
        if (list.length > MAX_MESSAGES_PER_CHAT) {
          const removed = list.splice(0, list.length - MAX_MESSAGES_PER_CHAT);
          for (const entry of removed) {
            this._messageIndex.delete(entry.id);
            this._messageById.delete(entry.id);
          }
        }
        this._messageIndex.set(message.id, message.chatId);
        this._messageById.set(message.id, message);
        messagesChanged = true;
      } else if (operation.type === "chat") {
        this._chats[operation.value.id] = JSON.parse(operation.value.data);
        chatsChanged = true;
      } else if (operation.type === "contact") {
        this._contacts[operation.value.id] = JSON.parse(operation.value.data);
        contactsChanged = true;
      } else if (operation.type === "ack") {
        const message = this._messageById.get(operation.id);
        if (message) {
          message.ackStatus = operation.ack;
          messagesChanged = true;
        }
      } else if (operation.type === "delete-message") {
        const chatId = this._messageIndex.get(operation.id);
        const list = chatId ? this._messages[chatId] : null;
        if (list) {
          const index = list.findIndex((entry) => entry.id === operation.id);
          if (index >= 0) list.splice(index, 1);
          this._messageIndex.delete(operation.id);
          this._messageById.delete(operation.id);
          messagesChanged = true;
        }
      } else if (operation.type === "delete-chat") {
        delete this._chats[operation.id];
        delete this._messages[operation.id];
        for (const [id, chatId] of this._messageIndex) {
          if (chatId === operation.id) {
            this._messageIndex.delete(id);
            this._messageById.delete(id);
          }
        }
        chatsChanged = true;
        messagesChanged = true;
      }
    }
    if (messagesChanged) this._scheduleFlush(this._messagesFile);
    if (chatsChanged) this._scheduleFlush(this._chatsFile);
    if (contactsChanged) this._scheduleFlush(this._contactsFile);
  }

  _scheduleFlush(file) {
    if (this._flushTimeout) clearTimeout(this._flushTimeout);
    this._flushTimeout = setTimeout(() => {
      this._flushTimeout = null;
      void this._writePending().catch((err) => {
        logger.error(`JSON storage write failed: ${err.message}`);
      });
    }, 500);
    this._flushTimeout.unref?.();
    this._pendingFiles ||= new Set();
    this._pendingFiles.add(file);
  }

  async _writePending() {
    if (this._writePromise) {
      await this._writePromise;
      if (this._pendingFiles?.size) return this._writePending();
      return;
    }
    const files = [...(this._pendingFiles || [])];
    if (!files.length) return;
    this._writePromise = (async () => {
      for (const file of files) {
        const value =
          file === this._messagesFile
            ? this._messages
            : file === this._chatsFile
              ? this._chats
              : this._contacts;
        await _writeJsonAtomically(file, value);
        this._pendingFiles.delete(file);
      }
    })();
    try {
      await this._writePromise;
    } finally {
      this._writePromise = null;
    }
    if (this._pendingFiles.size) return this._writePending();
  }

  getMessages(chatId, limit = 50) {
    limit = _boundedLimit(limit, 50, MAX_MESSAGES_PER_CHAT);
    if (!limit) return [];
    return (this._messages[chatId] || [])
      .slice(-limit)
      .map(_messageFromJson)
      .map((message) => ({
        ...message,
        chatId,
        mediaInfo: message.mediaInfo || null,
      }));
  }

  getMessagesBefore(chatId, id, limit = 50) {
    limit = _boundedLimit(limit, 50, MAX_MESSAGES_PER_CHAT);
    if (!limit) return [];
    const messages = this._messages[chatId] || [];
    const index = messages.findIndex((message) => message.id === id);
    if (index <= 0 || limit <= 0) return [];
    return messages
      .slice(Math.max(0, index - limit), index)
      .map(_messageFromJson);
  }

  getRawMessage(id) {
    const message = this._messageById.get(id);
    return message?.rawMessage
      ? Buffer.from(message.rawMessage, "base64")
      : null;
  }

  search(chatId, query, limit = 20) {
    limit = _boundedLimit(limit, 20, MAX_MESSAGES_PER_CHAT);
    if (!limit) return [];
    const needle = query.toLowerCase();
    return (this._messages[chatId] || [])
      .filter((message) => message.body?.toLowerCase().includes(needle))
      .slice(-limit)
      .reverse()
      .map(_messageFromJson);
  }

  getRecentChats(limit = 20, { unread = false } = {}) {
    limit = _boundedLimit(limit, 20, MAX_STORED_CONTACTS);
    if (!limit) return [];
    const ids = new Set([
      ...Object.keys(this._chats),
      ...Object.keys(this._messages),
    ]);
    return [...ids]
      .map((chatId) => {
        const chat = this._chats[chatId] || {};
        const messages = this._messages[chatId] || [];
        const last = messages.at(-1);
        const storedTimestamp = Number(chat.conversationTimestamp) || 0;
        const chatTimestamp =
          storedTimestamp && storedTimestamp < 1_000_000_000_000
            ? storedTimestamp * 1000
            : storedTimestamp;
        return {
          chat_id: chatId,
          name: chat.name || chat.subject || "",
          subject: chat.subject || "",
          unread_count: chat.unreadCount || 0,
          conversation_timestamp: storedTimestamp,
          is_muted: Boolean(chat.isMuted),
          is_group: chat.isGroup ?? chatId.endsWith("@g.us"),
          last_ts: Math.max(Number(last?.timestamp) || 0, chatTimestamp),
          last_body: last?.body || "",
          last_type: last?.type || "chat",
          last_has_media: Boolean(last?.hasMedia),
          last_media_caption: last?.mediaInfo?.caption || null,
        };
      })
      .filter((chat) => !unread || Number(chat.unread_count) > 0)
      .sort((a, b) => b.last_ts - a.last_ts)
      .slice(0, limit);
  }

  getContacts(limit = MAX_STORED_CONTACTS) {
    limit = _boundedLimit(limit, MAX_STORED_CONTACTS, MAX_STORED_CONTACTS);
    return Object.values(this._contacts).slice(0, limit);
  }

  stats() {
    return {
      total: Object.values(this._messages).reduce(
        (sum, messages) => sum + messages.length,
        0,
      ),
      chats: new Set([
        ...Object.keys(this._chats),
        ...Object.keys(this._messages),
      ]).size,
      contacts: Object.keys(this._contacts).length,
    };
  }

  async flush() {
    if (this._flushTimeout) {
      clearTimeout(this._flushTimeout);
      this._flushTimeout = null;
    }
    await this._writePending();
  }

  async close() {
    await this.flush();
  }
}

function _searchText(value) {
  return String(value || "").trim().toLowerCase();
}

function _phoneDigits(value) {
  return String(value || "").replace(/\D/g, "");
}

export class MessageStore {
  constructor({ dataDir, backend = "auto" } = {}) {
    if (!["auto", "sqlite", "json"].includes(backend)) {
      throw new Error(`Unsupported message storage backend: ${backend}`);
    }
    if (dataDir !== undefined && (typeof dataDir !== "string" || !dataDir.trim())) {
      throw new Error("Message storage dataDir must be a non-empty path");
    }
    this.dataDir = dataDir ? path.resolve(dataDir) : null;
    this.backend = backend;
    this._store = null;
    this._ready = false;
    this._closed = false;
    this._pendingWrites = [];
    this._flushTimeout = null;
    this._flushPromise = null;
    this._lastStorageErrorAt = 0;
  }

  async _ensureReady() {
    if (this._ready) return;
    const dataDir = this.dataDir || getDataDir();
    if (this.dataDir) fs.mkdirSync(dataDir, { recursive: true });
    else ensureDataDir();

    if (this.backend === "json") {
      this._store = new JSONStore(dataDir);
    } else {
      await _ensureInitialized();
      if (this.backend === "sqlite" && !useSQLite) {
        throw new Error("SQLite storage was requested but better-sqlite3 is unavailable");
      }
      if (useSQLite) {
        const store = new SQLiteStore(dataDir);
        try {
          await store.initialize();
        } catch (err) {
          store.close();
          throw err;
        }
        this._store = store;
      } else {
        this._store = new JSONStore(dataDir);
      }
    }
    this._ready = true;
    this._closed = false;
    _activeStores.add(this);
    if (!_beforeExitRegistered) {
      _beforeExitRegistered = true;
      process.once("beforeExit", async () => {
        for (const activeStore of [..._activeStores]) {
          await activeStore.close();
        }
      });
    }
  }

  _reportStorageError(err, prefix = "Storage write failed") {
    const now = Date.now();
    if (now - this._lastStorageErrorAt < ERROR_LOG_INTERVAL_MS) return;
    this._lastStorageErrorAt = now;
    logger.error(`${prefix}: ${err.message}`);
  }

  _scheduleBatchFlush(delay = WRITE_BATCH_MS) {
    if (this._flushTimeout || this._closed) return;
    this._flushTimeout = setTimeout(() => {
      this._flushTimeout = null;
      void this._flushBatch().catch((err) =>
        this._reportStorageError(err),
      );
    }, delay);
    this._flushTimeout.unref?.();
  }

  _enqueue(operation) {
    if (!this._ready || this._closed) {
      const err = new Error("Message store is not open for writes");
      this._reportStorageError(err);
      return false;
    }
    if (this._pendingWrites.length >= MAX_PENDING_WRITES) {
      this._pendingWrites.shift();
      this._reportStorageError(
        new Error(`Write buffer reached ${MAX_PENDING_WRITES} pending operations`),
        "Storage write buffer overflow; oldest operation dropped",
      );
    }
    this._pendingWrites.push(operation);
    if (this._pendingWrites.length >= WRITE_BATCH_SIZE) {
      void this._flushBatch().catch((err) =>
        this._reportStorageError(err),
      );
    } else this._scheduleBatchFlush();
    return true;
  }

  enqueueMessage(msg) {
    const message = _normalizeMessage(msg);
    if (!message.chatId) {
      this._reportStorageError(new Error("Cannot persist a message without a chat ID"));
      return false;
    }
    return this._enqueue({ type: "message", value: message });
  }

  enqueueMessages(messages) {
    for (const message of messages || []) this.enqueueMessage(message);
  }

  enqueueChat(chat) {
    const value = _chatSnapshot(chat);
    return value ? this._enqueue({ type: "chat", value }) : false;
  }

  enqueueChats(chats) {
    for (const chat of chats || []) this.enqueueChat(chat);
  }

  enqueueContact(contact) {
    const value = _contactSnapshot(contact);
    return value ? this._enqueue({ type: "contact", value }) : false;
  }

  enqueueContacts(contacts) {
    for (const contact of contacts || []) this.enqueueContact(contact);
  }

  enqueueAck(id, ack) {
    return this._enqueue({ type: "ack", id, ack });
  }

  enqueueDeleteMessage(id) {
    return this._enqueue({ type: "delete-message", id });
  }

  enqueueDeleteChat(id) {
    return this._enqueue({ type: "delete-chat", id });
  }

  async _flushBatch() {
    if (this._flushPromise) {
      await this._flushPromise;
      if (this._pendingWrites.length) return this._flushBatch();
      return;
    }
    if (!this._pendingWrites.length) return;
    if (this._flushTimeout) {
      clearTimeout(this._flushTimeout);
      this._flushTimeout = null;
    }
    const operations = this._pendingWrites.splice(0, WRITE_BATCH_SIZE);
    this._flushPromise = Promise.resolve().then(() =>
      this._store.applyBatch(operations),
    );
    try {
      await this._flushPromise;
    } catch (err) {
      const capacity = MAX_PENDING_WRITES - this._pendingWrites.length;
      if (capacity > 0) {
        this._pendingWrites.unshift(...operations.slice(0, capacity));
      }
      if (!this._closing && this._pendingWrites.length) {
        this._scheduleBatchFlush(1000);
      }
      this._reportStorageError(err);
      throw err;
    } finally {
      this._flushPromise = null;
    }
    if (this._pendingWrites.length) {
      this._scheduleBatchFlush(0);
    }
  }

  async save(msg) {
    await this._ensureReady();
    this.enqueueMessage(msg);
  }

  async updateAck(id, ack) {
    await this._ensureReady();
    this.enqueueAck(id, ack);
  }

  async getMessages(chatId, limit = 50) {
    await this._ensureReady();
    return this._store.getMessages(chatId, limit);
  }

  async getRawMessage(id) {
    await this._ensureReady();
    return this._store.getRawMessage(id);
  }

  async getMessagesBefore(chatId, id, limit = 50) {
    await this._ensureReady();
    return this._store.getMessagesBefore(chatId, id, limit);
  }

  async search(chatId, query, limit = 20) {
    await this._ensureReady();
    return this._store.search(chatId, query, limit);
  }

  async getRecentChats(limit = 20, options = {}) {
    await this._ensureReady();
    return this._store.getRecentChats(limit, options);
  }

  async getContacts(limit = MAX_STORED_CONTACTS) {
    await this._ensureReady();
    return this._store.getContacts(limit);
  }

  async findChat(query) {
    await this._ensureReady();
    const needle = _searchText(query);
    if (!needle) return null;
    const chats = this._store.getRecentChats(MAX_STORED_CONTACTS);
    const contacts = this._store.getContacts(MAX_STORED_CONTACTS);
    const digits = _phoneDigits(needle);
    const contactIds = new Set(
      contacts
        .filter((contact) => {
          const names = [contact.notify, contact.name, contact.verifiedName]
            .map(_searchText)
            .filter(Boolean);
          const number = _phoneDigits(contact.phoneJid || contact.id);
          return (
            contact.id.toLowerCase() === needle ||
            (digits && number.endsWith(digits)) ||
            names.some((name) => name.includes(needle))
          );
        })
        .map((contact) => contact.id),
    );
    const matches = chats.filter((chat) => {
      const id = _searchText(chat.chat_id);
      const name = _searchText(chat.name || chat.subject);
      return (
        id === needle ||
        (digits && _phoneDigits(chat.chat_id).endsWith(digits)) ||
        name.includes(needle) ||
        contactIds.has(chat.chat_id)
      );
    });
    const exact = matches.filter(
      (chat) =>
        _searchText(chat.chat_id) === needle ||
        _searchText(chat.name) === needle ||
        _searchText(chat.subject) === needle,
    );
    if (exact.length === 1) return exact[0];
    if (matches.length > 1) {
      throw new Error(
        `Multiple saved chats match "${query}". Use a more specific name or phone number.`,
      );
    }
    return matches[0] || null;
  }

  async stats() {
    await this._ensureReady();
    return this._store.stats();
  }

  async flush() {
    if (!this._ready || this._closed) return;
    while (this._pendingWrites.length) await this._flushBatch();
    if (this._flushPromise) await this._flushPromise;
    await this._store.flush?.();
  }

  async close() {
    if (!this._store || this._closed) return;
    this._closing = true;
    if (this._flushTimeout) {
      clearTimeout(this._flushTimeout);
      this._flushTimeout = null;
    }
    try {
      await this.flush();
    } finally {
      this._closed = true;
      _activeStores.delete(this);
      await this._store.close();
    }
  }
}

export async function createMessageStore(options) {
  const store = new MessageStore(options);
  await store._ensureReady();
  return store;
}
