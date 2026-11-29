/**
 * src/core/client.js — @whiskeysockets/baileys backend, wweb-compatible surface for CLI.
 */

import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  isJidGroup,
  jidDecode,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import qrcode from "qrcode-terminal";
import pino from "pino";
import { logger } from "./logger.js";
import { bus, EV } from "./events.js";
import { canSend } from "./ratelimit.js";
import { SessionStore } from "../storage/session.js";
import { ensureAuthDir, getAuthDir } from "./paths.js";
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
let _saveCreds = null;
let _facade = null;
let _state = "DISCONNECTED";
let _reconnectAttempts = 0;
let _manualDisconnect = false;
let _connectPromise = null;
const MAX_RECONNECT = 10;
const BASE_RECONNECT_MS = 2500;
const HEARTBEAT_INTERVAL_MS = 60_000;

let _heartbeatTimer = null;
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
  _heartbeatTimer = setInterval(() => {
    if (!_sock || _sock !== sock) {
      _stopHeartbeat();
      return;
    }
    if (!_wsOpen(_sock)) {
      logger.warn("Heartbeat failed: WebSocket not open");
      _stopHeartbeat();
      _state = "DISCONNECTED";
      bus.emit(EV.CLIENT_DISCONNECTED, "heartbeat_failed");
    } else {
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

function _buildWwebChat(store, chat) {
  const jid = store.normalizeJid(chat.id);
  const isGroup = isJidGroup(jid);
  let name = chat.name || chat.subject || "";
  if (!name && !isGroup) {
    const c = store.contacts.get(jid);
    if (c) name = c.notify || c.name || _digitsFromJid(jid);
    else name = _digitsFromJid(jid) || jid.split("@")[0];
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

    async getContacts() {
      return [...store.contacts.values()].map(_contactToWweb);
    },

    async getContactById(jid) {
      const j = store.normalizeJid(_normalizeUserJid(jid));
      const c = store.contacts.get(j);
      if (!c) {
        return {
          id: { _serialized: j },
          pushname: null,
          name: null,
          number: _digitsFromJid(j),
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
          if (beforeMsg?.id?._serialized) {
            const older = store.getMessagesBefore(
              j,
              beforeMsg.id._serialized,
              Math.min(limit, 200),
            );
            return older.map((m) => {
              const wm = baileysToWwebMessage(m);
              wm.raw = m;
              wm._baileysRef = m;
              wm.downloadMedia = () => _downloadMediaForWm(wm, m, sock);
              return wm;
            });
          }
          const msgs = store.getMessagesForChat(j, Math.min(limit, 200));
          return msgs.map((m) => {
            const wm = baileysToWwebMessage(m);
            wm.raw = m;
            wm._baileysRef = m;
            wm.downloadMedia = () => _downloadMediaForWm(wm, m, sock);
            return wm;
          });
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
      const wa = store.getMessageBySerializedId(serialized);
      if (!wa) return null;
      const wm = baileysToWwebMessage(wa);
      wm.raw = wa;
      wm._baileysRef = wa;
      wm.downloadMedia = () => _downloadMediaForWm(wm, wa, sock);
      return wm;
    },

    async sendMessage(jid, content, opts = {}) {
      const j = store.normalizeJid(_normalizeUserJid(jid));
      const sendOpts = { ...opts };
      delete sendOpts.quotedMessageId;
      if (opts.quotedMessageId) {
        const qid = opts.quotedMessageId;
        const qwa = store.getMessageBySerializedId(qid);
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
      const wa = store.getMessageBySerializedId(msgId);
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

function _bindIncoming(sock) {
  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    for (const m of messages) {
      try {
        if (type === "append" && m.key?.fromMe) continue;
        const enriched = baileysToEnriched(m);
        bus.emit(EV.MSG_INCOMING, enriched);
        bus.emit(EV.chatChannel(enriched.chatId), enriched);
      } catch (err) {
        logger.debug(`Message enrichment error: ${err.message}`);
      }
    }
  });

  sock.ev.on("messages.update", (updates) => {
    for (const { key, update } of updates) {
      if (!key?.fromMe || update?.status === undefined) continue;
      bus.emit(EV.MSG_ACK, {
        id: serializeMessageKey(key),
        ack: statusToAckIndex(update.status),
      });
    }
  });
}

async function _startSocket() {
  _manualDisconnect = false;
  _stopHeartbeat();
  _state = "CONNECTING";
  logger.info("Connecting (Baileys)…");

  ensureAuthDir();
  const authDir = getAuthDir();
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  _saveCreds = saveCreds;

  const baileysLogger = pino({
    level:
      process.env.WA_DEBUG || process.env.WA_VERBOSE ? "debug" : "silent",
  });

  const store = new BaileysDataStore();

  const sock = makeWASocket({
    auth: state,
    browser: Browsers.macOS("Chrome"),
    connectTimeoutMs: 25_000,
    keepAliveIntervalMs: 25_000,
    qrTimeout: 45_000,
    markOnlineOnConnect: true,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    logger: baileysLogger,
    getMessage: async (key) => {
      const m = store.getMessageBySerializedId(serializeMessageKey(key));
      return m?.message || undefined;
    },
  });

  _sock = sock;
  _store = store;
  store.bind(sock.ev);
  _facade = _buildFacade(sock, store);
  _bindIncoming(sock);

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", (update) => {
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
      _reconnectAttempts = 0;
      logger.success("WhatsApp connected");
      bus.emit(EV.CLIENT_AUTH);
      SessionStore.save({ authenticatedAt: Date.now() });
      bus.emit(EV.CLIENT_READY, _facade);
      SessionStore.save({ readyAt: Date.now(), state: "READY" });
      _startHeartbeat(sock);
    }
    if (connection === "close") {
      _stopHeartbeat();
      const boom = lastDisconnect?.error;
      const statusCode =
        boom instanceof Boom
          ? boom.output?.statusCode
          : boom?.output?.statusCode;
      const shouldReconnect =
        !_manualDisconnect &&
        statusCode !== DisconnectReason.loggedOut &&
        statusCode !== DisconnectReason.badSession;
      _state = shouldReconnect ? "RECONNECTING" : "DISCONNECTED";
      if (statusCode === 405) {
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
      if (shouldReconnect) {
        _scheduleReconnect();
      }
    }
  });

  return new Promise((resolve, reject) => {
    const to = setTimeout(
      () => reject(new Error("Connection timeout after 120s")),
      120_000,
    );
    const ok = () => {
      clearTimeout(to);
      resolve(_facade);
    };
    const fail = (err) => {
      clearTimeout(to);
      reject(err);
    };
    bus.once(EV.CLIENT_READY, ok);
    bus.once(EV.CLIENT_AUTH_FAILURE, fail);
    bus.once(EV.CLIENT_INIT_ERROR, fail);
  });
}

let _reconnectTimer = null;

function _scheduleReconnect() {
  if (_manualDisconnect) return;
  if (_reconnectAttempts >= MAX_RECONNECT) {
    _state = "DISCONNECTED";
    logger.error(
      "Connection failed after 10 attempts. This may be due to:",
    );
    logger.error("• Network connectivity issues");
    logger.error("• WhatsApp server maintenance");
    logger.error("• Firewall blocking connections");
    logger.error("");
    logger.error("Try again in a few minutes, or check your network connection.");
    logger.error("Run 'wa status' to check connection state.");
    bus.emit(EV.CLIENT_RECONNECT_FAIL, new Error("Max reconnects exceeded"));
    return;
  }
  if (_reconnectTimer) return;
  _reconnectAttempts++;
  const delay = Math.min(
    60_000,
    BASE_RECONNECT_MS * _reconnectAttempts + Math.random() * 800,
  );
  logger.info(
    `Reconnecting in ${(delay / 1000).toFixed(1)}s (attempt ${_reconnectAttempts}/${MAX_RECONNECT})…`,
  );
  bus.emit(EV.CLIENT_RECONNECTING, _reconnectAttempts);
  _reconnectTimer = setTimeout(async () => {
    _reconnectTimer = null;
    try {
      await _destroySocketOnly();
    } catch (_) {}
    _connectPromise = _startSocket().finally(() => {
      _connectPromise = null;
    });
    try {
      await _connectPromise;
    } catch (err) {
      logger.error(`Reconnect failed: ${err.message}`);
      _scheduleReconnect();
    }
  }, delay);
}

async function _destroySocketOnly() {
  _stopHeartbeat();
  try {
    _sock?.ev?.removeAllListeners("connection.update");
    _sock?.ev?.removeAllListeners("creds.update");
  } catch (_) {}
  try {
    if (_sock?.end) _sock.end(undefined);
  } catch (_) {}
  _sock = null;
  _facade = null;
  _store = null;
  _saveCreds = null;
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
    return new Promise((resolve, reject) => {
      const t = setTimeout(
        () => reject(new Error("Connection timeout after 120s")),
        120_000,
      );
      const done = () => clearTimeout(t);
      bus.once(EV.CLIENT_READY, () => {
        done();
        resolve(_facade);
      });
      bus.once(EV.CLIENT_AUTH_FAILURE, (e) => {
        done();
        reject(e);
      });
      bus.once(EV.CLIENT_INIT_ERROR, (e) => {
        done();
        reject(e);
      });
    });
  }
  _connectPromise = _startSocket().finally(() => {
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
  const [contacts, chats] = await Promise.all([
    client.getContacts(),
    client.getChats(),
  ]);
  return [
    ..._contactNameMatches(contacts, cleanedLower, cleaned),
    ..._groupNameMatches(chats, cleanedLower),
  ];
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
  _manualDisconnect = true;
  if (_reconnectTimer) {
    clearTimeout(_reconnectTimer);
    _reconnectTimer = null;
  }
  _stopHeartbeat();
  try {
    if (_sock?.end) _sock.end(undefined);
  } catch (_) {}
  _sock = null;
  _facade = null;
  _store = null;
  _saveCreds = null;
  _state = "DISCONNECTED";
  _reconnectAttempts = 0;

  bus.removeAllListeners(EV.CLIENT_READY);
  bus.removeAllListeners(EV.CLIENT_AUTH_FAILURE);
  bus.removeAllListeners(EV.CLIENT_RECONNECT_FAIL);
  bus.removeAllListeners(EV.CLIENT_RECONNECTING);
  bus.removeAllListeners(EV.CLIENT_QR);
  bus.removeAllListeners(EV.CLIENT_AUTH);
}

function _sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
