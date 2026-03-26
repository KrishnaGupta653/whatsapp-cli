/**
 * src/ui/livechat.js  v2
 * ═══════════════════════════════════════════════════════════════
 *  LIVE CHAT — Real-time terminal session with:
 *  • Race-condition-free dual event loop (mutex-guarded print)
 *  • Media rendering inline (cards + pixel-art image previews)
 *  • Message ACK status (sent/delivered/read)
 *  • Typing indicator simulation
 *  • Quoted message display
 *  • /download, /search, /schedule, /media, /info, /clear, /history, /older, /reply
 *  • Auto-save to local store
 *  • Cross-platform (Windows/macOS/Linux)
 * ═══════════════════════════════════════════════════════════════
 */

import readline from "readline";
import chalk from "chalk";
import dayjs from "dayjs";
import path from "path";
import { fileURLToPath } from "url";
import { getOrCreateClient, resolveContact, safeSend, destroyClient } from "../core/client.js";
import { bus, EV } from "../core/events.js";
import { logger, setSilent } from "../core/logger.js";
import { createMessageStore } from "../storage/messages.js";
import {
  renderMediaCard,
  downloadMedia,
  tryRenderImagePixelArt,
} from "../media/renderer.js";
import { scheduleMessage, startScheduler, stopScheduler } from "../automation/scheduler.js";
import {
  clearLine,
  cursorUp,
  printAbovePrompt,
  clearScreen,
  termWidth,
  getTerminalWarning,
  confirmYesNo,
} from "../core/terminal.js";
import {
  isMessageTooOldToDeleteError,
  MSG_DELETE_TOO_OLD,
} from "../commands/messaging.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function sanitizeLiveText(input) {
  if (typeof input !== "string") return "";
  return input.slice(0, 4096).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
}

// ─── Theme ────────────────────────────────────────────────────────────────────
const T = {
  header: chalk.bold.greenBright,
  you: chalk.bold.cyan,
  them: chalk.bold.yellow,
  time: chalk.gray,
  sys: chalk.dim,
  prompt: chalk.greenBright("❯ "),
  sending: chalk.dim("  ↑ sending…"),
  error: chalk.red,
  ack: {
    pending: chalk.gray("·"),
    sent: chalk.gray("✓"),
    delivered: chalk.white("✓✓"),
    read: chalk.blue("✓✓"),
    played: chalk.blue("▶"),
    error: chalk.red("✗"),
  },
};

function hr(label = "", w = termWidth()) {
  const bar = "─".repeat(Math.max(1, w));
  if (!label) return chalk.gray(bar);
  const side = Math.floor((w - label.length - 2) / 2);
  return chalk.gray(
    "─".repeat(Math.max(0, side)) +
      " " +
      T.header(label) +
      " " +
      "─".repeat(Math.max(0, side)),
  );
}

// ─── Quote preview (one line, for send confirmation) ─────────────────────────
function buildQuotePreview(m) {
  if (m.type === "revoked") return "🚫 Message deleted";
  if (
    m.hasMedia ||
    (m.type && m.type !== "chat" && m.type !== "revoked")
  ) {
    const cap = m.mediaInfo?.caption || m.body;
    return (cap || "").slice(0, 70) || `<${m.type}>`;
  }
  return (m.body || "").slice(0, 100) || "(empty)";
}

// ─── Message formatter ────────────────────────────────────────────────────────
function formatMsg(msg, contactName, sessionIndex = null) {
  const idxTag =
    sessionIndex != null ? chalk.dim(`[${sessionIndex}] `) : "";
  const time = T.time(dayjs(msg.timestamp).format("HH:mm"));
  const ack = msg.fromMe ? " " + (T.ack[msg.ackStatus] || T.ack.pending) : "";

  // Quoted message context
  let quotedLine = "";
  if (msg.quotedMsg) {
    const qBody = msg.quotedMsg.body?.slice(0, 60) || `<${msg.quotedMsg.type}>`;
    quotedLine = "\n" + chalk.gray("  ┆ ") + chalk.dim(qBody);
  }

  // Media messages
  if (
    msg.hasMedia ||
    (msg.type && msg.type !== "chat" && msg.type !== "revoked")
  ) {
    const who = msg.fromMe ? T.you("[You]") : T.them(`[${contactName}]`);
    return `  ${idxTag}${time}  ${who}${ack}${quotedLine}` + "\n" + renderMediaCard(msg);
  }

  // Revoked
  if (msg.type === "revoked") {
    const who = msg.fromMe ? T.you("[You]") : T.them(`[${contactName}]`);
    return `  ${idxTag}${time}  ${who}  ${chalk.dim("🚫 Message deleted")}`;
  }

  const body = msg.body || "";
  if (msg.fromMe) {
    return `  ${idxTag}${time}  ${T.you("[You]")}${ack}  ${body}${quotedLine}`;
  }
  return `  ${idxTag}${time}  ${T.them(`[${contactName}]`)}  ${body}${quotedLine}`;
}

/** Normalize a whatsapp-web.js Message for live chat + store */
function mapWwebMessageToLive(m, contactName, chatId) {
  return {
    id: m.id._serialized,
    body: m.body,
    fromMe: m.fromMe,
    timestamp: m.timestamp * 1000,
    senderName: m.fromMe ? "You" : contactName,
    type: m.type,
    hasMedia: m.hasMedia,
    ackStatus:
      ["pending", "sent", "delivered", "read", "played"][m.ack] || "pending",
    mediaInfo: m.hasMedia
      ? { mimetype: m.type, caption: m._data?.caption }
      : null,
    quotedMsg: m._data?.quotedMsg
      ? { body: m._data.quotedMsg.body, type: m._data.quotedMsg.type }
      : null,
    chatId,
  };
}

/**
 * Load up to `pageSize` messages older than `cursorSerializedId`.
 * Uses chat.fetchMessages({ limit, before }) with a Message for `before` when
 * resolvable. whatsapp-web.js may ignore `before`; we widen `limit` and take
 * messages that appear before the cursor in the batch (oldest → newest).
 */
async function fetchOlderMessagesPage(
  chat,
  client,
  cursorSerializedId,
  pageSize,
  contactName,
  chatId,
) {
  const maxLimit = 3000;
  let fetchLimit = Math.min(Math.max(pageSize + 50, 100), maxLimit);

  let beforeMsg = null;
  try {
    beforeMsg = await client.getMessageById(cursorSerializedId);
  } catch (_) {}

  while (fetchLimit <= maxLimit) {
    const batch = await chat.fetchMessages({
      limit: fetchLimit,
      ...(beforeMsg ? { before: beforeMsg } : {}),
    });

    if (!batch.length) {
      return { mapped: [], newOldestId: null, exhausted: true };
    }

    const idx = batch.findIndex((m) => m.id._serialized === cursorSerializedId);
    if (idx < 0) {
      fetchLimit = Math.min(fetchLimit + Math.max(pageSize, 50), maxLimit);
      continue;
    }

    const olderPool = batch.slice(0, idx);
    if (olderPool.length === 0) {
      if (batch.length < fetchLimit) {
        return { mapped: [], newOldestId: null, exhausted: true };
      }
      fetchLimit = Math.min(fetchLimit + Math.max(pageSize, 50), maxLimit);
      continue;
    }

    const picked = olderPool.slice(-pageSize);
    const mapped = picked.map((wm) =>
      mapWwebMessageToLive(wm, contactName, chatId),
    );
    return {
      mapped,
      newOldestId: mapped[0].id,
      exhausted: picked.length < pageSize,
    };
  }

  return { mapped: [], newOldestId: null, exhausted: true };
}

// ─── Print-guard mutex — prevents interleaved output ──────────────────────────
let _printing = false;
const _printQueue = [];

function _enqueuePrint(fn) {
  _printQueue.push(fn);
  if (!_printing) _drainPrintQueue();
}

async function _drainPrintQueue() {
  if (_printing || !_printQueue.length) return;
  _printing = true;
  while (_printQueue.length) {
    const fn = _printQueue.shift();
    try {
      await fn();
    } catch (_) {}
  }
  _printing = false;
}

// ─── Main entry ───────────────────────────────────────────────────────────────
export async function startLiveChat(contactQuery, opts = {}) {
  setSilent(true);

  // Terminal compatibility warning
  const warn = getTerminalWarning();
  if (warn) {
    setSilent(false);
    console.log(chalk.yellow(warn) + "\n");
    setSilent(true);
  }

  // Connect
  let client;
  process.stdout.write(chalk.cyan("Connecting…"));
  try {
    client = await getOrCreateClient();
    startScheduler();
    process.stdout.write(chalk.green(" ready\n"));
  } catch (err) {
    setSilent(false);
    logger.error(`Connect failed: ${err.message}`);
    throw new Error(`Live chat connection failed: ${err.message}`);
  }

  // Resolve contact
  let chatId,
    contactName = opts.name || contactQuery;
  try {
    chatId = await resolveContact(client, contactQuery);
    try {
      const c = await client.getContactById(chatId);
      contactName = c.pushname || c.name || contactName;
    } catch (_) {}
  } catch (err) {
    setSilent(false);
    logger.error(`Cannot resolve contact: ${err.message}`);
    throw new Error(`Cannot resolve contact: ${err.message}`);
  }

  // Local store
  const store = await createMessageStore();

  // Session-scoped message indices (for /reply); reset on /clear
  let sessionNextIndex = 1;
  const sessionByIndex = new Map();

  function resetSessionIndices() {
    sessionNextIndex = 1;
    sessionByIndex.clear();
  }

  function registerSessionMsg(m) {
    const idx = sessionNextIndex++;
    sessionByIndex.set(idx, {
      id: m.id,
      preview: buildQuotePreview(m),
    });
    return idx;
  }

  /** Shift existing /reply indices up so prepended history can use 1..delta */
  function shiftSessionIndices(delta) {
    if (delta <= 0) return;
    const entries = [...sessionByIndex.entries()].sort((a, b) => b[0] - a[0]);
    for (const [idx, v] of entries) {
      sessionByIndex.delete(idx);
      sessionByIndex.set(idx + delta, v);
    }
    sessionNextIndex += delta;
  }

  async function sendQuotedReply(index, text) {
    const entry = sessionByIndex.get(index);
    if (!entry) {
      console.log(T.error(`  ✗ No message at index [${index}]`));
      return;
    }
    const safe = sanitizeLiveText(text);
    if (!safe.trim()) {
      console.log(T.error("  ✗ Empty message."));
      return;
    }
    if (!entry.id || String(entry.id).startsWith("local-")) {
      console.log(
        T.error(
          `  ✗ Cannot quote message at index [${index}] (no server id yet).`,
        ),
      );
      return;
    }
    console.log(chalk.dim(`  Quoting [${index}]: ${entry.preview}`));
    process.stdout.write(T.sending + "\n");
    try {
      const sent = await safeSend(chatId, safe, { quotedMessageId: entry.id });
      cursorUp(1);
      const sentMsg = {
        id: sent?.id?._serialized || `local-${Date.now()}`,
        body: safe,
        fromMe: true,
        timestamp: Date.now(),
        type: "chat",
        hasMedia: false,
        ackStatus: "sent",
        chatId,
        senderName: "You",
        quotedMsg: {
          body: entry.preview.slice(0, 120),
          type: "chat",
        },
      };
      const newIdx = registerSessionMsg(sentMsg);
      console.log(formatMsg(sentMsg, contactName, newIdx));
      store.save(sentMsg);
      if (sent?.id?._serialized) _pendingAcks.set(sent.id._serialized, sentMsg);
    } catch (err) {
      cursorUp(1);
      console.log(T.error(`  ✗ Send failed: ${err.message}`));
    }
  }

  // Load history from WhatsApp
  let history = [];
  let chat = null;
  try {
    chat = await client.getChatById(chatId);
    const msgs = await chat.fetchMessages({ limit: opts.historyLimit || 30 });
    history = msgs.map((m) => mapWwebMessageToLive(m, contactName, chatId));
    // Persist to local store
    for (const m of history) store.save({ ...m, chatId });
  } catch (_) {}

  async function markSeenIfAllowed() {
    if (opts.noRead) return;
    try {
      const c = chat ?? (await client.getChatById(chatId));
      await c.sendSeen();
    } catch (_) {}
  }

  // ─── Draw initial UI ────────────────────────────────────────────────────────
  clearScreen();
  console.log(hr(`Chat with ${contactName}`));
  console.log(T.sys(`  ${chatId}`));
  console.log(
    T.sys(`  Ctrl+C exit  |  /help commands  |  /download last media`),
  );
  console.log(hr());
  console.log();

  if (history.length) {
    for (const m of history) {
      const idx = registerSessionMsg(m);
      console.log(formatMsg(m, contactName, idx));
    }
    console.log();
    console.log(hr("↑ older messages"));
    console.log();
  } else {
    console.log(T.sys("  No history — say hello!"));
    console.log();
  }

  /** Oldest message id from loaded WhatsApp history (for /older cursor) */
  let oldestHistoryCursorId = history.length ? history[0].id : null;

  await markSeenIfAllowed();

  // ─── Readline setup ─────────────────────────────────────────────────────────
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });

  const PROMPT = T.prompt;
  function redraw(partial = "") {
    clearLine();
    process.stdout.write(PROMPT + partial);
  }
  redraw();

  // Track last received message for /download
  let _lastMediaMsg = null;
  // Track ACKs: id → line reference (we re-render on update)
  const _pendingAcks = new Map();

  // ─── Incoming message handler ───────────────────────────────────────────────
  const incomingHandler = (msg) => {
    if (msg.chatId !== chatId) return;
    if (msg.hasMedia) _lastMediaMsg = msg;

    const current = rl.line || "";

    _enqueuePrint(async () => {
      const idx = registerSessionMsg(msg);
      const line = formatMsg(msg, contactName, idx);
      printAbovePrompt(line, PROMPT, current);
      store.save(msg);
      if (!msg.fromMe) await markSeenIfAllowed();
    });
  };

  // ACK update handler — show inline status updates
  const ackHandler = ({ id, ack }) => {
    if (_pendingAcks.has(id)) {
      const sentMsg = _pendingAcks.get(id);
      const labels = ["error", "pending", "sent", "delivered", "read", "played"];
      const ackLabel = labels[ack] || "unknown";
      
      // Update the stored message ACK status
      sentMsg.ackStatus = ackLabel;
      
      // Show a subtle inline status update
      const ackSymbol = T.ack[ackLabel] || "·";
      const time = chalk.gray(dayjs().format("HH:mm:ss"));
      const statusLine = `  ${time}  ${chalk.dim(`Message ${ackSymbol} ${ackLabel}`)}`;
      
      printAbovePrompt(statusLine);
      
      logger.debug(`ACK update: ${id.slice(-8)} → ${ackLabel}`);
    }
  };

  bus.on(EV.chatChannel(chatId), incomingHandler);
  bus.on(EV.MSG_ACK, ackHandler);

  // ─── User input ─────────────────────────────────────────────────────────────
  rl.on("line", async (raw) => {
    const text = raw.trim();
    if (!text) {
      redraw();
      return;
    }

    if (text.startsWith("/")) {
      await _handleCmd(text, {
        rl,
        client,
        chatId,
        contactName,
        store,
        lastMediaMsg: () => _lastMediaMsg,
        sendQuotedReply,
        resetSessionIndices,
        sessionByIndex,
        shiftSessionIndices,
        getChat: async () => chat ?? (await client.getChatById(chatId)),
        getOldestCursor: () => oldestHistoryCursorId,
        setOldestCursor: (id) => {
          oldestHistoryCursorId = id;
        },
        promptStr: PROMPT,
        formatMsg,
      });
      redraw();
      return;
    }

    const replyShort = text.match(/^>(\d+)\s+(.+)$/);
    if (replyShort) {
      const qIdx = parseInt(replyShort[1], 10);
      await sendQuotedReply(qIdx, replyShort[2].trim());
      redraw();
      return;
    }

    const safeOut = sanitizeLiveText(text);
    if (!safeOut.trim()) {
      redraw();
      return;
    }

    // Optimistic UI
    process.stdout.write(T.sending + "\n");

    try {
      const sent = await safeSend(chatId, safeOut);
      cursorUp(1);
      const sentMsg = {
        id: sent?.id?._serialized || `local-${Date.now()}`,
        body: safeOut,
        fromMe: true,
        timestamp: Date.now(),
        type: "chat",
        hasMedia: false,
        ackStatus: "sent",
        chatId,
        senderName: "You",
      };
      const outIdx = registerSessionMsg(sentMsg);
      console.log(formatMsg(sentMsg, contactName, outIdx));
      store.save(sentMsg);
      if (sent?.id?._serialized) _pendingAcks.set(sent.id._serialized, sentMsg);
    } catch (err) {
      cursorUp(1);
      console.log(T.error(`  ✗ Send failed: ${err.message}`));
    }

    redraw();
  });

  // ─── Graceful exit ───────────────────────────────────────────────────────────
  function exit() {
    bus.removeListener(EV.chatChannel(chatId), incomingHandler);
    bus.removeListener(EV.MSG_ACK, ackHandler);
    rl.close();
    setSilent(false);
    console.log("\n\n" + hr(`Left chat with ${contactName}`));
    console.log(T.sys("  Session saved. WhatsApp connection maintained.\n"));
    store.close();
  }

  rl.on("SIGINT", exit);
  
  // Graceful shutdown on SIGTERM
  process.on("SIGTERM", async () => {
    console.log(chalk.dim("\n  Received SIGTERM, shutting down gracefully..."));
    try {
      await destroyClient();
    } catch (err) {
      logger.debug(`Error during client cleanup: ${err.message}`);
    }
    exit();
  });

  await new Promise((resolve) => {
    rl.once("close", () => {
      stopScheduler();
      resolve();
    });
  });
}

// ─── Slash commands ──────────────────────────────────────────────────────────
async function _handleCmd(
  text,
  {
    rl,
    client,
    chatId,
    contactName,
    store,
    lastMediaMsg,
    sendQuotedReply,
    resetSessionIndices,
    sessionByIndex,
    shiftSessionIndices,
    getChat,
    getOldestCursor,
    setOldestCursor,
    promptStr,
    formatMsg,
  },
) {
  const parts = text.split(/\s+/);
  const cmd = parts[0].toLowerCase();
  const args = parts.slice(1);

  switch (cmd) {
    case "/help":
      console.log(
        chalk.dim(`
  ─── Live Chat Commands ───
  /help                Show this help
  /clear               Clear screen (resets message indices)
  /older [n]           Load n older messages above history (default 20)
  /reply <index> <text>  Quoted reply to message [index] in this session
  /delete <index>      Delete message [index] for everyone (confirm)
  /history [n]         Reload last n messages (default 30)
  /search <query>      Search messages in this chat
  /info                Contact info
  /media               List received media
  /download [id]       Download last (or specific) media file
  /schedule <min> <msg> Schedule a message N minutes from now
  /status              Connection status
  /mute                Silence incoming notifications
  /exit                Leave chat

  Tip: >3 hello  — same as /reply 3 hello
`),
      );
      break;

    case "/clear":
      resetSessionIndices();
      clearScreen();
      console.log(chalk.gray(hr(`Chat with ${contactName}`)) + "\n");
      break;

    case "/older": {
      let pageSize = 20;
      if (args[0] !== undefined) {
        const p = parseInt(args[0], 10);
        if (!Number.isFinite(p) || p < 1) {
          console.log(
            T.error("  Usage: /older [n] — n is a positive integer (max 200)."),
          );
          break;
        }
        pageSize = Math.min(p, 200);
      }
      const cursor = getOldestCursor();
      if (!cursor || String(cursor).startsWith("local-")) {
        printAbovePrompt(
          chalk.green("  ✓ All messages loaded"),
          promptStr,
          rl.line || "",
        );
        break;
      }
      try {
        const c = await getChat();
        const { mapped, newOldestId, exhausted } = await fetchOlderMessagesPage(
          c,
          client,
          cursor,
          pageSize,
          contactName,
          chatId,
        );
        if (!mapped.length) {
          printAbovePrompt(
            chalk.green("  ✓ All messages loaded"),
            promptStr,
            rl.line || "",
          );
          break;
        }
        shiftSessionIndices(mapped.length);
        const current = rl.line || "";
        printAbovePrompt(
          chalk.gray("  ─── older messages ───"),
          promptStr,
          current,
        );
        for (let j = 0; j < mapped.length; j++) {
          sessionByIndex.set(j + 1, {
            id: mapped[j].id,
            preview: buildQuotePreview(mapped[j]),
          });
        }
        for (let j = 0; j < mapped.length; j++) {
          printAbovePrompt(
            formatMsg(mapped[j], contactName, j + 1),
            promptStr,
            current,
          );
        }
        for (const m of mapped) store.save(m);
        setOldestCursor(newOldestId);
        if (exhausted) {
          printAbovePrompt(
            chalk.green("  ✓ All messages loaded"),
            promptStr,
            rl.line || "",
          );
        }
      } catch (err) {
        console.log(T.error(`  ✗ /older failed: ${err.message}`));
      }
      break;
    }

    case "/reply": {
      if (args.length < 2) {
        console.log(chalk.dim("  Usage: /reply <index> <text>"));
        break;
      }
      const rIdx = parseInt(args[0], 10);
      if (!Number.isFinite(rIdx) || rIdx < 1) {
        console.log(T.error("  Index must be a positive integer."));
        break;
      }
      await sendQuotedReply(rIdx, args.slice(1).join(" "));
      break;
    }

    case "/delete": {
      if (!args[0]) {
        console.log(chalk.dim("  Usage: /delete <index>"));
        break;
      }
      const dIdx = parseInt(args[0], 10);
      if (!Number.isFinite(dIdx) || dIdx < 1) {
        console.log(T.error("  Index must be a positive integer."));
        break;
      }
      const entry = sessionByIndex.get(dIdx);
      if (!entry) {
        console.log(T.error(`  ✗ No message at index [${dIdx}]`));
        break;
      }
      const msgId =
        typeof entry.id === "string"
          ? entry.id
          : entry.id?._serialized ?? null;
      if (!msgId || String(msgId).startsWith("local-")) {
        console.log(
          T.error(
            `  ✗ Cannot delete message at index [${dIdx}] (no server id yet).`,
          ),
        );
        break;
      }
      const preview = entry.preview || "(no preview)";
      const ok = await confirmYesNo(
        rl,
        `Delete message ${JSON.stringify(preview)}? (y/N) `,
      );
      if (!ok) {
        console.log(chalk.dim("  Cancelled."));
        break;
      }
      try {
        await client.deleteMessage(msgId, true);
        console.log(chalk.green("  ✔ Message deleted for everyone."));
      } catch (err) {
        if (isMessageTooOldToDeleteError(err)) {
          console.log(T.error(`  ${MSG_DELETE_TOO_OLD}`));
        } else {
          console.log(T.error(`  ✗ Delete failed: ${err.message}`));
        }
      }
      break;
    }

    case "/history": {
      const limit = parseInt(args[0]) || 30;
      try {
        const chat = await client.getChatById(chatId);
        const msgs = await chat.fetchMessages({ limit });
        console.log(chalk.dim(`\n  ─── Last ${msgs.length} messages ───\n`));
        for (const m of msgs) {
          console.log(
            formatMsg(
              {
                body: m.body,
                fromMe: m.fromMe,
                timestamp: m.timestamp * 1000,
                type: m.type,
                hasMedia: m.hasMedia,
                ackStatus: "sent",
                mediaInfo: m.hasMedia ? { mimetype: m.type } : null,
              },
              contactName,
            ),
          );
        }
        console.log();
      } catch (err) {
        console.log(T.error(`  Error: ${err.message}`));
      }
      break;
    }

    case "/search": {
      if (!args.length) {
        console.log(chalk.dim("  Usage: /search <keyword>"));
        break;
      }
      const query = args.join(" ");
      const results = store.search(chatId, query, 20);
      if (!results.length) {
        console.log(chalk.dim(`  No messages found for "${query}"`));
        break;
      }
      console.log(
        chalk.dim(`\n  ─── Search: "${query}" (${results.length}) ───\n`),
      );
      for (const m of results) console.log(formatMsg(m, contactName));
      console.log();
      break;
    }

    case "/info": {
      try {
        const c = await client.getContactById(chatId);
        console.log(
          chalk.dim(`
  Name:     ${c.pushname || c.name || "Unknown"}
  Number:   ${c.number}
  JID:      ${c.id._serialized}
  Business: ${c.isBusiness ? "Yes" : "No"}
  About:    ${c.about || "—"}
`),
        );
      } catch (err) {
        console.log(T.error(`  Error: ${err.message}`));
      }
      break;
    }

    case "/download": {
      const msg = lastMediaMsg();
      if (!msg) {
        console.log(chalk.dim("  No media received yet in this session."));
        break;
      }
      console.log(chalk.dim("  Downloading…"));
      try {
        const { path: dest, cached } = await downloadMedia(msg, client);
        console.log(
          chalk.green(
            `  ✔ Saved: ${dest}${cached ? " (cached)" : ""}`,
          ),
        );

        // Try pixel-art preview for images
        if (msg.type === "image") {
          const art = await tryRenderImagePixelArt(dest, 48);
          if (art) {
            console.log(chalk.dim("\n  ─── Image Preview ───"));
            for (const row of art) console.log("  " + row);
            console.log();
          }
        }

        // Auto-open on macOS/Linux
        try {
          const { default: open } = await import("open");
          await open(dest);
          console.log(chalk.dim("  Opened in default app."));
        } catch (_) {}
      } catch (err) {
        console.log(T.error(`  Download failed: ${err.message}`));
      }
      break;
    }

    case "/schedule": {
      if (args.length < 2) {
        console.log(chalk.dim("  Usage: /schedule <minutes> <message>"));
        break;
      }
      const mins = parseInt(args[0]);
      if (isNaN(mins) || mins < 1) {
        console.log(T.error("  Minutes must be a positive integer."));
        break;
      }
      const msg = args.slice(1).join(" ");
      const sendAt = Date.now() + mins * 60_000;
      await scheduleMessage(chatId, msg, sendAt, msg.slice(0, 40));
      console.log(
        chalk.green(`  ✔ Scheduled in ${mins} min: "${msg.slice(0, 50)}"`),
      );
      break;
    }

    case "/media": {
      const msgs = store.getMessages(chatId, 100).filter((m) => m.hasMedia);
      if (!msgs.length) {
        console.log(chalk.dim("  No saved media messages."));
        break;
      }
      console.log(chalk.dim(`\n  ─── Media (${msgs.length}) ───\n`));
      for (const m of msgs) {
        const time = dayjs(m.timestamp).format("MMM D HH:mm");
        const who = m.fromMe ? "You" : contactName;
        console.log(
          `  ${chalk.gray(time)}  ${chalk.dim(who.padEnd(12))}  ${chalk.yellow(m.type)}  ${m.mediaInfo?.filename || ""}`,
        );
      }
      console.log();
      break;
    }

    case "/status": {
      const { showStatus } = await import("../commands/status.js");
      await showStatus();
      break;
    }

    case "/exit":
    case "/quit":
      rl.close();
      break;

    default:
      console.log(T.error(`  Unknown command: ${cmd}. Type /help for list.`));
  }
}
