/**
 * src/commands/status.js  v2
 * Connection status, session info, logout with confirmation
 */

import chalk from 'chalk';
import readline from 'readline';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getOrCreateClient, getState, getClient, destroyClient } from '../core/client.js';
import { logger } from '../core/logger.js';
import { SessionStore } from '../storage/session.js';
import { MessageStore } from '../storage/messages.js';

const __dirname   = path.dirname(fileURLToPath(import.meta.url));
const SESSION_DIR = path.join(__dirname, '../../.wwebjs_auth');
const LOG_FILE    = path.join(__dirname, '../../logs/wa-cli.log');

const STATE_COLOR = {
  READY:        chalk.greenBright,
  CONNECTING:   chalk.yellow,
  QR:           chalk.cyan,
  RECONNECTING: chalk.yellow,
  DISCONNECTED: chalk.red,
};

export async function showStatus() {
  const state      = getState();
  const colorFn    = STATE_COLOR[state] || chalk.gray;
  const sessionMeta = SessionStore.load();
  const store      = new MessageStore();
  const dbStats    = store.stats();
  store.close();

  console.log('\n' + chalk.bold('  ─── Connection Status ───\n'));
  console.log(`  State:    ${colorFn.bold(state)}`);

  const client = getClient();
  if (client && state === 'READY') {
    try {
      const info = await client.info;
      if (info) {
        console.log(`  Phone:    ${chalk.white(info.wid?.user || 'unknown')}`);
        console.log(`  Name:     ${chalk.white(info.pushname || 'unknown')}`);
        console.log(`  Platform: ${chalk.white(info.platform || 'unknown')}`);
        console.log(`  Battery:  ${chalk.white(info.battery != null ? `${info.battery}%${info.plugged ? ' 🔌' : ''}` : 'N/A')}`);
      }
    } catch (_) {}
  }

  const sessionExists = fs.existsSync(SESSION_DIR);
  console.log(`  Session:  ${sessionExists ? chalk.green('Saved ✔') : chalk.red('None — scan QR to authenticate')}`);

  if (sessionMeta.readyAt) {
    const since = Math.floor((Date.now() - sessionMeta.readyAt) / 60000);
    console.log(`  Uptime:   ${chalk.dim(since + ' minutes')}`);
  }

  console.log(`\n  ${chalk.bold('─── Local Database ───')}`);
  console.log(`  Messages: ${chalk.white(dbStats.total)}`);
  console.log(`  Chats:    ${chalk.white(dbStats.chats)}`);

  const logExists = fs.existsSync(LOG_FILE);
  if (logExists) {
    const logSize = (fs.statSync(LOG_FILE).size / 1024).toFixed(1);
    console.log(`\n  Logs:     ${chalk.dim(LOG_FILE)} (${logSize} KB)`);
  }

  console.log();
}

export async function logout(opts = {}) {
  if (!opts.force) {
    const yes = await _confirm('⚠  Logout will require re-scanning QR. Continue? (y/N) ');
    if (!yes) { logger.info('Logout cancelled.'); return; }
  }

  const client = getClient();
  if (client) {
    try { await client.logout(); logger.success('Logged out from WhatsApp Web.'); }
    catch (err) { logger.warn(`Logout error (continuing): ${err.message}`); }
  }

  if (fs.existsSync(SESSION_DIR)) {
    fs.rmSync(SESSION_DIR, { recursive: true, force: true });
    logger.success('Session data cleared.');
  }
  SessionStore.clear();
  await destroyClient();
  logger.success('Logout complete. Re-run to scan a new QR code.');
  process.exit(0);
}

function _confirm(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(chalk.yellow(question), (ans) => { rl.close(); resolve(ans.toLowerCase().startsWith('y')); });
  });
}
