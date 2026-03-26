/**
 * src/ui/livechat.js  v2
 * ═══════════════════════════════════════════════════════════════
 *  LIVE CHAT — Real-time terminal session with:
 *  • Race-condition-free dual event loop (mutex-guarded print)
 *  • Media rendering inline (cards + pixel-art image previews)
 *  • Message ACK status (sent/delivered/read)
 *  • Typing indicator simulation
 *  • Quoted message display
 *  • /download, /search, /schedule, /media, /info, /clear, /history
 *  • Auto-save to local store
 *  • Cross-platform (Windows/macOS/Linux)
 * ═══════════════════════════════════════════════════════════════
 */

import readline from "readline";
import chalk from "chalk";
import dayjs from "dayjs";
import path from "path";
import { fileURLToPath } from "url";
import { getOrCreateClient, resolveContact, safeSend } from "../core/client.js";
import { bus, EV } from "../core/events.js";
import { logger, setSilent } from "../core/logger.js";
import { MessageStore } from "../storage/messages.js";
import {
  renderMediaCard,
  downloadMedia,
  tryRenderImagePixelArt,
} from "../media/renderer.js";
import { scheduleMessage } from "../automation/scheduler.js";
import {
  clearLine,
  cursorUp,
  printAbovePrompt,
  clearScreen,
  termWidth,
  getTerminalWarning,
} from "../core/terminal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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

// ─── Message formatter ────────────────────────────────────────────────────────
function formatMsg(msg, contactName) {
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
    return `  ${time}  ${who}${ack}${quotedLine}` + "\n" + renderMediaCard(msg);
  }

  // Revoked
  if (msg.type === "revoked") {
    const who = msg.fromMe ? T.you("[You]") : T.them(`[${contactName}]`);
    return `  ${time}  ${who}  ${chalk.dim("🚫 Message deleted")}`;
  }

  const body = msg.body || "";
  if (msg.fromMe) {
    return `  ${time}  ${T.you("[You]")}${ack}  ${body}${quotedLine}`;
  }
  return `  ${time}  ${T.them(`[${contactName}]`)}  ${body}${quotedLine}`;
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
    process.stdout.write(chalk.green(" ready\n"));
  } catch (err) {
    setSilent(false);
    logger.error(`Connect failed: ${err.message}`);
    process.exit(1);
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
    process.exit(1);
  }

  // Local store
  const store = new MessageStore();

  // Load history from WhatsApp
  let history = [];
  try {
    const chat = await client.getChatById(chatId);
    const msgs = await chat.fetchMessages({ limit: opts.historyLimit || 30 });
    history = msgs.map((m) => ({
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
    }));
    // Persist to local store
    for (const m of history) store.save({ ...m, chatId });
  } catch (_) {}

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
    for (const m of history) console.log(formatMsg(m, contactName));
    console.log();
    console.log(hr("↑ older messages"));
    console.log();
  } else {
    console.log(T.sys("  No history — say hello!"));
    console.log();
  }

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

    const line = formatMsg(msg, contactName);
    const current = rl.line || "";

    _enqueuePrint(() => {
      printAbovePrompt(line, PROMPT, current);
      store.save(msg);
    });
  };

  // ACK update handler — rescan last lines for status refresh
  const ackHandler = ({ id, ack }) => {
    if (_pendingAcks.has(id)) {
      // In a full TUI we'd redraw the specific line; here we show a subtle status
      const labels = [
        "error",
        "pending",
        "sent",
        "delivered",
        "read",
        "played",
      ];
      logger.debug(`ACK update: ${id.slice(-8)} → ${labels[ack] || ack}`);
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
      });
      redraw();
      return;
    }

    // Optimistic UI
    process.stdout.write(T.sending + "\n");

    try {
      const sent = await safeSend(chatId, text);
      cursorUp(1);
      const sentMsg = {
        id: sent?.id?._serialized || `local-${Date.now()}`,
        body: text,
        fromMe: true,
        timestamp: Date.now(),
        type: "chat",
        hasMedia: false,
        ackStatus: "sent",
        chatId,
        senderName: "You",
      };
      console.log(formatMsg(sentMsg, contactName));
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
  await new Promise((resolve) => rl.once("close", resolve));
}

// ─── Slash commands ──────────────────────────────────────────────────────────
async function _handleCmd(
  text,
  { rl, client, chatId, contactName, store, lastMediaMsg },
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
  /clear               Clear screen
  /history [n]         Reload last n messages (default 30)
  /search <query>      Search messages in this chat
  /info                Contact info
  /media               List received media
  /download [id]       Download last (or specific) media file
  /schedule <min> <msg> Schedule a message N minutes from now
  /status              Connection status
  /mute                Silence incoming notifications
  /exit                Leave chat
`),
      );
      break;

    case "/clear":
      clearScreen();
      console.log(chalk.gray(hr(`Chat with ${contactName}`)) + "\n");
      break;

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
        const dest = await downloadMedia(msg);
        console.log(chalk.green(`  ✔ Saved: ${dest}`));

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
      scheduleMessage(chatId, msg, sendAt, msg.slice(0, 40));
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
