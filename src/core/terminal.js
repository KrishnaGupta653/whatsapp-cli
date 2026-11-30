/**
 * src/core/terminal.js  v3
 * Cross-platform terminal utilities — Windows CMD, PowerShell, WSL, macOS, Linux
 */

import os from 'os';
import readline from 'readline';

export const IS_WINDOWS  = process.platform === 'win32';
export const IS_WSL      = (() => {
  try { return os.release().toLowerCase().includes('microsoft'); } catch { return false; }
})();

export const ANSI_SUPPORT = (() => {
  if (!IS_WINDOWS) return true;
  if (IS_WSL) return true;
  if (process.env.WT_SESSION) return true;
  if (process.env.TERM_PROGRAM === 'vscode') return true;
  if (process.env.TERM === 'xterm-256color') return true;
  if (process.env.ConEmuANSI === 'ON') return true;
  if (process.stdout.isTTY && process.stdout.hasColors && process.stdout.hasColors(16)) return true;
  return false;
})();

export const READLINE_TTY = process.stdout.isTTY === true;

// Try enabling VT processing on legacy Windows. JSON commands must never write
// terminal control bytes before their machine-readable stdout payload.
if (IS_WINDOWS && !IS_WSL && process.env.WA_CLI_JSON !== '1') {
  try { process.stdout.write('\x1b[0m'); } catch (_) {}
}

export function clearLine() {
  if (READLINE_TTY) {
    readline.clearLine(process.stdout, 0);
    readline.cursorTo(process.stdout, 0);
  } else {
    process.stdout.write('\n');
  }
}

export function cursorUp(n = 1) {
  if (READLINE_TTY && ANSI_SUPPORT) {
    readline.moveCursor(process.stdout, 0, -n);
    readline.clearLine(process.stdout, 0);
  }
}

export function printAbovePrompt(line, promptStr, currentInput = '') {
  clearLine();
  process.stdout.write(line + '\n');
  process.stdout.write(promptStr + currentInput);
}

export function clearScreen() {
  if (ANSI_SUPPORT) {
    process.stdout.write('\x1bc');
  } else {
    process.stdout.write('\n'.repeat(process.stdout.rows || 30));
  }
}

export function termWidth() { return process.stdout.columns || 80; }

export function hr(label = '', width = termWidth()) {
  const bar = '─'.repeat(Math.max(1, width));
  if (!label) return bar;
  const side = Math.floor((width - label.length - 2) / 2);
  const dash = '─'.repeat(Math.max(0, side));
  return `${dash} ${label} ${dash}`;
}

export function getTerminalWarning() {
  if (!IS_WINDOWS) return null;
  if (ANSI_SUPPORT) return null;
  return [
    '⚠  Limited terminal detected (CMD / old PowerShell).',
    '   For best experience use: Windows Terminal, Git Bash, or PowerShell 7+',
    '   Download Windows Terminal: https://aka.ms/terminal',
  ].join('\n');
}

/** Truncate a string to fit within `width` columns, appending '…' if truncated */
export function truncate(str, width) {
  if (!str) return '';
  if (str.length <= width) return str;
  return str.slice(0, width - 1) + '…';
}

/** Pad a string to exactly `width` chars (truncating if needed) */
export function pad(str, width) {
  const s = truncate(String(str || ''), width);
  return s.padEnd(width);
}

/** @param {import('readline').Interface} rl */
export function confirmYesNo(rl, question) {
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      resolve(/^y(es)?$/i.test(String(answer).trim()));
    });
  });
}
