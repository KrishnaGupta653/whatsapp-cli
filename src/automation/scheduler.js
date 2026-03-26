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

function _load() {
  try {
    const f = getSchedFile();
    if (fs.existsSync(f)) _tasks = JSON.parse(fs.readFileSync(f, 'utf-8'));
  } catch (_) {
    _tasks = [];
  }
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
    createdAt: Date.now(), sent: false,
  };
  _tasks.push(task);
  await _save();
  logger.info(`Scheduled: "${label || message.slice(0, 30)}" at ${new Date(sendAt).toLocaleString()}`);
  return task.id;
}

export function listScheduled() { return _tasks.filter(t => !t.sent); }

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
  const pending = _tasks.filter((t) => !t.sent).length;
  logger.verbose(`Scheduler tick: ${pending} pending task(s)`);
  const now = Date.now();
  const due = _tasks.filter(t => !t.sent && t.sendAt <= now);
  for (const task of due) {
    try {
      await safeSend(task.chatId, task.message);
      task.sent = true; task.sentAt = Date.now();
      logger.success(`Scheduled message sent: "${task.label || task.message.slice(0, 30)}"`);
    } catch (err) {
      logger.error(`Scheduled send failed [${task.id}]: ${err.message}`);
    }
  }
  if (due.length) await _save();
  const sent = _tasks.filter(t => t.sent);
  if (sent.length > 50) { 
    _tasks = [..._tasks.filter(t => !t.sent), ...sent.slice(-50)]; 
    await _save(); 
  }
}
