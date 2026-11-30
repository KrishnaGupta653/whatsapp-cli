/**
 * src/core/client.js — @whiskeysockets/baileys backend, wweb-compatible surface for CLI.
 */

import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  isJidGroup,
  jidDecode,
  proto,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import fs from "node:fs";
import qrcode from "qrcode-terminal";
import pino from "pino";
import { randomUUID } from "node:crypto";
import { isDebug, isVerbose, logger } from "./logger.js";
import { bus, EV } from "./events.js";
import { canSend } from "./ratelimit.js";
import { SessionStore } from "../storage/session.js";
import { createMessageStore } from "../storage/messages.js";
import {
  ensureAuthDir,
  ensureDataDir,
  getAuthDir,
  getClientLockPath,
} from "./paths.js";
import { BaileysDataStore } from "./baileys-store.js";
import {
  baileysToEnriched,
  baileysToWwebMessage,
  parseSerializedMessageKey,
  serializeMessageKey,
  statusToAckIndex,
} from "./baileys-compat.js";

// ─── Singleton ───────────────────────────────────────────────────────────────
let _sock = null;
let _store = null;
let _messageStore = null;
let _saveCreds = null;
let _facade = null;
let _state = "DISCONNECTED";
let _reconnectAttempts = 0;
let _manualDisconnect = false;
let _connectPromise = null;
let _storeDisposer = null;
let _clientLockToken = null;
let _clientLockPath = null;
let _lockExitHandler = null;
let _lifecycleGeneration = 0;
let _syncReady = false;
const _syncWaiters = new Set();
const _socketListeners = new WeakMap();
const MAX_RECONNECT = 10;
const BASE_RECONNECT_MS = 2000;
const HEARTBEAT_INTERVAL_MS = 60_000;
const CONNECTION_STABLE_MS = 30_000;
const MARK_ONLINE_ON_CONNECT =
  process.env.WA_MARK_ONLINE_ON_CONNECT === "1";

let _heartbeatTimer = null;
let _stabilityTimer = null;
let _heartbeatEnabled = true;
let _botDryRun = false;

function _stopHeartbeat() {
  if (_heartbeatTimer != null) {
    clearInterval(_heartbeatTimer);
    _heartbeatTimer = null;
  }
}

function _wsOpen(sock) {
  try {
    return sock?.ws?.readyState === 1;
  } catch {
    return false;
  }
}

function _startHeartbeat(sock) {
  _stopHeartbeat();
  if (!_heartbeatEnabled) return;
  let _missedBeats = 0;
  _heartbeatTimer = setInterval(() => {
    if (!_sock || _sock !== sock) {
      _stopHeartbeat();
      return;
    }
    if (!_wsOpen(_sock)) {
      _missedBeats++;
      // Only act after 2 consecutive missed beats to avoid false positives
      if (_missedBeats >= 2) {
        logger.verbose("Heartbeat failed: WebSocket not open (auto-reconnecting)");
        _stopHeartbeat();
        _state = "DISCONNECTED";
        bus.emit(EV.CLIENT_DISCONNECTED, "heartbeat_failed");
      }
    } else {
      _missedBeats = 0;
      logger.verbose("Heartbeat OK: WebSocket open");
    }
  }, HEARTBEAT_INTERVAL_MS);
}

export function getState() {
  return _state;
}

export function getClient() {
  return _facade;
}

function _processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err.code === "ESRCH") return false;
    if (err.code === "EPERM") return true;
    throw err;
  }
}

function _acquireClientLock() {
  if (_clientLockToken) return;
  ensureDataDir();
  const lockPath = getClientLockPath();
  const token = randomUUID();
  const contents = JSON.stringify({
    pid: process.pid,
    startedAt: Date.now(),
    token,
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(lockPath, contents, { flag: "wx", mode: 0o600 });
      _clientLockToken = token;
      _clientLockPath = lockPath;
      _lockExitHandler = _releaseClientLockAtExit;
      process.once("exit", _lockExitHandler);
      return;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }

    let existing;
    try {
      existing = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    } catch (err) {
      if (err.code === "ENOENT") continue;
      throw new Error(
        `Cannot read the WhatsApp profile lock at ${lockPath}: ${err.message}`,
      );
    }

    if (_processIsAlive(existing?.pid)) {
      throw new Error(
        `WhatsApp profile is already in use by process ${existing.pid}. Close that process before starting another instance.`,
      );
    }

    try {
      fs.unlinkSync(lockPath);
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  }
  throw new Error("Could not acquire the WhatsApp profile lock; try again.");
}

function _releaseClientLock() {
  if (!_clientLockToken) return;
  const token = _clientLockToken;
  const lockPath = _clientLockPath;
  try {
    const existing = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    if (existing?.token === token) fs.unlinkSync(lockPath);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  if (_lockExitHandler) process.removeListener("exit", _lockExitHandler);
  _clientLockToken = null;
  _clientLockPath = null;
  _lockExitHandler = null;
}

function _releaseClientLockAtExit() {
  try {
    _releaseClientLock();
  } catch (err) {
    process.stderr.write(`Could not release WhatsApp profile lock: ${err.message}\n`);
  }
}

function _listenSocket(sock, event, listener) {
  sock.ev.on(event, listener);
  let listeners = _socketListeners.get(sock);
  if (!listeners) {
    listeners = [];
    _socketListeners.set(sock, listeners);
  }
  listeners.push([event, listener]);
}

function _removeSocketListeners(sock) {
  if (!sock) return;
  for (const [event, listener] of _socketListeners.get(sock) || []) {
    if (typeof sock.ev.off === "function") sock.ev.off(event, listener);
    else sock.ev.removeListener(event, listener);
  }
  _socketListeners.delete(sock);
  if (_storeDisposer && _sock === sock) {
    _storeDisposer();
    _storeDisposer = null;
  }
}

export function waitForSync({ timeoutMs = 15_000 } = {}) {
  if (_syncReady) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (synced) => {
      clearTimeout(timer);
      _syncWaiters.delete(finish);
      resolve(synced);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    _syncWaiters.add(finish);
  });
}

function _resolveSyncWaiters(synced) {
  _syncReady = synced;
  for (const resolve of _syncWaiters) resolve(synced);
}

function _normalizeUserJid(jid) {
  if (!jid) return jid;
  const j = String(jid).trim();
  return j.replace(/@c\.us$/i, "@s.whatsapp.net");
}

function _digitsFromJid(jid) {
  const d = jidDecode(jid);
  return d?.user || "";
}

function _contactToWweb(c) {
  const jid = _normalizeUserJid(c.id || c.jid || "");
  const num = _digitsFromJid(jid);
  return {
    id: { _serialized: jid },
    pushname: c.notify || c.verifiedName || null,
    name: c.name || null,
    shortName: c.name || null,
    verifiedName: c.verifiedName || null,
    number: num,
    isBusiness: false,
    isGroup: false,
    about: c.status || null,
  };
}

function _buildLastWwebMessage(store, chatJid) {
  const last = store.getLastMessageForChat(chatJid);
  if (!last) return null;
  return baileysToWwebMessage(last);
}

function _storedMessageToWweb(message) {
  const ackLabels = ["pending", "sent", "delivered", "read", "played"];
  return {
    id: { _serialized: message.id },
    body: message.body || "",
    fromMe: Boolean(message.fromMe),
    timestamp: Math.floor((Number(message.timestamp) || 0) / 1000),
    type: message.type || "chat",
    hasMedia: Boolean(message.hasMedia),
    ack: Math.max(0, ackLabels.indexOf(message.ackStatus)),
    _data: { caption: message.mediaInfo?.caption || null },
  };
}

function _decodeStoredMessage(raw, store) {
  try {
    const message = proto.WebMessageInfo.decode(raw);
    if (message?.key) store.indexMessage(message, { persist: false });
    return message?.key ? message : null;
  } catch (err) {
    logger.debug(`Cached message decode failed: ${err.message}`);
    return null;
  }
}

async function _loadStoredRows(store, chatId, beforeId, limit) {
  if (!_messageStore) return [];
  const rows = beforeId
    ? await _messageStore.getMessagesBefore(chatId, beforeId, limit)
    : await _messageStore.getMessages(chatId, limit);
  const loaded = [];
  for (const row of rows) {
    const raw = await _messageStore.getRawMessage(row.id);
    const message = raw ? _decodeStoredMessage(raw, store) : null;
    loaded.push({ row, message });
  }
  return loaded;
}

async function _lookupMessage(store, serialized) {
  const inMemory = store.getMessageBySerializedId(serialized);
  if (inMemory) return inMemory;
  if (!_messageStore) return null;
  const raw = await _messageStore.getRawMessage(serialized);
  return raw ? _decodeStoredMessage(raw, store) : null;
}

function _buildWwebChat(store, chat) {
  const jid = store.normalizeJid(chat.id);
  const isGroup = isJidGroup(jid);
  let name = chat.name || chat.subject || "";
  if (!name && !isGroup) {
    const contactJid = store.getPhoneJidForLid(jid) || jid;
    const c = store.contacts.get(jid) || store.contacts.get(contactJid);
    if (c) name = c.notify || c.name || _digitsFromJid(contactJid);
    else name = _digitsFromJid(contactJid) || jid.split("@")[0];
  }
  if (!name) name = jid.split("@")[0];
  return {
    id: { _serialized: jid },
    name,
    isGroup,
    unreadCount: chat.unreadCount ?? 0,
    isMuted: !!chat.isMuted,
    lastMessage: _buildLastWwebMessage(store, jid),
  };
}

function _mapSendPayload(content) {
  if (typeof content === "string") {
    return { text: content };
  }
  if (content && typeof content === "object" && content.mimetype != null) {
    const buf = Buffer.from(content.data, "base64");
    const mime = content.mimetype || "application/octet-stream";
    if (mime.startsWith("image/")) {
      return { image: buf, caption: content.caption };
    }
    if (mime.startsWith("video/")) {
      return { video: buf, caption: content.caption };
    }
    if (mime.startsWith("audio/")) {
      return { audio: buf, ptt: mime.includes("ogg") || mime.includes("opus") };
    }
    return {
      document: buf,
      mimetype: mime,
      fileName: content.filename || "file",
      caption: content.caption,
    };
  }
  return { text: String(content ?? "") };
}

async function _downloadMediaForWm(wm, innerWa, sock) {
  const silentLog = {
    level: "silent",
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    child: () => silentLog,
  };
  const buffer = await downloadMediaMessage(
    innerWa,
    "buffer",
    {},
    {
      logger: silentLog,
      reuploadRequest: async (msg) => {
        if (typeof sock.updateMediaMessage === "function") {
          return sock.updateMediaMessage(msg);
        }
        return msg;
      },
    },
  );
  const { extractMessageContent, getContentType } = await import(
    "@whiskeysockets/baileys"
  );
  const n = extractMessageContent(innerWa.message);
  const ct = getContentType(n);
  const media = ct ? n?.[ct] : null;
  const mimetype =
    media?.mimetype ||
    (wm.type === "image" ? "image/jpeg" : "application/octet-stream");
  return {
    data: Buffer.from(buffer).toString("base64"),
    mimetype,
  };
}

function _buildFacade(sock, store) {
  const facade = {
    async getChats({ limit, unread = false } = {}) {
      let list = [...store.chats.values()].filter((c) => c?.id);
      if (unread) list = list.filter((chat) => chat.unreadCount > 0);
      list.sort(
        (a, b) =>
          Number(b.conversationTimestamp || 0) -
          Number(a.conversationTimestamp || 0),
      );
      if (Number.isFinite(limit)) list = list.slice(0, Math.max(0, limit));
      return list.map((chat) => _buildWwebChat(store, chat));
    },

    waitForSync(options) {
      return waitForSync(options);
    },

    async getContacts() {
      return [...store.contacts.values()].map(_contactToWweb);
    },

    resolveChatAddress(jid) {
      return store.getChatIdForJid(
        store.normalizeJid(_normalizeUserJid(jid)),
      );
    },

    async getContactById(jid) {
      const j = store.normalizeJid(_normalizeUserJid(jid));
      const contactJid = store.getPhoneJidForLid(j) || j;
      const c = store.contacts.get(j) || store.contacts.get(contactJid);
      if (!c) {
        return {
          id: { _serialized: j },
          pushname: null,
          name: null,
          number: _digitsFromJid(contactJid),
          isBusiness: false,
          about: null,
        };
      }
      return _contactToWweb(c);
    },

    async getChatById(jid) {
      const j = store.normalizeJid(_normalizeUserJid(jid));
      return {
        id: { _serialized: j },
        async fetchMessages({ limit = 25, before: beforeMsg } = {}) {
          const count = Math.max(0, Math.min(Number(limit) || 25, 200));
          if (!count) return [];
          const beforeId = beforeMsg?.id?._serialized || null;
          const cachedRows = await _loadStoredRows(store, j, beforeId, count);
          const messages = beforeId
            ? store.getMessagesBefore(j, beforeId, count)
            : store.getMessagesForChat(j, count);
          const byId = new Map(
            messages.map((message) => [
              serializeMessageKey(message.key),
              { message, row: null },
            ]),
          );
          for (const cached of cachedRows) {
            if (!byId.has(cached.row.id)) {
              byId.set(cached.row.id, cached);
            }
          }
          return [...byId.values()]
            .map(({ message, row }) => {
              if (!message) return _storedMessageToWweb(row);
              const wm = baileysToWwebMessage(message);
              wm.raw = message;
              wm._baileysRef = message;
              wm.getChat = () => facade.getChatById(message.key.remoteJid);
              wm.downloadMedia = () =>
                _downloadMediaForWm(wm, message, sock);
              return wm;
            })
            .sort((a, b) => a.timestamp - b.timestamp)
            .slice(-count);
        },
        async sendSeen() {
          const recent = store.getMessagesForChat(j, 40);
          const keys = recent
            .filter((m) => !m.key.fromMe)
            .slice(-15)
            .map((m) => m.key);
          if (keys.length) await sock.readMessages(keys);
        },
      };
    },

    async getMessageById(serialized) {
      const wa = await _lookupMessage(store, serialized);
      if (!wa) return null;
      const wm = baileysToWwebMessage(wa);
      wm.raw = wa;
      wm._baileysRef = wa;
    wm.getChat = () => facade.getChatById(wa.key.remoteJid);
      wm.downloadMedia = () => _downloadMediaForWm(wm, wa, sock);
      return wm;
    },

    async sendMessage(jid, content, opts = {}) {
      const j = store.normalizeJid(_normalizeUserJid(jid));
      const sendOpts = { ...opts };
      delete sendOpts.quotedMessageId;
      if (opts.quotedMessageId) {
        const qid = opts.quotedMessageId;
        const qwa = await _lookupMessage(store, qid);
        if (qwa) sendOpts.quoted = qwa;
      }
      const payload = _mapSendPayload(content);
      const sent = await sock.sendMessage(j, payload, sendOpts);
      return {
        key: sent.key,
        id: { _serialized: serializeMessageKey(sent.key) },
        raw: sent,
      };
    },

    async deleteMessage(msgId, forEveryone = true) {
      if (!forEveryone) {
        throw new Error("Unsend for me is not supported in this build");
      }
      const wa = await _lookupMessage(store, msgId);
      const key = wa?.key || parseSerializedMessageKey(msgId);
      if (!key?.remoteJid || !key.id) {
        throw new Error("Invalid message id");
      }
      await sock.sendMessage(key.remoteJid, { delete: key });
    },

    async logout() {
      if (typeof sock.logout === "function") {
        await sock.logout();
      } else {
        sock.end(new Boom("logout", { statusCode: DisconnectReason.loggedOut }));
      }
    },

    get info() {
      return Promise.resolve({
        wid: {
          user: _digitsFromJid(sock.user?.id || ""),
          server: "s.whatsapp.net",
          _serialized: sock.user?.id || "",
        },
        pushname: sock.user?.name || "",
        platform: "baileys",
        battery: null,
        plugged: false,
      });
    },
  };

  return facade;
}

function _bindIncoming(sock, store) {
  _listenSocket(sock, "messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const m of messages) {
      try {
        if (m.key?.remoteJid === "status@broadcast") continue;
        const enriched = baileysToEnriched(m);
        const contactJid = store.getPhoneJidForLid(enriched.from) || enriched.from;
        const contact = store.contacts.get(enriched.from) || store.contacts.get(contactJid);
        enriched.senderName =
          contact?.notify ||
          contact?.name ||
          _digitsFromJid(contactJid) ||
          enriched.from;
        bus.emit(EV.MSG_INCOMING, enriched);
        bus.emit(EV.chatChannel(enriched.chatId), enriched);
      } catch (err) {
        logger.debug(`Message enrichment error: ${err.message}`);
      }
    }
  });

  _listenSocket(sock, "messages.update", (updates) => {
    for (const { key, update } of updates) {
      if (!key?.fromMe || update?.status === undefined) continue;
      bus.emit(EV.MSG_ACK, {
        id: serializeMessageKey(key),
        ack: statusToAckIndex(update.status),
      });
    }
  });
}

function _waitForClientReady(timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      bus.off(EV.CLIENT_READY, onReady);
      bus.off(EV.CLIENT_AUTH_FAILURE, onFailure);
      bus.off(EV.CLIENT_INIT_ERROR, onFailure);
      bus.off(EV.CLIENT_RECONNECT_FAIL, onFailure);
    };
    const onReady = (client) => {
      cleanup();
      resolve(client);
    };
    const onFailure = (error) => {
      cleanup();
      reject(error);
    };

    bus.on(EV.CLIENT_READY, onReady);
    bus.on(EV.CLIENT_AUTH_FAILURE, onFailure);
    bus.on(EV.CLIENT_INIT_ERROR, onFailure);
    bus.on(EV.CLIENT_RECONNECT_FAIL, onFailure);
    const timer = setTimeout(() => {
      onFailure(new Error(`Connection timeout after ${timeoutMs / 1000}s`));
    }, timeoutMs);
  });
}

async function _startSocket() {
  const generation = _lifecycleGeneration;
  _manualDisconnect = false;
  _stopHeartbeat();
  _state = "CONNECTING";
  logger.info("Connecting (Baileys)…");

  if (!_messageStore) _messageStore = await createMessageStore();

  ensureAuthDir();
  const authDir = getAuthDir();
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  if (generation !== _lifecycleGeneration || _manualDisconnect) {
    throw new Error("Connection cancelled");
  }
  _saveCreds = saveCreds;

  const baileysLogger = pino({
    level: isDebug() || isVerbose() ? "debug" : "silent",
  });

  const store = new BaileysDataStore({
    persistence: _messageStore,
    encodeRawMessage: (message) =>
      Buffer.from(proto.WebMessageInfo.encode(message).finish()),
  });
  const cachedChats = await _messageStore.getRecentChats(100);
  const cachedContacts = await _messageStore.getContacts(2000);
  store.hydrate({
    chats: cachedChats.map((chat) => ({
      id: chat.chat_id,
      name: chat.name,
      subject: chat.subject,
      unreadCount: chat.unread_count,
      conversationTimestamp: chat.conversation_timestamp,
      isMuted: chat.is_muted,
    })),
    contacts: cachedContacts,
  });
  for (const chat of cachedChats.slice(0, 50)) {
    const [cachedMessage] = await _messageStore.getMessages(chat.chat_id, 1);
    if (!cachedMessage) continue;
    const raw = await _messageStore.getRawMessage(cachedMessage.id);
    if (raw) _decodeStoredMessage(raw, store);
  }

  const sock = makeWASocket({
    auth: state,
    browser: ["WhatsApp CLI", "Desktop", "3.0"],
    connectTimeoutMs: 25_000,
    keepAliveIntervalMs: 25_000,
    qrTimeout: 45_000,
    markOnlineOnConnect: MARK_ONLINE_ON_CONNECT,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    logger: baileysLogger,
    getMessage: async (key) => {
      const m = await _lookupMessage(store, serializeMessageKey(key));
      return m?.message || undefined;
    },
  });

  _sock = sock;
  _store = store;
  _storeDisposer = store.bind(sock.ev);
  _facade = _buildFacade(sock, store);
  _bindIncoming(sock, store);

  _listenSocket(sock, "creds.update", saveCreds);

  _listenSocket(sock, "connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      _state = "QR";
      if (process.env.WA_CLI_JSON === "1") {
        logger.error(
          "QR login required; QR is not printed in --json mode. Run the same command without --json to scan.",
        );
      } else {
        logger.info("Scan QR code with WhatsApp (linked devices):");
        qrcode.generate(qr, { small: true });
      }
      bus.emit(EV.CLIENT_QR, qr);
      SessionStore.save({ qrGeneratedAt: Date.now() });
    }
    if (connection === "open") {
      _state = "READY";
      _syncReady = false;
      if (_stabilityTimer) clearTimeout(_stabilityTimer);
      _stabilityTimer = setTimeout(() => {
        if (_sock === sock && _state === "READY") _reconnectAttempts = 0;
        _stabilityTimer = null;
      }, CONNECTION_STABLE_MS);

      logger.success("WhatsApp connected");
      bus.emit(EV.CLIENT_AUTH);
      SessionStore.save({ authenticatedAt: Date.now() });
      logger.info("Syncing chats…");
      bus.emit(EV.CLIENT_READY, _facade);
      SessionStore.save({ readyAt: Date.now(), state: "READY" });
      _startHeartbeat(sock);
    }
    if (update.receivedPendingNotifications) {
      _resolveSyncWaiters(true);
      SessionStore.save({ lastSyncedAt: Date.now() });
    }
    if (connection === "close") {
      _stopHeartbeat();
      if (_stabilityTimer) {
        clearTimeout(_stabilityTimer);
        _stabilityTimer = null;
      }

      const boom = lastDisconnect?.error;
      const statusCode =
        boom instanceof Boom
          ? boom.output?.statusCode
          : boom?.output?.statusCode;
      const terminalErrors = {
        [DisconnectReason.loggedOut]:
          "WhatsApp logged out (401). Session files were preserved; run 'wa logout' to clear them, then run 'wa' and scan a new QR code.",
        [DisconnectReason.badSession]:
          "Bad session (500). Session files were preserved; run 'wa logout' to clear them, then run 'wa' and scan a new QR code.",
        [DisconnectReason.connectionReplaced]:
          "Connection replaced (440). Close other WhatsApp CLI instances or run 'wa logout' before pairing again.",
        [DisconnectReason.forbidden]:
          "WhatsApp refused this session (403 forbidden). Run 'wa logout' to clear the saved session and scan a new QR code.",
        [DisconnectReason.multideviceMismatch]:
          "WhatsApp multi-device mismatch (411). Run 'wa logout' to clear the saved session and scan a new QR code.",
      };
      const terminalMessage = terminalErrors[statusCode];
      if (_manualDisconnect) {
        _state = "DISCONNECTED";
        _resolveSyncWaiters(false);
        return;
      }
      if (terminalMessage) {
        _state = "DISCONNECTED";
        _resolveSyncWaiters(false);
        const error = new Error(terminalMessage);
        logger.error(terminalMessage);
        _removeSocketListeners(sock);
        try {
          sock.end?.(undefined);
        } catch (err) {
          logger.debug(`Could not close terminal socket: ${err.message}`);
        }
        if (_sock === sock) {
          _sock = null;
          _facade = null;
          _store = null;
          _saveCreds = null;
        }
        bus.emit(EV.CLIENT_AUTH_FAILURE, error);
        bus.emit(EV.CLIENT_DISCONNECTED, statusCode ?? "close");
        SessionStore.save({
          state: "DISCONNECTED",
          disconnectedAt: Date.now(),
          reason: String(statusCode ?? "close"),
        });
        return;
      }
      _state = "RECONNECTING";

      if (statusCode === DisconnectReason.restartRequired) {
        logger.info("WhatsApp requested a protocol restart; reconnecting.");
      } else if (statusCode === DisconnectReason.connectionLost) {
        logger.warn(
          "Connection lost (408); reconnecting. Check the network if this repeats.",
        );
      } else if (statusCode === 405) {
        logger.warn("Connection closed (405) - WhatsApp server rejected connection");
        if (_reconnectAttempts >= 3) {
          logger.info("💡 This usually resolves itself. If it persists, try:");
          logger.info("   • Check your internet connection");
          logger.info("   • Wait a few minutes and try again");
          logger.info("   • Restart your router if needed");
        }
      } else {
        logger.warn(
          `Connection closed${statusCode != null ? ` (${statusCode})` : ""}`,
        );
      }

      bus.emit(EV.CLIENT_DISCONNECTED, statusCode ?? "close");
      SessionStore.save({
        state: "DISCONNECTED",
        disconnectedAt: Date.now(),
        reason: String(statusCode ?? "close"),
      });
      _scheduleReconnect(statusCode);
    }
  });

  return _waitForClientReady();
}

let _reconnectTimer = null;

function _scheduleReconnect(statusCode) {
  if (_manualDisconnect) return;
  if (_reconnectAttempts >= MAX_RECONNECT) {
    _state = "DISCONNECTED";
    const error = new Error("Max reconnects exceeded");
    logger.error(
      "Connection failed after 10 attempts. This may be due to:",
    );
    logger.error("• Network connectivity issues");
    logger.error("• WhatsApp server maintenance");
    logger.error("• Firewall blocking connections");
    logger.error("");
    logger.error("Try again in a few minutes, or check your network connection.");
    logger.error("Run 'wa status' to check connection state.");
    bus.emit(EV.CLIENT_RECONNECT_FAIL, error);
    bus.emit(EV.CLIENT_AUTH_FAILURE, error);
    return;
  }
  if (_reconnectTimer) return;
  _reconnectAttempts++;

  const delay =
    statusCode === DisconnectReason.restartRequired
      ? 0
      : Math.min(
          60_000,
          BASE_RECONNECT_MS * 2 ** (_reconnectAttempts - 1) +
            Math.random() * 800,
        );

  logger.info(
    `Reconnecting in ${(delay / 1000).toFixed(1)}s (attempt ${_reconnectAttempts}/${MAX_RECONNECT})…`,
  );
  bus.emit(EV.CLIENT_RECONNECTING, _reconnectAttempts);
  const generation = _lifecycleGeneration;
  _reconnectTimer = setTimeout(async () => {
    _reconnectTimer = null;
    if (generation !== _lifecycleGeneration || _manualDisconnect) return;
    if (_state === "READY" && _facade) {
      return;
    }
    try {
      await _destroySocketOnly();
      if (generation !== _lifecycleGeneration || _manualDisconnect) return;
      await _startSocket();
    } catch (err) {
      if (_manualDisconnect || _state === "DISCONNECTED") return;
      logger.warn(`Reconnect attempt failed: ${err.message}`);
      _state = "RECONNECTING";
      _scheduleReconnect();
    }
  }, delay);
}

async function _destroySocketOnly() {
  _stopHeartbeat();
  if (_stabilityTimer) {
    clearTimeout(_stabilityTimer);
    _stabilityTimer = null;
  }
  const sock = _sock;
  _removeSocketListeners(sock);
  try {
    if (sock?.ws?.close) sock.ws.close();
  } catch (err) {
    logger.debug(`Could not close the WebSocket: ${err.message}`);
  }
  try {
    if (sock?.end) sock.end(undefined);
  } catch (err) {
    logger.debug(`Could not end the socket: ${err.message}`);
  }
  if (_sock === sock) {
    _sock = null;
    _facade = null;
    _store = null;
    _saveCreds = null;
  }
  _resolveSyncWaiters(false);
}

async function _closeMessageStore() {
  const messageStore = _messageStore;
  _messageStore = null;
  if (messageStore) await messageStore.close();
}

export async function getOrCreateClient(opts = {}) {
  _heartbeatEnabled = opts.heartbeat !== false;
  if (_facade && _state === "READY") return _facade;
  if (_connectPromise) return _connectPromise;
  if (
    _state === "CONNECTING" ||
    _state === "QR" ||
    _state === "RECONNECTING"
  ) {
    return _waitForClientReady();
  }
  _connectPromise = (async () => {
    _acquireClientLock();
    try {
      return await _startSocket();
    } catch (err) {
      _state = "DISCONNECTED";
      if (_sock) await _destroySocketOnly();
      try {
        await _closeMessageStore();
      } catch (storageError) {
        logger.error(`Could not flush local message storage: ${storageError.message}`);
      }
      _releaseClientLock();
      throw err;
    }
  })().finally(() => {
    _connectPromise = null;
  });
  return _connectPromise;
}

export function setBotDryRun(enabled) {
  _botDryRun = !!enabled;
}

export function isBotDryRun() {
  return _botDryRun;
}

function _formatDryRunPreview(content) {
  if (content == null) return "";
  if (typeof content === "string") {
    const s = content.replace(/\s+/g, " ").trim();
    return s.length > 200 ? `${s.slice(0, 197)}...` : s;
  }
  if (typeof content === "object") {
    if (content.mimetype)
      return `[Media: ${content.mimetype}]`;
    if (content.body != null)
      return String(content.body).slice(0, 200);
  }
  const s = String(content);
  return s.length > 200 ? `${s.slice(0, 197)}...` : s;
}

export function createDryRunClientProxy(client) {
  return new Proxy(client, {
    get(target, prop) {
      if (prop === "sendMessage") {
        return async (chatId, content, _sendOpts) => {
          const preview = _formatDryRunPreview(content);
          logger.info(`[DRY RUN] Would send to ${chatId}: "${preview}"`);
          return undefined;
        };
      }
      const orig = target[prop];
      return typeof orig === "function" ? orig.bind(target) : orig;
    },
  });
}

export async function safeSend(chatId, content, opts = {}) {
  if (_botDryRun) {
    const preview = _formatDryRunPreview(content);
    logger.info(`[DRY RUN] Would send to ${chatId}: "${preview}"`);
    return undefined;
  }
  if (!canSend(chatId)) {
    throw new Error("Rate limit: too many messages. Please wait.");
  }
  const client = await getOrCreateClient();
  if (!opts.noDelay) await _sleep(100 + Math.random() * 300);
  return client.sendMessage(chatId, content, opts);
}

function _contactNameMatches(contacts, cleanedLower, cleanedRaw) {
  return contacts
    .filter(
      (c) =>
        (c.pushname || c.name || "")
          .toLowerCase()
          .includes(cleanedLower) || c.number === cleanedRaw,
    )
    .map((c) => ({
      jid: c.id._serialized,
      line: `${c.pushname || c.name || c.number} (${c.number})`,
    }));
}

function _groupNameMatches(chats, cleanedLower) {
  return chats
    .filter((ch) => ch.isGroup)
    .filter((ch) => (ch.name || "").toLowerCase().includes(cleanedLower))
    .map((ch) => ({
      jid: ch.id._serialized,
      line: `${ch.name || "Group"} (group)`,
    }));
}

async function _resolveNameAndGroupMatches(client, cleaned) {
  const cleanedLower = cleaned.toLowerCase();
  const collectMatches = async () => {
    const [contacts, chats] = await Promise.all([
      client.getContacts(),
      client.getChats(),
    ]);
    const contactMatches = _contactNameMatches(
      contacts,
      cleanedLower,
      cleaned,
    ).map((match) => ({
      ...match,
      jid: client.resolveChatAddress?.(match.jid) || match.jid,
    }));
    const matches = [
      ...contactMatches,
      ...chats
        .filter((chat) => (chat.name || "").toLowerCase().includes(cleanedLower))
        .map((chat) => ({
          jid: chat.id._serialized,
          line: `${chat.name || "Chat"}${chat.isGroup ? " (group)" : ""}`,
        })),
    ];
    return [...new Map(matches.map((match) => [match.jid, match])).values()];
  };
  let matches = await collectMatches();
  if (!matches.length && client.waitForSync) {
    await client.waitForSync({ timeoutMs: 8_000 });
  }
  if (!matches.length) matches = await collectMatches();
  return matches;
}

export async function resolveContact(client, query) {
  const cleaned = query.replace(/^@/, "").trim();
  if (cleaned.includes("@")) return _normalizeUserJid(cleaned);

  const digits = cleaned.replace(/\D/g, "");
  if (digits.length >= 7) return `${digits}@s.whatsapp.net`;

  const matches = await _resolveNameAndGroupMatches(client, cleaned);

  if (matches.length === 0) {
    throw new Error(
      `No match for "${query}". Try a phone number, contact name, or group name.`,
    );
  }

  if (matches.length === 1) {
    return matches[0].jid;
  }

  const matchList = matches
    .slice(0, 5)
    .map((m, i) => `${i + 1}. ${m.line}`)
    .join("\n");

  throw new Error(
    `Multiple matches for "${query}":\n${matchList}\n\nPlease be more specific or use a phone number.`,
  );
}

export async function resolveContactInteractive(client, query, promptFn) {
  const cleaned = query.replace(/^@/, "").trim();
  if (cleaned.includes("@")) return _normalizeUserJid(cleaned);

  const digits = cleaned.replace(/\D/g, "");
  if (digits.length >= 7) return `${digits}@s.whatsapp.net`;

  const matches = await _resolveNameAndGroupMatches(client, cleaned);

  if (matches.length === 0) {
    throw new Error(
      `No match for "${query}". Try a phone number, contact name, or group name.`,
    );
  }

  if (matches.length === 1) {
    return matches[0].jid;
  }

  if (!promptFn) {
    const matchList = matches
      .slice(0, 5)
      .map((m, i) => `${i + 1}. ${m.line}`)
      .join("\n");

    throw new Error(
      `Multiple matches for "${query}":\n${matchList}\n\nPlease be more specific or use a phone number.`,
    );
  }

  const options = matches.slice(0, 10).map((m, i) => ({
    index: i + 1,
    jid: m.jid,
    display: `${i + 1}. ${m.line}`,
  }));

  const choice = await promptFn(options, query);
  if (choice >= 1 && choice <= options.length) {
    return options[choice - 1].jid;
  }

  throw new Error("Invalid selection");
}

export async function destroyClient() {
  const connecting = Boolean(_connectPromise) && _state !== "READY";
  _manualDisconnect = true;
  _lifecycleGeneration++;
  if (connecting) {
    bus.emit(EV.CLIENT_INIT_ERROR, new Error("Connection cancelled"));
  }
  if (_reconnectTimer) {
    clearTimeout(_reconnectTimer);
    _reconnectTimer = null;
  }
  if (_stabilityTimer) {
    clearTimeout(_stabilityTimer);
    _stabilityTimer = null;
  }
  _stopHeartbeat();
  _resolveSyncWaiters(false);

  const sock = _sock;
  _removeSocketListeners(sock);
  try {
    if (sock?.ws?.close) sock.ws.close();
  } catch (err) {
    logger.debug(`Could not close the WebSocket: ${err.message}`);
  }
  try {
    if (sock?.end) sock.end(undefined);
  } catch (err) {
    logger.debug(`Could not end the socket: ${err.message}`);
  }
  _sock = null;
  _facade = null;
  _store = null;
  _saveCreds = null;
  _state = "DISCONNECTED";
  _reconnectAttempts = 0;
  let storageError = null;
  try {
    await _closeMessageStore();
  } catch (err) {
    storageError = err;
    logger.error(`Could not flush local message storage: ${err.message}`);
  }
  try {
    await SessionStore.flush();
  } catch (err) {
    storageError ||= err;
    logger.error(`Could not flush session metadata: ${err.message}`);
  }
  _releaseClientLock();
  if (storageError) throw storageError;
}

function _sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
