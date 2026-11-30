/**
 * src/automation/scheduler.js
 * Scheduled message engine — cron-like scheduling with persistence
 */

import fs from 'fs';
import path from 'path';
import { logger } from '../core/logger.js';
import { safeSend } from '../core/client.js';
import { ensureDataDir, getDataDir } from '../core/paths.js';

function getSchedFile() {
  return path.join(getDataDir(), 'scheduled.json');
}

let _tasks = [];
let _timer = null;
let _started = false;
let _saveInProgress = false;
let _pendingSave = false;
const MAX_SEND_ATTEMPTS = 5;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 15 * 60_000;

function _load() {
  const f = getSchedFile();
  try {
    if (!fs.existsSync(f)) return;
    const parsed = JSON.parse(fs.readFileSync(f, 'utf-8'));
    if (!Array.isArray(parsed)) throw new Error('expected an array of scheduled tasks');
    _tasks = parsed;
  } catch (err) {
    _tasks = [];
    try {
      if (fs.existsSync(f)) {
        const quarantine = `${f}.corrupt.${Date.now()}`;
        fs.renameSync(f, quarantine);
        logger.warn(`Scheduled-task data was invalid and moved to ${quarantine}.`);
      }
    } catch (quarantineError) {
      logger.error(`Could not preserve invalid scheduled-task data: ${quarantineError.message}`);
    }
    logger.debug(`Scheduler load error: ${err.message}`);
  }
}

function _retryDelayMs(attempts) {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

async function _save() {
  if (_saveInProgress) {
    _pendingSave = true;
    return;
  }

  _saveInProgress = true;
  _pendingSave = false;

  ensureDataDir();
  try {
    await fs.promises.writeFile(
      getSchedFile(),
      JSON.stringify(_tasks, null, 2),
    );
  } catch (err) {
    logger.debug(`Scheduler save error: ${err.message}`);
  }
  
  _saveInProgress = false;
  
  // If another save was requested while we were saving, do it now
  if (_pendingSave) {
    await _save();
  }
}

export async function scheduleMessage(chatId, message, sendAt, label = '') {
  const task = {
    id: `sched-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    chatId, message, sendAt, label,
    createdAt: Date.now(), sent: false, attempts: 0, nextAttemptAt: sendAt,
  };
  _tasks.push(task);
  await _save();
  logger.info(`Scheduled: "${label || message.slice(0, 30)}" at ${new Date(sendAt).toLocaleString()}`);
  return task.id;
}

export function listScheduled({ includeFailed = false } = {}) {
  return _tasks.filter((task) => !task.sent && (includeFailed || !task.failedAt));
}

export async function cancelScheduled(id) {
  const idx = _tasks.findIndex(t => t.id === id);
  if (idx >= 0) { 
    _tasks.splice(idx, 1); 
    await _save(); 
    return true; 
  }
  return false;
}

export function startScheduler() {
  if (_started) return;
  _started = true;
  ensureDataDir();
  _load();
  if (_timer) clearInterval(_timer);
  _timer = setInterval(_tick, 15_000);
  logger.debug(`Scheduler started — ${_tasks.filter(t => !t.sent).length} pending tasks`);
}

export function stopScheduler() {
  if (_timer) { clearInterval(_timer); _timer = null; }
  _started = false;
}

/** Run one scheduler pass (for tests or manual advancement). */
export async function tickScheduler() {
  await _tick();
}

async function _tick() {
  const pending = listScheduled().length;
  logger.verbose(`Scheduler tick: ${pending} pending task(s)`);
  const now = Date.now();
  const due = _tasks.filter(
    (task) =>
      !task.sent &&
      !task.failedAt &&
      task.sendAt <= now &&
      Number(task.nextAttemptAt ?? task.sendAt) <= now,
  );
  for (const task of due) {
    try {
      await safeSend(task.chatId, task.message);
      task.sent = true;
      task.sentAt = Date.now();
      task.lastError = null;
      logger.success(`Scheduled message sent: "${task.label || task.message.slice(0, 30)}"`);
    } catch (err) {
      task.attempts = (Number(task.attempts) || 0) + 1;
      task.lastAttemptAt = Date.now();
      task.lastError = String(err.message || err).slice(0, 300);
      if (task.attempts >= MAX_SEND_ATTEMPTS) {
        task.failedAt = Date.now();
        logger.error(`Scheduled send failed permanently [${task.id}] after ${task.attempts} attempts: ${task.lastError}`);
      } else {
        task.nextAttemptAt = Date.now() + _retryDelayMs(task.attempts);
        logger.warn(`Scheduled send failed [${task.id}]; retry ${task.attempts}/${MAX_SEND_ATTEMPTS} at ${new Date(task.nextAttemptAt).toLocaleString()}: ${task.lastError}`);
      }
    }
  }
  if (due.length) await _save();
  const sent = _tasks.filter(t => t.sent);
  if (sent.length > 50) { 
    _tasks = [..._tasks.filter(t => !t.sent), ...sent.slice(-50)]; 
    await _save(); 
  }
}
