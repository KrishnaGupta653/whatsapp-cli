/**
 * src/commands/status.js  v2
 * Connection status, session info, logout with confirmation
 */

import chalk from 'chalk';
import readline from 'readline';
import fs from 'fs';
import { getOrCreateClient as _getOrCreateClient, getState, getClient, destroyClient } from '../core/client.js';
import { logger } from '../core/logger.js';
import { SessionStore } from '../storage/session.js';
import { createMessageStore } from '../storage/messages.js';
import { getAuthDir, getLogFilePath, getProfile } from '../core/paths.js';

const STATE_COLOR = {
  READY:        chalk.greenBright,
  CONNECTING:   chalk.yellow,
  QR:           chalk.cyan,
  RECONNECTING: chalk.yellow,
  DISCONNECTED: chalk.red,
};

function _emitJson(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

export async function showStatus(opts = {}) {
  const state      = getState();
  const sessionMeta = SessionStore.load();

  if (opts.json) {
    const readyAt = sessionMeta.readyAt;
    const uptimeSec =
      state === 'READY' && readyAt
        ? Math.floor((Date.now() - readyAt) / 1000)
        : 0;
    _emitJson({
      state,
      profile: getProfile(),
      authenticatedAt: sessionMeta.authenticatedAt ?? sessionMeta.readyAt ?? 0,
      uptime: uptimeSec,
    });
    return;
  }

  const colorFn    = STATE_COLOR[state] || chalk.gray;
  const store      = await createMessageStore();
  const dbStats    = await store.stats();
  await store.close();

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

  const sessionExists = fs.existsSync(getAuthDir());
  console.log(`  Session:  ${sessionExists ? chalk.green('Saved ✔') : chalk.red('None — scan QR to authenticate')}`);

  if (sessionMeta.readyAt) {
    const since = Math.floor((Date.now() - sessionMeta.readyAt) / 60000);
    console.log(`  Uptime:   ${chalk.dim(since + ' minutes')}`);
  }

  console.log(`\n  ${chalk.bold('─── Local Database ───')}`);
  console.log(`  Messages: ${chalk.white(dbStats.total)}`);
  console.log(`  Chats:    ${chalk.white(dbStats.chats)}`);

  const logFile = getLogFilePath();
  const logExists = fs.existsSync(logFile);
  if (logExists) {
    const logSize = (fs.statSync(logFile).size / 1024).toFixed(1);
    console.log(`\n  Logs:     ${chalk.dim(logFile)} (${logSize} KB)`);
  }

  console.log();
}

export async function logout(opts = {}) {
  const force = Boolean(opts.force);
  if (!force) {
    const yes = await _confirm(
      'Are you sure you want to log out? This will require re-scanning the QR code. (y/N) ',
    );
    if (!yes) {
      logger.info('Logout cancelled.');
      return;
    }
  }

  const client = getClient();
  if (client) {
    try {
      await client.logout();
    } catch (err) {
      logger.warn(`Logout error (continuing): ${err.message}`);
    }
  }

  await destroyClient();

  const authDir = getAuthDir();
  if (fs.existsSync(authDir)) {
    try {
      await new Promise((resolve, reject) => {
        fs.rm(authDir, { recursive: true, force: true }, (err) =>
          err ? reject(err) : resolve(),
        );
      });
    } catch (err) {
      logger.warn(`Could not remove session data: ${err.message}`);
    }
  }

  SessionStore.clear();
  logger.success("Logged out. Session cleared. Run 'wa' to log in again.");
}

function _confirm(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(chalk.yellow(question), (ans) => { rl.close(); resolve(ans.toLowerCase().startsWith('y')); });
  });
}
