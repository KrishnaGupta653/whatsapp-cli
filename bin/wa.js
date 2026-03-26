#!/usr/bin/env node
/**
 * WhatsApp CLI v2 — Entry point
 */

import { program } from 'commander';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';

// Load .env if present
try {
  const { default: dotenv } = await import('dotenv');
  dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), '../.env') });
} catch (_) {}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf-8'));

program
  .name('wa')
  .description('🟢 WhatsApp CLI v2 — Elite terminal client with live chat, media, bot & automation')
  .version(pkg.version);

// ─── REPL ──────────────────────────────────────────────────────────────────────
program.command('repl')
  .description('Launch interactive REPL shell (default)')
  .option('--no-banner', 'Skip welcome banner')
  .option('--debug',     'Enable debug logging')
  .action(async (opts) => {
    if (opts.debug) process.env.WA_DEBUG = '1';
    const { startREPL } = await import('../src/ui/repl.js');
    await startREPL(opts);
  });

// ─── CHAT ──────────────────────────────────────────────────────────────────────
program.command('chat <contact>')
  .description('Open real-time live chat session')
  .option('-n, --name <name>',    'Override display name')
  .option('-l, --history <n>',    'History messages to load', '30')
  .action(async (contact, opts) => {
    const { startLiveChat } = await import('../src/ui/livechat.js');
    await startLiveChat(contact, { name: opts.name, historyLimit: parseInt(opts.history) });
  });

// ─── LIST ──────────────────────────────────────────────────────────────────────
program.command('list')
  .description('List recent chats')
  .option('-l, --limit <n>', 'Number of chats', '20')
  .option('--unread',        'Unread only')
  .action(async (opts) => {
    const { listChats } = await import('../src/commands/messaging.js');
    await listChats(opts);
    process.exit(0);
  });

// ─── SEND ──────────────────────────────────────────────────────────────────────
program.command('send <contact> <message>')
  .description('Send a text message')
  .option('-q, --quiet', 'Suppress output')
  .action(async (contact, message, opts) => {
    const { sendMessage } = await import('../src/commands/messaging.js');
    await sendMessage(contact, message, opts);
    process.exit(0);
  });

// ─── SENDFILE ─────────────────────────────────────────────────────────────────
program.command('sendfile <contact> <file> [caption]')
  .description('Send a media file or document')
  .action(async (contact, file, caption) => {
    const { sendMedia } = await import('../src/commands/messaging.js');
    await sendMedia(contact, file, caption);
    process.exit(0);
  });

// ─── READ ──────────────────────────────────────────────────────────────────────
program.command('read <contact>')
  .description('Read message history with a contact')
  .option('-l, --limit <n>', 'Messages to show', '30')
  .action(async (contact, opts) => {
    const { readMessages } = await import('../src/commands/messaging.js');
    await readMessages(contact, opts);
    process.exit(0);
  });

// ─── WATCH ─────────────────────────────────────────────────────────────────────
program.command('watch')
  .description('Stream all incoming messages globally')
  .option('--groups',          'Include group messages')
  .option('--filter <keyword>','Filter by keyword')
  .action(async (opts) => {
    const { watchMessages } = await import('../src/commands/watch.js');
    await watchMessages(opts);
  });

// ─── BOT ───────────────────────────────────────────────────────────────────────
program.command('bot')
  .description('Start the automation bot engine')
  .option('-c, --config <path>', 'Bot config path', './config/bot.json')
  .option('--hot-reload',        'Enable plugin hot reload')
  .action(async (opts) => {
    const { startBot } = await import('../src/bot/engine.js');
    await startBot(opts);
  });

// ─── STATUS ────────────────────────────────────────────────────────────────────
program.command('status')
  .description('Show connection status and session info')
  .action(async () => {
    const { showStatus } = await import('../src/commands/status.js');
    await showStatus();
    process.exit(0);
  });

// ─── LOGOUT ────────────────────────────────────────────────────────────────────
program.command('logout')
  .description('Safely logout and clear session')
  .option('-f, --force', 'No confirmation prompt')
  .action(async (opts) => {
    const { logout } = await import('../src/commands/status.js');
    await logout(opts);
  });

// Default: no subcommand → launch REPL
if (process.argv.length <= 2) process.argv.push('repl');

program.parse(process.argv);
