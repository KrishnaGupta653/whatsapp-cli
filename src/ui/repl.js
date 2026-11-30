/**
 * src/ui/repl.js  v3
 * Interactive REPL shell — fixed _activeRL leak, media-aware notifications,
 * unified command dispatch, tab completion, autocomplete suggestions
 */

import readline from "readline";
import chalk from "chalk";
import dayjs from "dayjs";
import { getOrCreateClient, resolveContact, destroyClient } from "../core/client.js";
import { bus, EV, registerShutdownHandler } from "../core/events.js";
import { logger, setSilent as _setSilent } from "../core/logger.js";
import {
  getTerminalWarning,
  clearScreen,
  termWidth as _termWidth,
} from "../core/terminal.js";
import {
  listChats,
  sendMessage,
  readMessages,
  sendMedia,
  deleteMessageCommand,
} from "../commands/messaging.js";
import { listContacts, normalizeContactsLimit } from "../commands/contacts.js";
import { startLiveChat } from "./livechat.js";
import { watchMessages } from "../commands/watch.js";
import { startBot } from "../bot/engine.js";
import { showStatus, logout } from "../commands/status.js";
import { runDoctor } from "../commands/doctor.js";
import {
  getReplHistoryPath,
  loadReplHistory,
  REPL_HISTORY_LIMIT,
  saveReplHistory,
} from "./history.js";
import {
  scheduleMessage,
  listScheduled,
  cancelScheduled,
  startScheduler,
  stopScheduler,
} from "../automation/scheduler.js";
import { getTypeMeta } from "../media/renderer.js";

// ─── Input validator for REPL ──────────────────────────────────────────────────
function validateInput(input) {
  if (typeof input !== "string") return "";
  
  // Length validation - prevent extremely long inputs
  if (input.length > 100 * 1024) { // 100KB limit
    throw new Error("Input too long (max 100KB)");
  }
  
  // Unicode validation - remove dangerous Unicode characters
  // Remove RTL markers, zero-width chars, and other potentially problematic Unicode
  const cleaned = input
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F]/g, '') // Zero-width and RTL chars
    .replace(/[\uFEFF]/g, '') // Byte order mark
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ''); // Control characters
  
  return cleaned.slice(0, 10240); // 10KB limit for REPL commands
}

const VERSION = "3.0.0";

const BANNER = `
${chalk.green("╔══════════════════════════════════════════════╗")}
${chalk.green("║")}  ${chalk.bold.greenBright("WhatsApp CLI")}  ${chalk.gray(`v${VERSION}`)}  ${chalk.dim("Elite Edition")}      ${chalk.green("║")}
${chalk.green("║")}  ${chalk.dim("Terminal-native WhatsApp + Automation")}    ${chalk.green("║")}
${chalk.green("║")}  ${chalk.dim("Type")} ${chalk.cyan("help")} ${chalk.dim("to see all commands")}          ${chalk.green("║")}
${chalk.green("╚══════════════════════════════════════════════╝")}
`;

const HELP = `
${chalk.bold("  ─── Messaging ───")}
  ${chalk.cyan("list")} ${chalk.gray("[--unread] [--limit n] [--refresh]")}  List recent chats
  ${chalk.cyan("chat")} ${chalk.gray("<contact> [--no-read]")}              Open live chat (real-time)
  ${chalk.cyan("send")} ${chalk.gray("<contact> <message>")}              Send a message
  ${chalk.cyan("sendfile")} ${chalk.gray("<contact> <file> [caption]")}   Send media/document
  ${chalk.cyan("read")} ${chalk.gray("<contact> [--limit n] [--no-read] [--refresh]")}  Read message history (shows message ids)
  ${chalk.cyan("delete")} ${chalk.gray("<contact> <message-id>")}        Delete for everyone (from read id)
  ${chalk.cyan("contacts")} ${chalk.gray("[--search <q>] [--limit n] [--refresh]")}   List / search contacts

${chalk.bold("  ─── Monitoring ───")}
  ${chalk.cyan("watch")} ${chalk.gray("[--groups] [--filter <kw>]")}      Stream all messages live
  ${chalk.cyan("status")} ${chalk.gray("[--refresh]")}                     Connection & session info
  ${chalk.cyan("doctor")}                                      Local setup diagnostics

${chalk.bold("  ─── Automation ───")}
  ${chalk.cyan("bot")} ${chalk.gray("[--config path] [--hot-reload] [--dry-run]")}    Start bot engine
  ${chalk.cyan("schedule")} ${chalk.gray("<contact> <min> <message>")}    Schedule a message
  ${chalk.cyan("scheduled")}                                List pending scheduled msgs
  ${chalk.cyan("cancel")} ${chalk.gray("<id>")}                            Cancel a scheduled message

${chalk.bold("  ─── System ───")}
  ${chalk.cyan("logout")} ${chalk.gray("[-f]")}                           Logout and clear session
  ${chalk.cyan("clear")}                                    Clear screen
  ${chalk.cyan("help")}                                     Show this help
  ${chalk.cyan("exit")} ${chalk.gray("/ quit / Ctrl+D")}                  Exit

${chalk.dim("  Examples:")}
  ${chalk.gray("wa> chat 919876543210")}
  ${chalk.gray('wa> send John "Hey, are you free?"')}
  ${chalk.gray('wa> sendfile John ./photo.jpg "check this out"')}
  ${chalk.gray('wa> schedule John 30 "Reminder: call at 3pm"')}
  ${chalk.gray("wa> delete John true_1234567890@c.us_3EB0ABCDEF")}
  ${chalk.gray('wa> watch --groups --filter "urgent"')}
`;

export async function startREPL(opts = {}) {
  if (opts.banner !== false) console.log(BANNER);

  const warn = getTerminalWarning();
  if (warn) console.log(chalk.yellow(warn) + "\n");

  // Start scheduler in background
  startScheduler();

  // Boot WhatsApp
  process.stdout.write(chalk.dim("  Connecting to WhatsApp"));
  const dots = setInterval(() => process.stdout.write(chalk.dim(".")), 700);
  let client;
  try {
    client = await getOrCreateClient();
    clearInterval(dots);
    process.stdout.write("\n");
    logger.success("Connected — ready.");
  } catch (err) {
    clearInterval(dots);
    process.stdout.write("\n");
    stopScheduler();
    logger.error(`Connection failed: ${err.message}`);
    throw new Error(`REPL connection failed: ${err.message}`);
  }

  const historyPath = getReplHistoryPath();
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: chalk.greenBright("wa❯ "),
    completer: _completer,
    history: loadReplHistory({ historyPath }),
    historySize: REPL_HISTORY_LIMIT,
    removeHistoryDuplicates: true,
  });

  let _active = rl;
  let disposeShutdown = () => {};

  // Incoming notification in REPL — media-aware
  const incomingHandler = (msg) => {
    if (msg.fromMe || !_active) return;

    readline.clearLine(process.stdout, 0);
    readline.cursorTo(process.stdout, 0);

    if (msg.hasMedia || (msg.type && msg.type !== "chat")) {
      const meta = getTypeMeta(msg.type);
      console.log(
        chalk.yellow(
          `\n  🔔 ${chalk.bold(msg.senderName)}: ${meta.icon}${meta.label}`,
        ),
      );
    } else {
      const preview = msg.body.slice(0, 60) + (msg.body.length > 60 ? "…" : "");
      console.log(
        chalk.yellow(
          `\n  🔔 ${chalk.bold(msg.senderName)}: ${chalk.white(preview)}`,
        ),
      );
    }
    _active.prompt(true);
  };
  bus.on(EV.MSG_INCOMING, incomingHandler);

  rl.prompt();

  rl.on("line", async (line) => {
    try {
      const input = validateInput(line).trim();
      if (!input) {
        rl.prompt();
        return;
      }
      
      await _dispatch(input, client, rl, (v) => {
        _active = v;
      });
    } catch (err) {
      logger.error(err.message);
    }
    if (_active === rl) rl.prompt();
  });

  rl.on("close", () => {
    if (!saveReplHistory(rl.history, { historyPath })) {
      logger.debug("Could not save REPL command history.");
    }
    disposeShutdown();
    bus.off(EV.MSG_INCOMING, incomingHandler);
    stopScheduler();
    console.log(chalk.dim("\n  Goodbye! 👋"));
    // Let the caller handle process exit
  });

  rl.on("SIGINT", () => rl.close());

  disposeShutdown = registerShutdownHandler(async (signal) => {
    if (signal === "SIGTERM") {
      console.log(chalk.dim("\n  Received SIGTERM, shutting down gracefully..."));
    }
    try {
      await destroyClient();
    } catch (err) {
      logger.debug(`Error during client cleanup: ${err.message}`);
    }
    stopScheduler();
    rl.close();
  });
}

// ─── Command dispatcher ────────────────────────────────────────────────────────
async function _dispatch(input, client, rl, setActive) {
  const parts = _parseInput(input);
  if (!parts.length) return;
  const [cmd, ...rest] = parts;

  switch (cmd.toLowerCase()) {
    case "help":
    case "?":
      console.log(HELP);
      break;

    case "list": {
      const limit = _flag(rest, "--limit", "20");
      const unread = rest.includes("--unread");
      await listChats({ limit, unread, refresh: rest.includes("--refresh") });
      break;
    }

    case "chat": {
      const chatNoRead = rest.includes("--no-read");
      const chatArgs = rest.filter((t) => t !== "--no-read");
      if (!chatArgs[0]) {
        logger.warn("Usage: chat <contact> [--no-read]");
        break;
      }
      if (chatArgs.length > 1) {
        logger.warn(
          "Use chat <contact>; quote contact names that contain spaces.",
        );
        break;
      }
      rl.pause();
      setActive(null);
      try {
        await startLiveChat(chatArgs[0], { noRead: chatNoRead });
      } finally {
        startScheduler();
        setActive(rl);
        rl.resume();
        rl.prompt();
      }
      break;
    }

    case "send": {
      if (rest.length < 2) {
        logger.warn("Usage: send <contact> <message>");
        break;
      }
      await sendMessage(
        rest[0],
        rest.slice(1).join(" ")
      );
      break;
    }

    case "sendfile": {
      if (rest.length < 2) {
        logger.warn("Usage: sendfile <contact> <file> [caption]");
        break;
      }
      await sendMedia(rest[0], rest[1], rest.slice(2).join(" ") || undefined);
      break;
    }

    case "read": {
      const readNoRead = rest.includes("--no-read");
      const readRefresh = rest.includes("--refresh");
      const readArgs = rest.filter(
        (t) => t !== "--no-read" && t !== "--refresh",
      );
      if (!readArgs[0]) {
        logger.warn("Usage: read <contact> [--limit n] [--no-read] [--refresh]");
        break;
      }
      await readMessages(readArgs[0], {
        limit: _flag(readArgs, "--limit", "30"),
        noRead: readNoRead,
        refresh: readRefresh,
      });
      break;
    }

    case "delete": {
      if (rest.length < 2) {
        logger.warn("Usage: delete <contact> <message-id>");
        break;
      }
      const msgId = rest[rest.length - 1];
      const contactQuery = rest.slice(0, -1).join(" ");
      await deleteMessageCommand(client, rl, contactQuery, msgId);
      break;
    }

    case "contacts": {
      const search = _searchQuery(rest);
      const limit = normalizeContactsLimit(_flag(rest, "--limit", "30"));
      await listContacts({
        search,
        limit,
        noAnsi: chalk.level === 0,
        refresh: rest.includes("--refresh"),
      });
      break;
    }

    case "watch": {
      rl.pause();
      setActive(null);
      await watchMessages({
        groups: rest.includes("--groups"),
        filter: _flag(rest, "--filter", null),
      });
      startScheduler();
      setActive(rl);
      rl.resume();
      break;
    }

    case "bot": {
      rl.pause();
      setActive(null);
      await startBot({
        config: _flag(rest, "--config", "./config/bot.json"),
        hotReload: rest.includes("--hot-reload"),
        dryRun: rest.includes("--dry-run"),
      });
      startScheduler();
      setActive(rl);
      rl.resume();
      break;
    }

    case "status":
      await showStatus({ refresh: rest.includes("--refresh") });
      break;

    case "doctor":
      await runDoctor();
      break;

    case "logout": {
      await logout({ force: rest.includes("-f") || rest.includes("--force") });
      break;
    }

    case "schedule": {
      if (rest.length < 3) {
        logger.warn("Usage: schedule <contact> <minutes> <message>");
        break;
      }
      const mins = parseInt(rest[1]);
      if (isNaN(mins) || mins < 1) {
        logger.warn("Minutes must be a positive integer");
        break;
      }
      try {
        const chatId = await resolveContact(client, rest[0]);
        const msg = rest.slice(2).join(" ");
        await scheduleMessage(chatId, msg, Date.now() + mins * 60_000);
      } catch (err) {
        logger.error(`Cannot resolve contact "${rest[0]}": ${err.message}`);
      }
      break;
    }

    case "scheduled": {
      const scheduled = listScheduled({ includeFailed: true });
      if (!scheduled.length) {
        logger.info("No scheduled messages.");
        break;
      }
      console.log(chalk.bold(`\n  Scheduled Messages (${scheduled.length})\n`));
      for (const t of scheduled) {
        const eta = dayjs(t.sendAt).format("MMM D HH:mm");
        const status = String(t.failedAt ? "failed" : "pending").padEnd(7);
        console.log(
          `  ${chalk.gray(t.id.slice(-8))}  ${chalk.cyan(eta)}  ${t.failedAt ? chalk.red(status) : chalk.dim(status)}  ${chalk.white(t.chatId.split("@")[0].padEnd(14))}  ${t.message.slice(0, 40)}`,
        );
      }
      console.log();
      break;
    }

    case "cancel": {
      if (!rest[0]) {
        logger.warn("Usage: cancel <task-id>");
        break;
      }
      const ok = await cancelScheduled(rest[0]);
      ok ? logger.success("Cancelled.") : logger.warn("Task not found.");
      break;
    }

    case "clear":
      clearScreen();
      break;

    case "exit":
    case "quit":
    case "q":
      rl.close();
      break;

    default:
      logger.warn(
        `Unknown command: "${cmd}". Type help for available commands.`,
      );
  }
}

// ─── Quoted-string aware parser (supports \" in "..." and \' in '...') ────────
export function _parseInput(input) {
  const parts = [];
  let cur = "";
  let inQ = false;
  let qch = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (!inQ && (ch === '"' || ch === "'")) {
      inQ = true;
      qch = ch;
    } else if (inQ && ch === "\\" && i + 1 < input.length) {
      const next = input[i + 1];
      if (qch === '"' && next === '"') {
        cur += '"';
        i++;
      } else if (qch === "'" && next === "'") {
        cur += "'";
        i++;
      } else {
        cur += ch;
      }
    } else if (inQ && ch === qch) {
      inQ = false;
      qch = "";
    } else if (!inQ && ch === " ") {
      if (cur) {
        parts.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

function _flag(args, flag, def) {
  const i = args.indexOf(flag);
  return i === -1 ? def : args[i + 1] || def;
}

/** All tokens after --search until the next `--flag` (supports multi-word queries). */
function _searchQuery(args) {
  const i = args.indexOf("--search");
  if (i === -1) return "";
  const parts = [];
  for (let j = i + 1; j < args.length; j++) {
    if (args[j].startsWith("--")) break;
    parts.push(args[j]);
  }
  return parts.join(" ");
}

// ─── Tab completion ────────────────────────────────────────────────────────────
const CMDS = [
  "list",
  "chat",
  "send",
  "sendfile",
  "read",
  "delete",
  "contacts",
  "watch",
  "bot",
  "status",
  "doctor",
  "logout",
  "schedule",
  "scheduled",
  "cancel",
  "help",
  "clear",
  "exit",
  "quit",
];

// Command flags for context-aware completion
const CMD_FLAGS = {
  list: ["--limit", "--unread", "--refresh"],
  chat: ["--name", "--history", "--no-read"],
  read: ["--limit", "--no-read", "--refresh"],
  contacts: ["--search", "--limit", "--refresh"],
  status: ["--refresh"],
  watch: ["--groups", "--filter"],
  bot: ["--config", "--hot-reload"],
  logout: ["--force"],
};

function _completer(line) {
  const trimmed = line.trim();
  const parts = trimmed.split(/\s+/);
  
  if (parts.length === 0 || (parts.length === 1 && !trimmed.endsWith(' '))) {
    // Complete command names
    const hits = CMDS.filter((c) => c.startsWith(trimmed.toLowerCase()));
    return [hits.length ? hits : CMDS, trimmed];
  }
  
  // Context-aware completion for flags
  const cmd = parts[0].toLowerCase();
  const currentArg = parts[parts.length - 1];
  
  if (CMD_FLAGS[cmd] && currentArg.startsWith('--')) {
    // Complete flags for the current command
    const flags = CMD_FLAGS[cmd].filter(flag => 
      flag.toLowerCase().startsWith(currentArg.toLowerCase())
    );
    return [flags, currentArg];
  }
  
  if (CMD_FLAGS[cmd] && trimmed.endsWith(' ')) {
    // Show available flags when user types space after command
    return [CMD_FLAGS[cmd], ''];
  }
  
  // No completion available
  return [[], line];
}
