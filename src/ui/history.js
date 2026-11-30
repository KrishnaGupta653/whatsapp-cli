/** Profile-scoped, privacy-preserving REPL command history. */

import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../core/paths.js';

export const REPL_HISTORY_LIMIT = 500;

const PRIVATE_COMMANDS = new Set(['send', 'sendfile', 'schedule']);

export function getReplHistoryPath(dataDir = getDataDir()) {
  return path.join(dataDir, 'repl-history.txt');
}

export function isPersistableHistoryEntry(entry) {
  const command = String(entry || '').trim().split(/\s+/, 1)[0].toLowerCase();
  return Boolean(command) && !PRIVATE_COMMANDS.has(command);
}

export function loadReplHistory({
  historyPath = getReplHistoryPath(),
  readFileSync = fs.readFileSync,
  limit = REPL_HISTORY_LIMIT,
} = {}) {
  try {
    // readline expects newest entries first.
    return readFileSync(historyPath, 'utf8')
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .filter(isPersistableHistoryEntry)
      .slice(-limit)
      .reverse();
  } catch {
    return [];
  }
}

export function saveReplHistory(history, {
  historyPath = getReplHistoryPath(),
  mkdirSync = fs.mkdirSync,
  writeFileSync = fs.writeFileSync,
  renameSync = fs.renameSync,
  limit = REPL_HISTORY_LIMIT,
} = {}) {
  try {
    const entries = (Array.isArray(history) ? history : [])
      .map((entry) => String(entry || '').trim())
      .filter(isPersistableHistoryEntry)
      .slice(0, limit)
      .reverse();
    const directory = path.dirname(historyPath);
    const temporaryPath = `${historyPath}.tmp`;
    mkdirSync(directory, { recursive: true });
    writeFileSync(temporaryPath, entries.length ? `${entries.join('\n')}\n` : '', 'utf8');
    renameSync(temporaryPath, historyPath);
    return true;
  } catch {
    return false;
  }
}
