/**
 * src/core/client.js  v2
 * Core WhatsApp client — singleton, auto-reconnect, event bus, media enrichment,
 * rate limiting, message queuing, cross-platform Puppeteer config.
 */

import pkg from "whatsapp-web.js";
const { Client, LocalAuth, MessageMedia, MessageTypes } = pkg;
import qrcode from "qrcode-terminal";
import path from "path";
import os from "os";
import fs from "fs";
import { fileURLToPath } from "url";
import { logger } from "./logger.js";
import { bus, EV } from "./events.js";
import { canSend } from "./ratelimit.js";
import { SessionStore } from "../storage/session.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SESSION_DIR = path.join(__dirname, "../../.wwebjs_auth");

// ─── Cross-platform Puppeteer config ──────────────────────────────────────────
function _buildPuppeteerConfig() {
  const platform = process.platform;
  const arch = process.arch;
  const isWSL = os.release().toLowerCase().includes("microsoft");

  const args = [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--disable-accelerated-2d-canvas",
    "--disable-gpu",
    "--no-first-run",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-default-apps",
    "--disable-sync",
    "--disable-translate",
    "--hide-scrollbars",
    "--metrics-recording-only",
    "--mute-audio",
    "--safebrowsing-disable-auto-update",
    "--ignore-certificate-errors",
    "--ignore-ssl-errors",
    "--ignore-certificate-errors-spki-list",
  ];

  if (platform === "linux" || isWSL) {
    args.push("--no-zygote", "--single-process");
  }
  if (platform === "win32") {
    args.push("--disable-features=VizDisplayCompositor,TranslateUI");
  }

  let executablePath;
  if (platform === "linux" && (arch === "arm64" || arch === "arm")) {
    const candidates = [
      "/usr/bin/chromium-browser",
      "/usr/bin/chromium",
      "/usr/bin/google-chrome",
      "/snap/bin/chromium",
    ];
    executablePath = candidates.find((p) => fs.existsSync(p));
    if (executablePath)
      logger.info(`ARM: using system Chromium: ${executablePath}`);
    else logger.warn("ARM Linux: install chromium-browser for best results");
  }

  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  }

  const cfg = { headless: true, args };
  if (executablePath) cfg.executablePath = executablePath;
  return cfg;
}

// ─── Singleton state ────────────────────────────────────────────────────────────
let _client = null;
let _state = "DISCONNECTED";
let _reconnectAttempts = 0;
const MAX_RECONNECT = 8;
const RECONNECT_DELAY = 4000;

export function getState() {
  return _state;
}
export function getClient() {
  return _client;
}

// ─── Factory / Singleton ────────────────────────────────────────────────────────
export async function getOrCreateClient() {
  if (_client && _state === "READY") return _client;
  if (_state === "CONNECTING" || _state === "QR") {
    return new Promise((resolve, reject) => {
      bus.once(EV.CLIENT_READY, () => resolve(_client));
      bus.once(EV.CLIENT_AUTH_FAILURE, reject);
      setTimeout(
        () => reject(new Error("Connection timeout after 120s")),
        120_000,
      );
    });
  }
  return _createClient();
}

function _createClient() {
  _state = "CONNECTING";
  logger.info("Initializing WhatsApp client…");

  _client = new Client({
    authStrategy: new LocalAuth({ dataPath: SESSION_DIR }),
    puppeteer: _buildPuppeteerConfig(),
    protocolTimeout: 180000, // 3 minutes for protocol operations
    webVersionCache: {
      type: "remote",
      remotePath:
        "https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/2.2412.54.html",
    },
  });

  _client.on("qr", (qr) => {
    _state = "QR";
    logger.info("Scan QR code with WhatsApp to log in:");
    qrcode.generate(qr, { small: true });
    bus.emit(EV.CLIENT_QR, qr);
    SessionStore.save({ qrGeneratedAt: Date.now() });
  });

  _client.on("authenticated", () => {
    logger.info("Authentication successful");
    bus.emit(EV.CLIENT_AUTH);
    SessionStore.save({ authenticatedAt: Date.now() });
  });

  _client.on("ready", () => {
    _state = "READY";
    _reconnectAttempts = 0;
    logger.success("WhatsApp client ready");
    bus.emit(EV.CLIENT_READY, _client);
    SessionStore.save({ readyAt: Date.now(), state: "READY" });
  });

  _client.on("auth_failure", (msg) => {
    _state = "DISCONNECTED";
    logger.error(`Auth failure: ${msg}`);
    bus.emit(EV.CLIENT_AUTH_FAILURE, new Error(msg));
  });

  _client.on("disconnected", async (reason) => {
    _state = "RECONNECTING";
    logger.warn(`Disconnected: ${reason}`);
    bus.emit(EV.CLIENT_DISCONNECTED, reason);
    SessionStore.save({
      state: "DISCONNECTED",
      disconnectedAt: Date.now(),
      reason,
    });
    await _scheduleReconnect();
  });

  // Incoming messages — enrich and broadcast
  _client.on("message", async (msg) => {
    try {
      const enriched = await _enrichMessage(msg);
      bus.emit(EV.MSG_INCOMING, enriched);
      bus.emit(EV.chatChannel(enriched.chatId), enriched);
    } catch (err) {
      logger.debug(`Message enrichment error: ${err.message}`);
    }
  });

  // Message ACK (sent=1 / delivered=2 / read=3 / played=4)
  _client.on("message_ack", (msg, ack) => {
    bus.emit(EV.MSG_ACK, { id: msg.id._serialized, ack });
  });

  _client.initialize().catch((err) => {
    _state = "DISCONNECTED";
    logger.error(`Init failed: ${err.message}`);
    bus.emit(EV.CLIENT_INIT_ERROR, err);
  });

  return new Promise((resolve, reject) => {
    bus.once(EV.CLIENT_READY, () => resolve(_client));
    bus.once(EV.CLIENT_AUTH_FAILURE, reject);
    bus.once(EV.CLIENT_INIT_ERROR, reject);
    setTimeout(() => reject(new Error("Connection timeout")), 120_000);
  });
}

async function _scheduleReconnect() {
  if (_reconnectAttempts >= MAX_RECONNECT) {
    _state = "DISCONNECTED";
    logger.error(
      "Max reconnect attempts exceeded. Run `wa status` to re-authenticate.",
    );
    bus.emit(EV.CLIENT_RECONNECT_FAIL, new Error("Max reconnects exceeded"));
    return;
  }
  _reconnectAttempts++;
  const delay = RECONNECT_DELAY * _reconnectAttempts;
  logger.info(
    `Reconnecting in ${delay / 1000}s (attempt ${_reconnectAttempts}/${MAX_RECONNECT})…`,
  );
  bus.emit(EV.CLIENT_RECONNECTING, _reconnectAttempts);
  await _sleep(delay);
  try {
    await _client.initialize();
  } catch (err) {
    logger.error(
      `Reconnect attempt ${_reconnectAttempts} failed: ${err.message}`,
    );
    await _scheduleReconnect();
  }
}

// ─── Message enrichment — media metadata, sender info ──────────────────────────
const ACK_LABELS = {
  0: "error",
  1: "pending",
  2: "sent",
  3: "delivered",
  4: "read",
  5: "played",
};

async function _enrichMessage(msg) {
  let senderName = msg.from;
  try {
    const contact = await msg.getContact();
    senderName = contact.pushname || contact.name || contact.number || msg.from;
  } catch (_) {}

  // Media info without downloading
  let mediaInfo = null;
  if (msg.hasMedia) {
    mediaInfo = {
      mimetype: msg.type,
      filename: msg._data?.filename || null,
      filesize: msg._data?.size || null,
      caption: msg._data?.caption || null,
    };
  }

  return {
    id: msg.id._serialized,
    from: msg.from,
    to: msg.to,
    chatId: msg.fromMe ? msg.to : msg.from,
    body: msg.body,
    timestamp: msg.timestamp * 1000,
    fromMe: msg.fromMe,
    senderName,
    type: msg.type,
    isGroup: msg.from?.includes("@g.us") ?? false,
    hasMedia: msg.hasMedia || false,
    mediaInfo,
    ackStatus: ACK_LABELS[msg.ack] || "pending",
    quotedMsg: msg._data?.quotedMsg
      ? { body: msg._data.quotedMsg.body, type: msg._data.quotedMsg.type }
      : null,
    raw: msg,
  };
}

// ─── Send message with rate limiting and retry ─────────────────────────────────
export async function safeSend(chatId, content, opts = {}) {
  if (!canSend(chatId)) {
    throw new Error("Rate limit: too many messages. Please wait.");
  }
  const client = await getOrCreateClient();
  // Small human-like delay (100-400ms) to reduce ban risk
  if (!opts.noDelay) await _sleep(100 + Math.random() * 300);
  return client.sendMessage(chatId, content, opts);
}

// ─── Contact resolution ─────────────────────────────────────────────────────────
export async function resolveContact(client, query) {
  const cleaned = query.replace(/^@/, "").trim();
  if (cleaned.includes("@")) return cleaned;

  const digits = cleaned.replace(/\D/g, "");
  if (digits.length >= 7) return `${digits}@c.us`;

  // Name search
  const contacts = await client.getContacts();
  const match = contacts.find(
    (c) =>
      (c.pushname || c.name || "")
        .toLowerCase()
        .includes(cleaned.toLowerCase()) || c.number === cleaned,
  );
  if (match) return match.id._serialized;
  throw new Error(
    `Contact not found: "${query}". Try a phone number or exact name.`,
  );
}

export async function destroyClient() {
  if (_client) {
    try {
      await _client.destroy();
    } catch (_) {}
    _client = null;
    _state = "DISCONNECTED";
  }
}

function _sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
