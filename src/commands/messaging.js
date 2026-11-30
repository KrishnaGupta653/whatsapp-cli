/**
 * src/commands/messaging.js  v2
 * list, send, read, sendMedia — with media rendering and input sanitization
 */

import chalk from "chalk";
import path from "path";
import fs from "fs";
import dayjs from "dayjs";
import {
  getClient,
  getOrCreateClient,
  getState,
  resolveContact,
  safeSend,
} from "../core/client.js";
import { logger } from "../core/logger.js";
import { createMessageStore } from "../storage/messages.js";
import { getLastSyncLabel } from "../storage/session.js";
import { renderMediaCard as _renderMediaCard, getTypeMeta } from "../media/renderer.js";
import { pad, termWidth, confirmYesNo } from "../core/terminal.js";
import { lookup } from "mime-types";

/** Build Baileys-compatible media payload (base64 + mimetype) from a local file. */
async function createMediaFromFile(filePath) {
  try {
    await fs.promises.access(filePath, fs.constants.R_OK);
    const stats = await fs.promises.stat(filePath);
    if (stats.size > 100 * 1024 * 1024) {
      throw new Error(
        `File too large: ${(stats.size / 1024 / 1024).toFixed(1)}MB (max 100MB)`,
      );
    }
    const buf = await fs.promises.readFile(filePath);
    const mime =
      lookup(path.extname(filePath)) || "application/octet-stream";
    return {
      mimetype: mime,
      data: buf.toString("base64"),
      filename: path.basename(filePath),
    };
  } catch (err) {
    if (err.code === "ENOENT") {
      throw new Error(`File not found: ${filePath}`);
    } else if (err.code === "EACCES") {
      throw new Error(`Permission denied: ${filePath}`);
    }
    throw err;
  }
}

// ─── Input sanitizer ───────────────────────────────────────────────────────────
function sanitize(input) {
  if (typeof input !== "string") return "";
  return input.slice(0, 4096).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
}

// ─── ACK status symbols ────────────────────────────────────────────────────────
const ACK_SYM = {
  pending: chalk.gray("⏳"),
  sent: chalk.gray("✓"),
  delivered: chalk.white("✓✓"),
  read: chalk.blue("✓✓"),
  played: chalk.blue("▶✓"),
  error: chalk.red("✗"),
};

// ─── Format a single message line ─────────────────────────────────────────────
function fmtLine(msg, contactName) {
  const time = chalk.gray(dayjs(msg.timestamp).format("MMM D HH:mm"));
  const ack = msg.fromMe ? (ACK_SYM[msg.ackStatus] || "") + " " : "";
  const who = msg.fromMe
    ? chalk.cyan("[You]".padEnd(14))
    : chalk.yellow(`[${contactName}]`.slice(0, 14).padEnd(14));

  if (
    msg.hasMedia ||
    (msg.type && msg.type !== "chat" && msg.type !== "revoked")
  ) {
    const meta = getTypeMeta(msg.type);
    const caption = msg.mediaInfo?.caption ? ` "${msg.mediaInfo.caption}"` : "";
    const body = msg.body ? ` ${msg.body}` : "";
    return `  ${time}  ${who}  ${ack}${meta.icon}${meta.color(meta.label)}${body}${chalk.dim(caption)}`;
  }

  const body = msg.body || chalk.dim("<empty>");
  return `  ${time}  ${who}  ${ack}${body}`;
}

/** User-facing copy when WhatsApp rejects revoke (e.g. >~60h). */
export const MSG_DELETE_TOO_OLD =
  "✗ Message too old to delete (WhatsApp limit: ~60 hours)";

export function isMessageTooOldToDeleteError(err) {
  const s = String(err?.message ?? err ?? "").toLowerCase();
  if (!s) return false;
  if (s.includes("too old")) return true;
  if (s.includes("older than")) return true;
  if (
    (s.includes("delete") || s.includes("revoke")) &&
    (s.includes("hour") || s.includes("minute"))
  )
    return true;
  if (s.includes("can't be deleted") || s.includes("cannot be deleted"))
    return true;
  if (s.includes("outdated") && s.includes("message")) return true;
  return false;
}

function previewFromWaMessage(msg) {
  if (!msg) return "(unknown)";
  if (msg.type === "revoked") return "Message deleted";
  if (msg.hasMedia || (msg.type && msg.type !== "chat")) {
    const meta = getTypeMeta(msg.type);
    const cap = msg._data?.caption || msg.body;
    return (cap || meta.label || "").slice(0, 70) || `<${msg.type}>`;
  }
  return (msg.body || "(empty)").slice(0, 80);
}

function _emitJson(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

const _ACK_READ_JSON = ["pending", "sent", "delivered", "read", "played"];

function _chatToListJson(chat) {
  const lm = chat.lastMessage;
  return {
    name: chat.name || "",
    jid: chat.id?._serialized || "",
    unread: Number(chat.unreadCount) || 0,
    lastMessage: lm ? previewFromWaMessage(lm) : "",
    timestamp: lm?.timestamp ? lm.timestamp * 1000 : 0,
  };
}

function _cachedChatToWweb(chat) {
  const timestamp = Number(chat.last_ts) || 0;
  return {
    id: { _serialized: chat.chat_id },
    name: chat.name || chat.subject || chat.chat_id,
    isGroup: Boolean(chat.is_group),
    unreadCount: Number(chat.unread_count) || 0,
    isMuted: Boolean(chat.is_muted),
    lastMessage: timestamp
      ? {
          body: chat.last_body || "",
          type: chat.last_type || "chat",
          timestamp: Math.floor(timestamp / 1000),
          hasMedia: Boolean(chat.last_has_media),
          _data: { caption: chat.last_media_caption || null },
        }
      : null,
  };
}

function _cachedMessageToWweb(message) {
  const ack = ["pending", "sent", "delivered", "read", "played"].indexOf(
    message.ackStatus,
  );
  return {
    id: { _serialized: message.id },
    body: message.body || "",
    fromMe: Boolean(message.fromMe),
    timestamp: Math.floor((Number(message.timestamp) || 0) / 1000),
    type: message.type || "chat",
    hasMedia: Boolean(message.hasMedia),
    ack: Math.max(0, ack),
    _data: { caption: message.mediaInfo?.caption || null },
  };
}

function _logCachedNotice() {
  logger.info(
    `Using saved local data (last sync: ${getLastSyncLabel()}). Use --refresh to sync now.`,
  );
}

/**
 * REPL: delete <contact> <message-id> — confirms, then delete for everyone.
 */
export async function deleteMessageCommand(client, rl, contactQuery, messageId) {
  let chatId;
  try {
    chatId = await resolveContact(client, contactQuery);
  } catch (err) {
    logger.error(`Cannot resolve contact: ${err.message}`);
    return;
  }

  let msg;
  try {
    msg = await client.getMessageById(messageId);
  } catch (err) {
    logger.error(`Cannot load message: ${err.message}`);
    return;
  }
  if (!msg) {
    logger.error("Message not found.");
    return;
  }

  let msgChatId;
  try {
    const ch = await msg.getChat();
    msgChatId = ch.id._serialized;
  } catch (err) {
    logger.error(`Cannot resolve message chat: ${err.message}`);
    return;
  }
  if (msgChatId !== chatId) {
    logger.error(
      "That message id does not belong to the selected contact or chat.",
    );
    return;
  }

  const preview = previewFromWaMessage(msg);
  const ok = await confirmYesNo(
    rl,
    `Delete message ${JSON.stringify(preview)}? (y/N) `,
  );
  if (!ok) {
    logger.info("Cancelled.");
    return;
  }

  try {
    await client.deleteMessage(messageId, true);
    logger.success("Message deleted for everyone.");
  } catch (err) {
    if (isMessageTooOldToDeleteError(err)) {
      console.error(chalk.red(MSG_DELETE_TOO_OLD));
    } else {
      logger.error(`Delete failed: ${err.message}`);
    }
  }
}

// ─── List Chats ────────────────────────────────────────────────────────────────
export async function listChats(opts = {}) {
  const limit = Math.min(parseInt(opts.limit) || 20, 100);
  let chats;
  let offline = false;
  const connectedClient =
    getState() === "READY" && !opts.refresh ? getClient() : null;

  if (!connectedClient && !opts.refresh) {
    const store = await createMessageStore();
    try {
      const stats = await store.stats();
      if (stats.chats) {
        const cached = await store.getRecentChats(limit, {
          unread: !!opts.unread,
        });
        chats = cached.map(_cachedChatToWweb);
        offline = true;
      }
    } finally {
      await store.close();
    }
  }

  if (!offline) {
    const client = connectedClient || (await getOrCreateClient());
    chats = await client.getChats({ limit, unread: !!opts.unread });
    if (client.waitForSync && (opts.refresh || !chats.length)) {
      await client.waitForSync({ timeoutMs: opts.refresh ? 15_000 : 8_000 });
      chats = await client.getChats({ limit, unread: !!opts.unread });
    }
  }

  if (opts.json) {
    _emitJson(chats.map(_chatToListJson));
    return;
  }
  if (offline) _logCachedNotice();

  if (!chats.length) {
    logger.info(opts.unread ? "No unread chats." : "No chats found.");
    return;
  }

  const w = termWidth();
  console.log("\n" + chalk.bold(`  Chats (${chats.length})\n`));
  console.log(chalk.gray("  " + "─".repeat(w - 4)));

  for (const chat of chats) {
    const name = chalk.bold.white(pad(chat.name, 26));
    const unread =
      chat.unreadCount > 0
        ? chalk.bold.green(` [${chat.unreadCount}] `)
        : "     ";
    const grp = chat.isGroup ? chalk.dim("👥 ") : "   ";
    const muted = chat.isMuted ? chalk.gray("🔇") : " ";

    // Last message: show media type if no text
    let preview = "";
    if (chat.lastMessage) {
      if (chat.lastMessage.type && chat.lastMessage.type !== "chat") {
        const m = getTypeMeta(chat.lastMessage.type);
        preview = chalk.dim(m.icon + m.label);
      } else {
        preview = chalk.dim(pad(chat.lastMessage.body || "", 24));
      }
    }

    const time = chat.lastMessage?.timestamp
      ? chalk.gray(
          dayjs(chat.lastMessage.timestamp * 1000).format("MMM D HH:mm"),
        )
      : "";

    console.log(
      `  ${grp}${muted} ${name} ${unread} ${preview.padEnd(26)} ${time}`,
    );
  }

  console.log(chalk.gray("  " + "─".repeat(w - 4)));
  console.log(
    chalk.dim(
      `  ${chats.length} chats. Use: chat <contact>  |  read <contact>\n`,
    ),
  );
}

// ─── Send Message ──────────────────────────────────────────────────────────────
export async function sendMessage(contactQuery, message, opts = {}) {
  const client = await getOrCreateClient();
  const safe = sanitize(message);
  if (!safe.trim()) {
    logger.warn("Empty message — not sent.");
    return;
  }

  let chatId;
  try {
    chatId = await resolveContact(client, contactQuery);
  } catch (err) {
    logger.error(`Cannot resolve contact: ${err.message}`);
    return;
  }

  if (opts.dryRun) {
    logger.info(
      `[dry-run] Would send to ${contactQuery} (${chatId}): ${safe.slice(0, 200)}${safe.length > 200 ? "…" : ""}`,
    );
    return;
  }

  try {
    await safeSend(chatId, safe);
    if (!opts.quiet) logger.success(`Sent to ${contactQuery}`);
  } catch (err) {
    logger.error(`Failed to send: ${err.message}`);
  }
}

// ─── Send Media File ───────────────────────────────────────────────────────────
export async function sendMedia(contactQuery, filePath, caption, opts = {}) {
  const client = await getOrCreateClient();

  if (!fs.existsSync(filePath)) {
    logger.error(`File not found: ${filePath}`);
    return;
  }

  let chatId;
  try {
    chatId = await resolveContact(client, contactQuery);
  } catch (err) {
    logger.error(`Cannot resolve contact: ${err.message}`);
    return;
  }

  try {
    // Use async file operations to avoid blocking the event loop
    const media = await createMediaFromFile(path.resolve(filePath));
    if (caption) media.caption = sanitize(caption);
    await safeSend(chatId, media, {});
    if (!opts.quiet)
      logger.success(
        `Media sent to ${contactQuery}: ${path.basename(filePath)}`,
      );
  } catch (err) {
    logger.error(`Failed to send media: ${err.message}`);
  }
}

// ─── Read Messages ─────────────────────────────────────────────────────────────
/** Resolves `contactQuery` via resolveContact (phone, JID, contact name, or group chat name). */
export async function readMessages(contactQuery, opts = {}) {
  const limit = Math.min(parseInt(opts.limit) || 30, 200);
  let chatId,
    contactName = contactQuery;
  let messages;
  let offline = false;
  const connectedClient = getState() === "READY" ? getClient() : null;

  if (opts.noRead && !opts.refresh && !connectedClient) {
    const store = await createMessageStore();
    try {
      const cachedChat = await store.findChat(contactQuery);
      if (cachedChat) {
        chatId = cachedChat.chat_id;
        contactName = cachedChat.name || cachedChat.subject || contactQuery;
        messages = (await store.getMessages(chatId, limit)).map(
          _cachedMessageToWweb,
        );
        offline = true;
      }
    } finally {
      await store.close();
    }
  }

  if (!offline) {
    const client = connectedClient || (await getOrCreateClient());
    if (opts.refresh && client.waitForSync) {
      await client.waitForSync({ timeoutMs: 15_000 });
    }
    try {
      chatId = await resolveContact(client, contactQuery);
      try {
        const c = await client.getContactById(chatId);
        contactName = c.pushname || c.name || contactName;
      } catch (_) {}
    } catch (err) {
      logger.error(`Cannot resolve contact: ${err.message}`);
      return;
    }

    let chat;
    try {
      chat = await client.getChatById(chatId);
    } catch (err) {
      logger.error(`Chat not found: ${err.message}`);
      return;
    }

    messages = await chat.fetchMessages({ limit });

    if (!opts.noRead) {
      try {
        await chat.sendSeen();
      } catch (err) {
        logger.debug(`sendSeen failed: ${err.message}`);
      }
    }
  }

  if (opts.json) {
    const rows = messages.map((msg) => ({
      id: msg.id._serialized,
      body: msg.body || "",
      fromMe: !!msg.fromMe,
      timestamp: msg.timestamp * 1000,
      type: msg.type || "chat",
      ackStatus: _ACK_READ_JSON[msg.ack] || "pending",
    }));
    _emitJson(rows);
    return;
  }

  if (offline) _logCachedNotice();
  if (!messages.length) {
    logger.info("No messages in this chat.");
    return;
  }

  const w = termWidth();
  console.log(
    "\n" +
      chalk.bold(`  Messages with ${contactName} (last ${messages.length})\n`),
  );
  console.log(chalk.gray("  " + "─".repeat(w - 4)));

  for (const msg of messages) {
    const enriched = {
      body: msg.body,
      fromMe: msg.fromMe,
      timestamp: msg.timestamp * 1000,
      type: msg.type,
      hasMedia: msg.hasMedia,
      ackStatus:
        ["pending", "sent", "delivered", "read", "played"][msg.ack] ||
        "pending",
      mediaInfo: msg.hasMedia
        ? { mimetype: msg.type, caption: msg._data?.caption }
        : null,
    };

    console.log(fmtLine(enriched, contactName));
    console.log(chalk.dim(`               id: ${msg.id._serialized}`));
  }

  console.log(chalk.gray("  " + "─".repeat(w - 4)));
  console.log(
    chalk.dim(
      "  delete <contact> <message-id>  — revoke for everyone (your messages, ~60h limit)\n",
    ),
  );
}
