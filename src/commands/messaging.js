/**
 * src/commands/messaging.js  v2
 * list, send, read, sendMedia — with media rendering and input sanitization
 */

import chalk from "chalk";
import path from "path";
import fs from "fs";
import dayjs from "dayjs";
import { getOrCreateClient, resolveContact, safeSend } from "../core/client.js";
import { logger } from "../core/logger.js";
import { renderMediaCard, getTypeMeta } from "../media/renderer.js";
import { pad, termWidth } from "../core/terminal.js";
import pkg from "whatsapp-web.js";
const { MessageMedia } = pkg;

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

// ─── List Chats ────────────────────────────────────────────────────────────────
export async function listChats(opts = {}) {
  const client = await getOrCreateClient();
  const limit = Math.min(parseInt(opts.limit) || 20, 100);

  let chats = await client.getChats();
  if (opts.unread) chats = chats.filter((c) => c.unreadCount > 0);
  chats = chats.slice(0, limit);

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
    const media = MessageMedia.fromFilePath(path.resolve(filePath));
    const sendOpts = caption ? { caption: sanitize(caption) } : {};
    await safeSend(chatId, media, sendOpts);
    if (!opts.quiet)
      logger.success(
        `Media sent to ${contactQuery}: ${path.basename(filePath)}`,
      );
  } catch (err) {
    logger.error(`Failed to send media: ${err.message}`);
  }
}

// ─── Read Messages ─────────────────────────────────────────────────────────────
export async function readMessages(contactQuery, opts = {}) {
  const client = await getOrCreateClient();
  const limit = Math.min(parseInt(opts.limit) || 30, 200);
  let chatId,
    contactName = contactQuery;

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

  const messages = await chat.fetchMessages({ limit });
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

    if (msg.hasMedia && opts.showMedia !== false) {
      console.log(fmtLine(enriched, contactName));
    } else {
      console.log(fmtLine(enriched, contactName));
    }
  }

  console.log(chalk.gray("  " + "─".repeat(w - 4)) + "\n");
}
