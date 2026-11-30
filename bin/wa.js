#!/usr/bin/env node
/**
 * WhatsApp CLI v3 — Entry point
 */

import chalk from 'chalk';
import { program, Option } from 'commander';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
import { setProfileFromEnv } from '../src/core/paths.js';

// Suppress noisy console.info from libsignal (Signal encryption internals)
const _origConsoleInfo = console.info;
console.info = (...args) => {
  if (typeof args[0] === 'string' && args[0].startsWith('Closing session')) return;
  _origConsoleInfo(...args);
};

/** NO_COLOR + CLI flags — checked after dotenv so .env can set NO_COLOR. */
function shouldDisableAnsi() {
  const nc = process.env.NO_COLOR;
  if (nc !== undefined && nc !== '') return true;
  const argv = process.argv;
  return argv.includes('--no-ansi') || argv.includes('--plain');
}

// Load .env if present
try {
  const { default: dotenv } = await import('dotenv');
  dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), '../.env') });
} catch (_) {}

if (process.argv.some((a) => a === '--verbose' || a === '-v')) {
  process.env.WA_VERBOSE = '1';
}

if (shouldDisableAnsi()) chalk.level = 0;

/** Machine-readable JSON on stdout; plain log lines on stderr (see logger.js). */
function enableJsonCliMode() {
  process.env.WA_CLI_JSON = '1';
  chalk.level = 0;
}

async function _flushAndExit(code) {
  try {
    const { destroyClient } = await import('../src/core/client.js');
    await destroyClient();
  } catch (err) {
    console.error(`Shutdown warning: ${err.message}`);
  }
  try {
    const { SessionStore } = await import('../src/storage/session.js');
    await SessionStore.flush();
  } catch (err) {
    console.error(`Session metadata flush failed: ${err.message}`);
  }
  process.exit(code);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf-8'));

program
  .name('wa')
  .description('WhatsApp CLI v3 — terminal client with live chat, media, bot & automation')
  .version(pkg.version, '-V, --version')
  .option('--profile <name>', 'Session profile (separate auth under .wa_auth/<name>, data under data/<name>)')
  .option('-v, --verbose', 'Verbose debug logging (same as WA_DEBUG=1)')
  .option('--no-ansi', 'Disable color and style output')
  .option('--plain', 'Disable color and style output (alias for --no-ansi)');

program.hook('preAction', (thisCommand) => {
  const root =
    thisCommand.parent && typeof thisCommand.parent.opts === 'function'
      ? thisCommand.parent
      : program;
  let rootOpts = {};
  try {
    rootOpts = root.opts();
  } catch (_) {
    try {
      rootOpts = program.opts();
    } catch (_) {}
  }
  let cmdOpts = {};
  try {
    if (typeof thisCommand.opts === 'function') cmdOpts = thisCommand.opts();
  } catch (_) {}
  const verbose = rootOpts.verbose || cmdOpts.verbose;
  const profile = rootOpts.profile || cmdOpts.profile;
  if (verbose) process.env.WA_VERBOSE = '1';
  if (profile) {
    try {
      setProfileFromEnv(profile);
    } catch (e) {
      console.error(e.message);
      process.exit(1);
    }
  }
});

// ─── REPL ──────────────────────────────────────────────────────────────────────
program.command('repl')
  .description('Launch interactive REPL shell (default)')
  .option('--no-banner', 'Skip welcome banner')
  .option('--debug',     'Enable debug logging')
  .action(async (opts) => {
    try {
      if (opts.debug) process.env.WA_DEBUG = '1';
      const { startREPL } = await import('../src/ui/repl.js');
      await startREPL(opts);
    } catch (err) {
      console.error(`REPL error: ${err.message}`);
      await _flushAndExit(1);
    }
  });

// ─── CHAT ──────────────────────────────────────────────────────────────────────
program.command('chat <contact>')
  .description('Open real-time live chat session')
  .option('-n, --name <name>',    'Override display name')
  .option('-l, --history <n>',    'History messages to load', '30')
  .option('--no-read',            'Do not mark chat as read (no read receipts)')
  .action(async (contact, opts) => {
    try {
      const { startLiveChat } = await import('../src/ui/livechat.js');
      await startLiveChat(contact, {
        name: opts.name,
        historyLimit: parseInt(opts.history),
        noRead: opts.read === false,
      });
    } catch (err) {
      console.error(`Chat error: ${err.message}`);
      await _flushAndExit(1);
    }
  });

// ─── LIST ──────────────────────────────────────────────────────────────────────
program.command('list')
  .description('List recent chats')
  .option('-l, --limit <n>', 'Number of chats', '20')
  .option('--unread',        'Unread only')
  .option('--refresh',       'Connect and sync before listing cached chats')
  .option('--json',          'Print JSON array to stdout (no ANSI)')
  .action(async (opts) => {
    try {
      if (opts.json) enableJsonCliMode();
      const { listChats } = await import('../src/commands/messaging.js');
      await listChats(opts);
      await _flushAndExit(0);
    } catch (err) {
      console.error(`List error: ${err.message}`);
      await _flushAndExit(1);
    }
  });

// ─── SEND ──────────────────────────────────────────────────────────────────────
program.command('send <contact> <message>')
  .description('Send a text message')
  .option('-q, --quiet', 'Suppress output')
  .option('--dry-run', 'Resolve contact and validate message but do not send')
  .action(async (contact, message, opts) => {
    try {
      const { sendMessage } = await import('../src/commands/messaging.js');
      await sendMessage(contact, message, opts);
      await _flushAndExit(0);
    } catch (err) {
      console.error(`Send error: ${err.message}`);
      await _flushAndExit(1);
    }
  });

// ─── SENDFILE ─────────────────────────────────────────────────────────────────
program.command('sendfile <contact> <file> [caption]')
  .description('Send a media file or document')
  .action(async (contact, file, caption) => {
    try {
      const { sendMedia } = await import('../src/commands/messaging.js');
      await sendMedia(contact, file, caption);
      await _flushAndExit(0);
    } catch (err) {
      console.error(`Send file error: ${err.message}`);
      await _flushAndExit(1);
    }
  });

// ─── READ ──────────────────────────────────────────────────────────────────────
program.command('read <contact>')
  .description('Read message history with a contact')
  .option('-l, --limit <n>', 'Messages to show', '30')
  .option('--no-read', 'Do not mark chat as read (no read receipts)')
  .option('--refresh', 'Connect and sync before reading cached messages')
  .option('--json', 'Print JSON array to stdout (no ANSI)')
  .action(async (contact, opts) => {
    try {
      if (opts.json) enableJsonCliMode();
      const { readMessages } = await import('../src/commands/messaging.js');
      await readMessages(contact, {
        limit: opts.limit,
        noRead: opts.read === false,
        json: opts.json,
        refresh: opts.refresh,
      });
      await _flushAndExit(0);
    } catch (err) {
      console.error(`Read error: ${err.message}`);
      await _flushAndExit(1);
    }
  });

// ─── PROFILES ────────────────────────────────────────────────────────────────
program.command('profiles')
  .description('List session profiles (auth/data dirs) and last-connected hint')
  .action(async () => {
    try {
      const { listProfiles } = await import('../src/commands/profiles.js');
      await listProfiles();
      await _flushAndExit(0);
    } catch (err) {
      console.error(`Profiles error: ${err.message}`);
      await _flushAndExit(1);
    }
  });

// ─── CONTACTS ────────────────────────────────────────────────────────────────
program.command('contacts')
  .description('List or search address-book contacts')
  .option('-s, --search <query>', 'Case-insensitive substring on name or number')
  .option('-l, --limit <n>', 'Max contacts to show', '30')
  .option('--refresh', 'Connect and sync before listing cached contacts')
  .option('--json', 'Print JSON array to stdout (no ANSI)')
  .action(async (opts) => {
    try {
      if (opts.json) enableJsonCliMode();
      const { listContacts } = await import('../src/commands/contacts.js');
      await listContacts({
        search: opts.search,
        limit: opts.limit,
        noAnsi: chalk.level === 0,
        json: opts.json,
        refresh: opts.refresh,
      });
      await _flushAndExit(0);
    } catch (err) {
      console.error(`Contacts error: ${err.message}`);
      await _flushAndExit(1);
    }
  });

// ─── WATCH ─────────────────────────────────────────────────────────────────────
program.command('watch')
  .description('Stream all incoming messages globally')
  .option('--groups',          'Include group messages')
  .option('--filter <keyword>','Filter by keyword')
  .action(async (opts) => {
    try {
      const { watchMessages } = await import('../src/commands/watch.js');
      await watchMessages(opts);
    } catch (err) {
      console.error(`Watch error: ${err.message}`);
      await _flushAndExit(1);
    }
  });

// ─── BOT ───────────────────────────────────────────────────────────────────────
program.command('bot')
  .description('Start the automation bot engine')
  .option('-c, --config <path>', 'Bot config path', './config/bot.json')
  .option('--hot-reload',        'Enable plugin hot reload')
  .option('--dry-run',           'Log sends only; do not deliver messages')
  .action(async (opts) => {
    try {
      const { startBot } = await import('../src/bot/engine.js');
      await startBot(opts);
    } catch (err) {
      console.error(`Bot error: ${err.message}`);
      await _flushAndExit(1);
    }
  });

// ─── STATUS ────────────────────────────────────────────────────────────────────
program.command('status')
  .description('Show connection status and session info')
  .option('--refresh', 'Connect and wait for WhatsApp sync before reporting')
  .option('--json', 'Print JSON object to stdout (no ANSI)')
  .action(async (opts) => {
    try {
      if (opts.json) enableJsonCliMode();
      const { showStatus } = await import('../src/commands/status.js');
      await showStatus(opts);
      await _flushAndExit(0);
    } catch (err) {
      console.error(`Status error: ${err.message}`);
      await _flushAndExit(1);
    }
  });

// ─── DOCTOR ────────────────────────────────────────────────────────────────────
program.command('doctor')
  .description('Check local setup, profile directories, and terminal support')
  .option('--json', 'Print one JSON diagnostic object to stdout (no ANSI)')
  .action(async (opts) => {
    try {
      if (opts.json) enableJsonCliMode();
      const { runDoctor } = await import('../src/commands/doctor.js');
      const ok = await runDoctor(opts);
      await _flushAndExit(ok ? 0 : 1);
    } catch (err) {
      console.error(`Doctor error: ${err.message}`);
      await _flushAndExit(1);
    }
  });

// ─── LOGOUT ────────────────────────────────────────────────────────────────────
program.command('logout')
  .description('Safely logout and clear session')
  .option('-f, --force', 'No confirmation prompt')
  .action(async (opts) => {
    try {
      const { logout } = await import('../src/commands/status.js');
      await logout(opts);
      await _flushAndExit(0);
    } catch (err) {
      console.error(`Logout error: ${err.message}`);
      await _flushAndExit(1);
    }
  });

for (const cmd of program.commands) {
  cmd
    .addOption(new Option('--no-ansi', 'Disable color and style output').hideHelp())
    .addOption(new Option('--plain', 'Alias for --no-ansi').hideHelp());
}

// Default: no subcommand → launch REPL
if (process.argv.length <= 2) process.argv.push('repl');

program.parse(process.argv);
