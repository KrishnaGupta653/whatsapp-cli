/**
 * src/ui/repl.js  v2
 * Interactive REPL shell — fixed _activeRL leak, media-aware notifications,
 * unified command dispatch, tab completion, autocomplete suggestions
 */

import readline from "readline";
import chalk from "chalk";
import dayjs from "dayjs";
import { getOrCreateClient } from "../core/client.js";
import { bus, EV } from "../core/events.js";
import { logger, setSilent } from "../core/logger.js";
import {
  getTerminalWarning,
  clearScreen,
  termWidth,
} from "../core/terminal.js";
import {
  listChats,
  sendMessage,
  readMessages,
  sendMedia,
} from "../commands/messaging.js";
import { startLiveChat } from "./livechat.js";
import { watchMessages } from "../commands/watch.js";
import { startBot } from "../bot/engine.js";
import { showStatus, logout } from "../commands/status.js";
import {
  scheduleMessage,
  listScheduled,
  cancelScheduled,
} from "../automation/scheduler.js";
import { startScheduler } from "../automation/scheduler.js";
import { getTypeMeta } from "../media/renderer.js";

const VERSION = "2.0.0";

const BANNER = `
${chalk.green("╔══════════════════════════════════════════════╗")}
${chalk.green("║")}  ${chalk.bold.greenBright("WhatsApp CLI")}  ${chalk.gray(`v${VERSION}`)}  ${chalk.dim("Elite Edition")}      ${chalk.green("║")}
${chalk.green("║")}  ${chalk.dim("Terminal-native WhatsApp + Automation")}    ${chalk.green("║")}
${chalk.green("║")}  ${chalk.dim("Type")} ${chalk.cyan("help")} ${chalk.dim("to see all commands")}          ${chalk.green("║")}
${chalk.green("╚══════════════════════════════════════════════╝")}
`;

const HELP = `
${chalk.bold("  ─── Messaging ───")}
  ${chalk.cyan("list")} ${chalk.gray("[--unread] [--limit n]")}          List recent chats
  ${chalk.cyan("chat")} ${chalk.gray("<contact>")}                        Open live chat (real-time)
  ${chalk.cyan("send")} ${chalk.gray("<contact> <message>")}              Send a message
  ${chalk.cyan("sendfile")} ${chalk.gray("<contact> <file> [caption]")}   Send media/document
  ${chalk.cyan("read")} ${chalk.gray("<contact> [--limit n]")}            Read message history

${chalk.bold("  ─── Monitoring ───")}
  ${chalk.cyan("watch")} ${chalk.gray("[--groups] [--filter <kw>]")}      Stream all messages live
  ${chalk.cyan("status")}                                   Connection & session info

${chalk.bold("  ─── Automation ───")}
  ${chalk.cyan("bot")} ${chalk.gray("[--config path] [--hot-reload]")}    Start bot engine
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
    logger.error(`Connection failed: ${err.message}`);
    process.exit(1);
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: chalk.greenBright("wa❯ "),
    completer: _completer,
  });

  let _active = rl;

  // Incoming notification in REPL — media-aware
  bus.on(EV.MSG_INCOMING, (msg) => {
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
  });

  rl.prompt();

  rl.on("line", async (line) => {
    const input = line.trim();
    if (!input) {
      rl.prompt();
      return;
    }
    try {
      await _dispatch(input, client, rl, (v) => {
        _active = v;
      });
    } catch (err) {
      logger.error(err.message);
    }
    if (_active === rl) rl.prompt();
  });

  rl.on("close", () => {
    console.log(chalk.dim("\n  Goodbye! 👋"));
    process.exit(0);
  });

  rl.on("SIGINT", () => rl.close());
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
      await listChats({ limit, unread });
      break;
    }

    case "chat": {
      if (!rest[0]) {
        logger.warn("Usage: chat <contact>");
        break;
      }
      rl.pause();
      setActive(null);
      await startLiveChat(rest[0], {});
      setActive(rl);
      rl.resume();
      rl.prompt();
      break;
    }

    case "send": {
      if (rest.length < 2) {
        logger.warn("Usage: send <contact> <message>");
        break;
      }
      await sendMessage(
        rest[0],
        rest
          .slice(1)
          .join(" ")
          .replace(/^["']|["']$/g, ""),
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
      if (!rest[0]) {
        logger.warn("Usage: read <contact> [--limit n]");
        break;
      }
      await readMessages(rest[0], { limit: _flag(rest, "--limit", "30") });
      break;
    }

    case "watch": {
      rl.pause();
      setActive(null);
      await watchMessages({
        groups: rest.includes("--groups"),
        filter: _flag(rest, "--filter", null),
      });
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
      });
      setActive(rl);
      rl.resume();
      break;
    }

    case "status":
      await showStatus();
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
      const chatId = rest[0].includes("@")
        ? rest[0]
        : `${rest[0].replace(/\D/g, "")}@c.us`;
      const msg = rest.slice(2).join(" ");
      scheduleMessage(chatId, msg, Date.now() + mins * 60_000);
      break;
    }

    case "scheduled": {
      const pending = listScheduled();
      if (!pending.length) {
        logger.info("No scheduled messages.");
        break;
      }
      console.log(chalk.bold(`\n  Scheduled Messages (${pending.length})\n`));
      for (const t of pending) {
        const eta = dayjs(t.sendAt).format("MMM D HH:mm");
        console.log(
          `  ${chalk.gray(t.id.slice(-8))}  ${chalk.cyan(eta)}  ${chalk.white(t.chatId.split("@")[0].padEnd(14))}  ${t.message.slice(0, 40)}`,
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
      const ok = cancelScheduled(rest[0]);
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

// ─── Quoted-string aware parser ────────────────────────────────────────────────
function _parseInput(input) {
  const parts = [];
  let cur = "",
    inQ = false,
    qch = "";
  for (const ch of input) {
    if (!inQ && (ch === '"' || ch === "'")) {
      inQ = true;
      qch = ch;
    } else if (inQ && ch === qch) {
      inQ = false;
      qch = "";
    } else if (!inQ && ch === " ") {
      if (cur) {
        parts.push(cur);
        cur = "";
      }
    } else cur += ch;
  }
  if (cur) parts.push(cur);
  return parts;
}

function _flag(args, flag, def) {
  const i = args.indexOf(flag);
  return i === -1 ? def : args[i + 1] || def;
}

// ─── Tab completion ────────────────────────────────────────────────────────────
const CMDS = [
  "list",
  "chat",
  "send",
  "sendfile",
  "read",
  "watch",
  "bot",
  "status",
  "logout",
  "schedule",
  "scheduled",
  "cancel",
  "help",
  "clear",
  "exit",
  "quit",
];

function _completer(line) {
  const hits = CMDS.filter((c) => c.startsWith(line.toLowerCase()));
  return [hits.length ? hits : CMDS, line];
}
